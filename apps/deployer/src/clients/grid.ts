/**
 * The client grid: every client with what the deployer recorded of it
 * (release, channel, last deploy), read from D1 and shown at once; and,
 * for each active one, what its account shows now (`deployedLive`): drift,
 * and whether it runs the shared secrets in Secrets Store. A few clients
 * at a time, each within a deadline, with what every client needs
 * (Secrets Store) read once. Whatever doesn't answer
 * in time is unknown. What the admin reads of each client's core, and
 * keeps a minute, it reads itself (the admin's src/clients/org-live.ts).
 */
import type { DeployedLive } from "@grasp-os/shared/deployer";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import {
  defaultLiveReadLimits,
  answerWithin,
} from "@grasp-os/shared/deployer/live-reads";
import type { LiveReadLimits } from "@grasp-os/shared/deployer/live-reads";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import type { Rollout } from "@grasp-os/shared/deployer/rollout";
import { ifStored } from "@grasp-os/shared/deployer/secrets-store";
import { log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { asc, eq } from "drizzle-orm";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  clientDeploys,
  clientProvisions,
  clients,
  clientWorkers,
  releases,
  rollouts,
} from "../db/schema.ts";
import { deploySecrets } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";
import type { DeploySecrets } from "../deploy/secrets.ts";
import { needsAttentionOf } from "../hosting/attention.ts";
import { operationStateOf } from "../hosting/operation/state.ts";
import { notStartedOf } from "../provision/queries.ts";
import { targetOf } from "../rollout/desired.ts";
import type { ChannelReleases } from "../rollout/desired.ts";
import { readClientDrift } from "../rollout/drift.ts";
import { standingOf } from "../rollout/plan.ts";
import { currentRollouts } from "../rollout/progress.ts";
import { sharedSecretsStatus, storeCheck } from "../rollout/shared-secrets.ts";
import type { StoreCheck } from "../rollout/shared-secrets.ts";
import { channelReleases } from "../rollout/targets.ts";
import { currentRun, isReplaceable } from "../runners.ts";

/**
 * Every client, as the deployer recorded it, by id, or client `only` alone:
 * two queries, whatever their number, with no list of ids to bind (D1
 * binds at most 100).
 */
const recordedClients = async (db: AdminDatabase, only?: string) => {
  const rows = await db
    .select({
      id: clients.id,
      name: clients.name,
      status: clients.status,
      channel: clients.channel,
      pinnedReleaseId: clients.pinnedReleaseId,
      operation: {
        releaseId: clientProvisions.releaseId,
        change: clientProvisions.change,
        status: clientProvisions.status,
        step: clientProvisions.step,
        at: clientProvisions.updatedAt,
      },
    })
    .from(clients)
    // Its one operation, unique by client.
    .leftJoin(clientProvisions, eq(clientProvisions.clientId, clients.id))
    .where(only === undefined ? undefined : eq(clients.id, only))
    .orderBy(asc(clients.id));
  // Two rows a client, core's and connect's: as many as the clients.
  const workers = await db
    .select({
      clientId: clientWorkers.clientId,
      releaseId: clientWorkers.releaseId,
    })
    .from(clientWorkers)
    .where(only === undefined ? undefined : eq(clientWorkers.clientId, only));
  const releasesOf = new Map<string, Set<string | null>>();
  for (const { clientId, releaseId } of workers) {
    const runs = releasesOf.get(clientId) ?? new Set();
    runs.add(releaseId);
    releasesOf.set(clientId, runs);
  }
  return rows.map(({ operation, ...row }) => {
    const state = operationStateOf(row.status, operation ?? undefined);
    // Taken back, what's on record of its Workers is stopped: it runs
    // nothing until its release is up again.
    const runs =
      state.setup === "returning"
        ? new Set<string | null>()
        : (releasesOf.get(row.id) ?? new Set());
    const [one = null] = runs.size === 1 ? runs : [];
    return {
      ...row,
      state,
      lastDeploy:
        operation === null || state.last === null
          ? null
          : {
              releaseId: operation.releaseId,
              status: state.last.state,
              at: operation.at,
            },
      release: one,
      running: [...runs].filter((id) => id !== null),
    };
  });
};

/**
 * When each imported release was built, in ms, by id: one read of every
 * release's record, a few hundred bytes each, for the whole grid.
 */
const buildTimes = async (
  db: AdminDatabase
): Promise<ReadonlyMap<string, number>> => {
  const rows = await db
    .select({ id: releases.id, builtAt: releases.builtAt })
    .from(releases);
  return new Map(rows.map(({ id, builtAt }) => [id, builtAt.getTime()]));
};

/**
 * How many imported releases (`built`, their build times) a client
 * running `running` is behind `target`: those built after the oldest it
 * runs, up to the target. None when it runs nothing imported yet or has
 * no target.
 */
export const releasesBehind = (
  built: ReadonlyMap<string, number>,
  running: readonly string[],
  target: string | null
): number => {
  const times = running.flatMap((id) => {
    const at = built.get(id);
    return at === undefined ? [] : [at];
  });
  const targeted = target === null ? undefined : built.get(target);
  if (times.length === 0 || targeted === undefined) {
    return 0;
  }
  const oldest = Math.min(...times);
  let behind = 0;
  for (const at of built.values()) {
    if (at > oldest && at <= targeted) {
      behind += 1;
    }
  }
  return behind;
};

/** A client's last deploy that failed, as the pass reads it. */
interface FailedDeploy {
  releaseId: string;
  error: string | null;
  rolloutId: string | null;
  platformFaults: number;
}

/** Each client's last deploy that failed, by client. */
const failedDeploys = async (
  db: AdminDatabase
): Promise<Map<string, FailedDeploy>> => {
  const rows = await db
    .select({
      clientId: clientDeploys.clientId,
      releaseId: clientDeploys.releaseId,
      error: clientDeploys.error,
      rolloutId: clientDeploys.rolloutId,
      platformFaults: clientDeploys.platformFaults,
    })
    .from(clientDeploys)
    .where(eq(clientDeploys.status, "failed"));
  return new Map(rows.map(({ clientId, ...deploy }) => [clientId, deploy]));
};

/**
 * Where `failed`, the last deploy of client `row` running `running`,
 * stands for the pass (`standingOf`): waiting for staff (failed, or set
 * aside), or deployed again by the pass itself. Its window and shared
 * secrets don't change which: they only say when.
 */
const failedOf = (
  row: Pick<GridRow, "id" | "channel" | "pinnedReleaseId">,
  running: string | null,
  failed: FailedDeploy | undefined,
  targets: ChannelReleases,
  current: ReadonlyMap<Channel, Rollout>
): Pick<GridRow["rollout"], "failed" | "retried"> => {
  if (failed === undefined) {
    return { failed: null, retried: null };
  }
  const standing = standingOf(
    {
      ...row,
      running,
      secretsBehind: false,
      deploy: { ...failed, status: "failed" },
      size: 0,
      platformFaults: failed.platformFaults,
      window: null,
      outsideWindowReleaseId: null,
    },
    targets,
    current,
    new Date()
  );
  return standing === "failed" || standing === "set_aside"
    ? {
        failed: { releaseId: failed.releaseId, error: failed.error },
        retried: null,
      }
    : { failed: null, retried: failed.releaseId };
};

/** Why nothing new deploys on each channel where nothing does, by channel. */
const stoppedChannels = async (
  db: AdminDatabase
): Promise<Map<Channel, string>> => {
  const rows = await db
    .select({ channel: rollouts.channel, why: rollouts.haltedReason })
    .from(rollouts)
    .where(eq(rollouts.status, "halted"));
  return new Map(
    rows.flatMap(({ channel, why }): [Channel, string][] =>
      why === null ? [] : [[channel, why]]
    )
  );
};

/** A rollout with nothing of it: no failure, nothing behind, nothing stopped. */
const noRollout: GridRow["rollout"] = {
  failed: null,
  retried: null,
  behind: 0,
  channelStopped: null,
};

/**
 * Where client `row`'s rollout stands (`GridRow["rollout"]`): nowhere
 * while it's taken back, as no rollout reaches it until it's live again.
 */
const rolloutOf = (
  row: Pick<
    GridRow,
    "id" | "channel" | "pinnedReleaseId" | "release" | "state"
  > & {
    running: readonly string[];
  },
  {
    failed,
    targets,
    current,
    stopped,
    built,
  }: {
    failed: ReadonlyMap<string, FailedDeploy>;
    targets: ChannelReleases;
    current: ReadonlyMap<Channel, Rollout>;
    stopped: ReadonlyMap<Channel, string>;
    built: ReadonlyMap<string, number>;
  }
): GridRow["rollout"] =>
  row.state.setup === "returning"
    ? noRollout
    : {
        ...failedOf(row, row.release, failed.get(row.id), targets, current),
        behind: releasesBehind(built, row.running, targetOf(row, targets)),
        channelStopped: stopped.get(row.channel) ?? null,
      };

/** What `task` answers, or `fallback` when it throws, logged as `event`. */
const orElse = async <T>(
  task: () => Promise<T>,
  fallback: T,
  event: string,
  clientId: string
): Promise<T> => {
  try {
    return await task();
  } catch (error) {
    log.warn(event, { clientId, error: errorCode(error) });
    return fallback;
  }
};

/** How long the grid waits for one provisioning client's run to be read. */
const runReadMs = 2000;

/**
 * What waits for staff in a client's provisioning (`GridRow["setup"]`):
 * read only for a client being provisioned, its run only while its
 * change goes (`OperationState`), so a grid of live clients reads
 * nothing more.
 */
const setupOf = async (
  env: Env,
  db: AdminDatabase,
  row: Pick<GridRow, "id" | "state">
): Promise<GridRow["setup"]> => {
  const { setup, last } = row.state;
  if (setup === null) {
    return null;
  }
  if (last === null) {
    return { state: "not_started", why: await notStartedOf(env, db, row.id) };
  }
  if (last.state !== "failed") {
    // Its run read within a short deadline, a failure this row's alone: a
    // slow or failing read never stalls or breaks the grid (`unread`).
    const read = await answerWithin(
      runReadMs,
      async () => ({ run: await currentRun(env, row.id) }),
      null
    );
    if (read === null) {
      log.warn("grid.run_unread", { clientId: row.id });
      return { state: "unread" };
    }
    if (read.run !== null && !isReplaceable(read.run.status)) {
      return null;
    }
  }
  // Stopped: the deployer resumes it by itself, unless it gave up.
  const attention = await needsAttentionOf(db, row.id);
  return attention === null
    ? { state: "stopped" }
    : { state: "needs_attention", reason: attention.reason };
};

/**
 * Every client, as the deployer recorded it, for the grid to show at once;
 * with `only`, that one client's row alone, for its own page. A handful
 * of queries whatever the number of clients, and a run read only for one
 * being provisioned (`setupOf`).
 */
export const clientGrid = async (
  env: Env,
  only?: string
): Promise<GridRow[]> => {
  const domain = configuredClientDomain(env);
  const db = adminDatabase(env.DB);
  const [recorded, failed, targets, stopped, built] = await Promise.all([
    recordedClients(db, only),
    failedDeploys(db),
    channelReleases(db),
    stoppedChannels(db),
    buildTimes(db),
  ]);
  const context = {
    failed,
    targets,
    current: await currentRollouts(db, targets),
    stopped,
    built,
  };
  return await Promise.all(
    recorded.map(async ({ running, ...row }) => ({
      ...row,
      hostname: domain === null ? null : `${row.id}.${domain}`,
      setup: await setupOf(env, db, row),
      rollout: rolloutOf({ ...row, running }, context),
    }))
  );
};

/** What every client's live read takes, read once for all of them: each part may be missing. */
interface LiveSources {
  env: Env;
  db: AdminDatabase;
  /** The keys clients' secrets derive from; null when Secrets Store doesn't have them. */
  secrets: DeploySecrets | null;
  /** What Secrets Store holds, to check clients against; null when it can't be read. */
  store: StoreCheck | null;
}

/** Every column unknown: a client whose reads failed or ran out of time. */
const unknownLive: DeployedLive = {
  drift: "unknown",
  sharedSecretsCurrent: null,
};

/**
 * Client `clientId`'s account as it shows now, never throwing: what can't
 * be read is unknown. Its requests stop when `signal` aborts.
 */
const liveOf = async (
  { env, db, secrets, store }: LiveSources,
  clientId: string,
  signal: AbortSignal
): Promise<DeployedLive> => {
  const drift = await orElse(
    async () =>
      await readClientDrift(
        db,
        clientId,
        secrets === null
          ? undefined
          : { dispatcher: env.CLIENT_DISPATCHER, secrets, signal }
      ),
    null,
    "grid.drift_unread",
    clientId
  );
  return {
    drift: drift?.state ?? "unknown",
    sharedSecretsCurrent:
      store === null
        ? null
        : await orElse(
            async () => await sharedSecretsStatus(db, drift, store),
            null,
            "grid.secrets_unread",
            clientId
          ),
  };
};

/**
 * Each of `clientIds`' accounts as they show now, by id: `limits.concurrency`
 * clients at a time, each within `limits.rowDeadlineMs`; one that doesn't
 * answer in time is unknown throughout.
 */
export const deployedLive = async (
  env: Env,
  clientIds: readonly string[],
  limits: LiveReadLimits = defaultLiveReadLimits
): Promise<Record<string, DeployedLive>> => {
  if (clientIds.length === 0) {
    return {};
  }
  const secrets = await ifStored(
    async (): Promise<DeploySecrets> => await deploySecrets(env)
  );
  const sources: LiveSources = {
    env,
    db: adminDatabase(env.DB),
    secrets,
    store: secrets === null ? null : await storeCheck(secrets),
  };
  const read = await mapConcurrently(
    clientIds,
    limits.concurrency,
    async (clientId) =>
      [
        clientId,
        await answerWithin(
          limits.rowDeadlineMs,
          async (signal) => await liveOf(sources, clientId, signal),
          unknownLive
        ),
      ] as const
  );
  return Object.fromEntries(read);
};
