/**
 * The client grid: every client with what the admin recorded of it
 * (release, channel, last deploy), read from D1 and shown at once, and, for
 * each active one, what its destination shows now: drift, whether it runs
 * the shared secrets in Secrets Store, whether the router reaches its
 * core, and where its onboarding stands (onboarding.ts).
 *
 * The live columns are read after the page shows (`gridLive`): a few
 * clients at a time, each within a deadline, with what every client needs
 * (Secrets Store, release manifests) read once. Each client's answer is kept for a minute, so reloading the
 * page doesn't read the accounts again. Whatever doesn't answer in time
 * shows as unknown, and is read again the next time: only an answer with
 * nothing unknown in it is kept. Nothing live fails the grid.
 */
import "@tanstack/react-start/server-only";
import { log } from "@grasp-os/shared/log";
import { onboardingSummarySchema } from "@grasp-os/shared/onboarding-summary";
import { deriveRouterSecret, routerTargetOf } from "@grasp-os/shared/router";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";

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
import { clientDomain, deploySecrets, ifStored } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";
import { importedManifest } from "../deploy/release.ts";
import { answeringVersion, mappedRoute } from "../deploy/router.ts";
import type { RouterHosts } from "../deploy/router.ts";
import { clientAuthSecret } from "../deploy/secrets.ts";
import type { DeploySecrets } from "../deploy/secrets.ts";
import { needsAttentionOf } from "../hosting/attention.ts";
import type { AttentionReason } from "../hosting/attention.ts";
import type { NotStarted } from "../hosting/placement.ts";
import {
  defaultLiveReadLimits,
  eachLimited,
  stoppedBy,
  within,
} from "../live-reads.ts";
import type { LiveReadLimits } from "../live-reads.ts";
import { notStartedOf } from "../provision/queries.ts";
import type { Channel } from "../rollout/channel-ids.ts";
import { targetOf } from "../rollout/desired.ts";
import type { ChannelReleases } from "../rollout/desired.ts";
import { driftOf } from "../rollout/drift.ts";
import type { ManifestOf } from "../rollout/drift.ts";
import { standingOf } from "../rollout/plan.ts";
import type { Rollout } from "../rollout/plan.ts";
import { currentRollouts } from "../rollout/progress.ts";
import { sharedSecretsStatus, storeCheck } from "../rollout/shared-secrets.ts";
import type { StoreCheck } from "../rollout/shared-secrets.ts";
import { channelReleases } from "../rollout/targets.ts";
import { currentRun, isReplaceable } from "../runners.ts";
import { coreAddressOf } from "./core-address.ts";
import type { ClientDispatcher, CoreAddress } from "./core-address.ts";
import { onboardingSummaryOf } from "./onboarding.ts";
import type { OnboardingCell } from "./onboarding.ts";

/** Whether the router reaches a client's core, as its health check answers. */
export type Reach = "reachable" | "unreachable" | "no_route" | "unknown";

const driftStates = [
  "in_sync",
  "drifted",
  "split",
  "off_pin",
  "unknown",
] as const;

/** What a client's account shows now, read after the grid shows. */
const liveStatusSchema = z.object({
  drift: z.enum(driftStates),
  /** Whether it runs the shared secrets in Secrets Store now; null when that can't be told. */
  sharedSecretsCurrent: z.boolean().nullable(),
  reach: z.enum(["reachable", "unreachable", "no_route", "unknown"]),
  /** Its onboarding, numbers only (`OnboardingCell`); null when unknown. */
  onboarding: z
    .union([onboardingSummarySchema, z.literal("unreachable")])
    .nullable(),
});
export type LiveStatus = z.infer<typeof liveStatusSchema>;

/** A client as the grid shows it at once, from what the admin recorded. */
export interface GridRow {
  id: string;
  name: string;
  status: "provisioning" | "active" | "offboarded";
  /** The release channel it follows (src/rollout/channels.ts). */
  channel: Channel;
  /** `<id>.<domain>`; null while the admin has no domain. */
  hostname: string | null;
  /** The release the admin made live on every Worker; null when none, or they differ. */
  release: string | null;
  pinnedReleaseId: string | null;
  /**
   * Its operation's latest run (src/hosting/operation.ts): the release, how
   * it ended, and when it last changed; null before it has one.
   */
  lastDeploy: {
    releaseId: string;
    status: "running" | "done" | "failed";
    at: Date;
  } | null;
  /**
   * While it's being provisioned, what waits for staff: it hasn't started
   * (and why, `notStartedOf`; null when nothing keeps it), or it stopped
   * (its operation failed, or its attempt ended without saying why), which
   * the admin resumes by itself (src/hosting/reconcile.ts), or it needs a
   * person as the admin gave up. Null while it's going, and once it's live.
   */
  setup:
    | { state: "not_started"; why: NotStarted | null }
    | { state: "stopped" }
    | { state: "unread" }
    | { state: "needs_attention"; reason: AttentionReason }
    | null;
  /**
   * Where its rollout stands: its deploy that failed and waits for staff
   * (src/rollout/deploy.ts, `deploy.fail`), classified as the pass will
   * treat it (`standingOf`, src/rollout/plan.ts), and how many imported
   * releases it is behind the one it should run (its pin, or its
   * channel's), counted from the oldest any of its Workers runs, and why
   * why nothing new deploys on its channel, if nothing does: its
   * rollout halted (src/rollout/scheduler.ts).
   */
  rollout: {
    failed: { releaseId: string; error: string | null } | null;
    /**
     * The release of its last deploy that failed which the pass deploys
     * again by itself (a platform fault, a deploy outside this rollout, a
     * release its channel moved on from): nothing for staff. Null when
     * none.
     */
    retried: string | null;
    behind: number;
    channelStopped: string | null;
  };
}

/** How long a client's health check, or another request to its core, may take. */
export const healthTimeoutMs = 5000;

/**
 * How reading live columns may go: how many clients at once and how long
 * one client may take all told (`LiveReadLimits`), and whether answers are
 * kept a minute.
 */
export interface LiveOptions extends LiveReadLimits {
  cache: boolean;
}

export const defaultLiveOptions: LiveOptions = {
  ...defaultLiveReadLimits,
  cache: true,
};

/** The cache clients' live answers are kept in. */
const cacheName = "grid-live";

/** How long a client's live answer is kept. */
const cacheSeconds = 60;

/** Where a client's live answer is kept: a URL only the admin uses. */
const cacheKey = (clientId: string): string =>
  `https://grid-live.admin.invalid/${encodeURIComponent(clientId)}`;

/** Every column unknown: a client whose reads failed or ran out of time. */
const unknownStatus: LiveStatus = {
  drift: "unknown",
  sharedSecretsCurrent: null,
  reach: "unknown",
  onboarding: null,
};

/**
 * Whether every column of `live` was read. Only such an answer is kept:
 * an unknown is an account, the store or the analytics not answering, and
 * kept, it would still show as unknown a minute after they answer again.
 */
const allKnown = (live: LiveStatus): boolean =>
  live.drift !== "unknown" &&
  live.sharedSecretsCurrent !== null &&
  live.reach !== "unknown" &&
  live.onboarding !== null;

/**
 * Every client, as the admin recorded it, by id, or client `only` alone:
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
      lastDeploy: {
        releaseId: clientProvisions.releaseId,
        status: clientProvisions.status,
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
  return rows.map((row) => {
    const runs = releasesOf.get(row.id) ?? new Set();
    const [one = null] = runs.size === 1 ? runs : [];
    return {
      ...row,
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
      group: "normal",
      // Where it stands doesn't depend on when it was added.
      createdAt: new Date(0),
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

/** Where client `row`'s rollout stands (`GridRow["rollout"]`). */
const rolloutOf = (
  row: Pick<GridRow, "id" | "channel" | "pinnedReleaseId" | "release"> & {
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
): GridRow["rollout"] => ({
  ...failedOf(row, row.release, failed.get(row.id), targets, current),
  behind: releasesBehind(built, row.running, targetOf(row, targets)),
  channelStopped: stopped.get(row.channel) ?? null,
});

/**
 * What the router knows of client `clientId`'s core: where it answers (its
 * script through `dispatcher`: `coreAddressOf`), and the secret the router
 * sends. An entry the namespace can't reach (no dispatcher, or no script)
 * is `unknown`, never another client's core or a request over the internet.
 */
export const routeOf = async (
  hosts: RouterHosts,
  routerKey: string | null,
  clientId: string,
  hostname: string | null,
  dispatcher: ClientDispatcher | undefined
): Promise<
  | { core: CoreAddress; generation: number; secret: string }
  | "no_route"
  | "unknown"
> => {
  if (hostname === null || routerKey === null) {
    return "unknown";
  }
  const route = await mappedRoute(hosts, hostname);
  if (route === null || route.clientId !== clientId) {
    return "no_route";
  }
  const core = coreAddressOf(routerTargetOf(route), hostname, dispatcher);
  if (core === undefined) {
    return "unknown";
  }
  return {
    core,
    generation: route.generation,
    secret: await deriveRouterSecret(routerKey, clientId, route.generation),
  };
};

/**
 * Whether the router reaches client `clientId`'s core by `route`: core's
 * health check answering a request with the router secret the router
 * would send.
 */
const reachOf = async (
  route: Awaited<ReturnType<typeof routeOf>>,
  signal: AbortSignal
): Promise<Reach> => {
  if (typeof route === "string") {
    return route;
  }
  const version = await answeringVersion(
    stoppedBy(signal, route.core.fetch),
    route.core.origin,
    route.secret,
    healthTimeoutMs
  );
  return version === undefined ? "unreachable" : "reachable";
};

/** Client `clientId`'s onboarding by `route`, as its core answers the admin. */
const onboardingOf = async (
  route: Awaited<ReturnType<typeof routeOf>>,
  secrets: DeploySecrets | null,
  clientId: string,
  signal: AbortSignal
): Promise<OnboardingCell> => {
  if (route === "no_route") {
    return "unreachable";
  }
  if (route === "unknown" || secrets === null) {
    return null;
  }
  return await onboardingSummaryOf({
    core: route.core,
    routerSecret: route.secret,
    authSecret: await clientAuthSecret(secrets, clientId, route.generation),
    signal: AbortSignal.any([signal, AbortSignal.timeout(healthTimeoutMs)]),
  });
};

/** What reading a client's live status takes, read once for every client: each part may be missing. */
interface LiveSources {
  env: Env;
  db: AdminDatabase;
  /** The router key; null when Secrets Store doesn't have it. */
  routerKey: string | null;
  /** The keys clients' secrets derive from; null when Secrets Store doesn't have them. */
  secrets: DeploySecrets | null;
  /** What Secrets Store holds, to check clients against; null when it can't be read. */
  store: StoreCheck | null;
  /** Release manifests, each read once. */
  manifestOf: ManifestOf;
}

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

/**
 * A client's live status, never throwing: what can't be read is unknown.
 * Its requests stop when `signal` aborts.
 */
const liveOf = async (
  { env, db, routerKey, secrets, store }: LiveSources,
  row: { id: string; hostname: string | null },
  signal: AbortSignal
): Promise<LiveStatus> => {
  const drift = await orElse(
    async () =>
      await driftOf(
        db,
        row.id,
        secrets === null
          ? undefined
          : { dispatcher: env.DISPATCHER, secrets, signal }
      ),
    null,
    "grid.drift_unread",
    row.id
  );
  const route = await orElse(
    async () =>
      await routeOf(
        env.ROUTER_HOSTS,
        routerKey,
        row.id,
        row.hostname,
        env.DISPATCHER
      ),
    "unknown" as const,
    "grid.route_unread",
    row.id
  );
  const [sharedSecretsCurrent, reach, onboarding] = await Promise.all([
    store === null
      ? null
      : orElse(
          async () => await sharedSecretsStatus(db, drift, store),
          null,
          "grid.secrets_unread",
          row.id
        ),
    orElse(
      async () => await reachOf(route, signal),
      "unknown" as const,
      "grid.health_unread",
      row.id
    ),
    orElse(
      async () => await onboardingOf(route, secrets, row.id, signal),
      null,
      "grid.onboarding_unread",
      row.id
    ),
  ]);
  return {
    drift: drift?.state ?? "unknown",
    sharedSecretsCurrent,
    reach,
    onboarding,
  };
};

/**
 * Client `clientId`'s live answer kept within the last minute, if any. A
 * cache that fails to answer is a miss, and so is a kept answer with
 * anything unknown in it (`allKnown`; none is kept now, but one kept
 * before that rule may still be there): the answer is read again.
 */
const cached = async (clientId: string): Promise<LiveStatus | undefined> => {
  try {
    const cache = await caches.open(cacheName);
    const hit = await cache.match(cacheKey(clientId));
    if (hit === undefined) {
      return undefined;
    }
    const parsed = liveStatusSchema.safeParse(await hit.json());
    return parsed.success && allKnown(parsed.data) ? parsed.data : undefined;
  } catch (error) {
    log.warn("grid.cache_unread", { clientId, error: errorCode(error) });
    return undefined;
  }
};

/**
 * Keeps client `clientId`'s live answer for a minute: one with nothing
 * unknown in it (`allKnown`). A cache that fails to keep it is logged,
 * and the answer stands.
 */
const keep = async (clientId: string, live: LiveStatus): Promise<void> => {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(
      cacheKey(clientId),
      Response.json(live, {
        headers: { "cache-control": `max-age=${cacheSeconds}` },
      })
    );
  } catch (error) {
    log.warn("grid.cache_unkept", { clientId, error: errorCode(error) });
  }
};

/** How long the grid waits for one provisioning client's run to be read. */
const runReadMs = 2000;

/**
 * What waits for staff in a client's provisioning (`GridRow["setup"]`):
 * read only for a client being provisioned, its run only while its
 * operation says running, so a grid of live clients reads nothing more.
 */
const setupOf = async (
  env: Env,
  db: AdminDatabase,
  row: Pick<GridRow, "id" | "status" | "lastDeploy">
): Promise<GridRow["setup"]> => {
  if (row.status !== "provisioning") {
    return null;
  }
  if (row.lastDeploy === null) {
    return { state: "not_started", why: await notStartedOf(env, db, row.id) };
  }
  if (row.lastDeploy.status === "done") {
    return null;
  }
  if (row.lastDeploy.status !== "failed") {
    // Its run read within a short deadline, a failure this row's alone: a
    // slow or failing read never stalls or breaks the grid (`unread`).
    const read = await within(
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
  // Stopped: the admin resumes it by itself, unless it gave up.
  const attention = await needsAttentionOf(db, row.id);
  return attention === null
    ? { state: "stopped" }
    : { state: "needs_attention", reason: attention.reason };
};

/**
 * Every client, as the admin recorded it, for the grid to show at once;
 * with `only`, that one client's row alone, for its own page. A handful
 * of queries whatever the number of clients, and a run read only for one
 * being provisioned (`setupOf`).
 */
export const clientGrid = async (
  env: Env,
  only?: string
): Promise<GridRow[]> => {
  const domain = clientDomain(env);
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

/**
 * Each active client's live status, by id: kept answers
 * from the last minute, and the rest read `options.concurrency` clients
 * at a time, each within `options.rowDeadlineMs`. An answer with anything
 * unknown in it isn't kept, so the next call reads that client again.
 * With `only`, that one client alone, for its own page in the admin.
 */
export const gridLive = async (
  env: Env,
  options: LiveOptions = defaultLiveOptions,
  only?: string
): Promise<Record<string, LiveStatus>> => {
  const db = adminDatabase(env.DB);
  const grid = await clientGrid(env, only);
  const active = grid.filter(({ status }) => status === "active");
  const answers = new Map<string, LiveStatus>();
  if (options.cache) {
    const kept = await Promise.all(
      active.map(async ({ id }) => [id, await cached(id)] as const)
    );
    for (const [id, live] of kept) {
      if (live !== undefined) {
        answers.set(id, live);
      }
    }
  }
  const toRead = active.filter(({ id }) => !answers.has(id));
  if (toRead.length > 0) {
    const secrets = await ifStored(
      async (): Promise<DeploySecrets> => await deploySecrets(env)
    );
    const manifests = new Map<string, ReturnType<ManifestOf>>();
    const sources: LiveSources = {
      env,
      db,
      routerKey: secrets?.routerKey ?? null,
      secrets,
      store: secrets === null ? null : await storeCheck(secrets),
      manifestOf: async (id) => {
        const known =
          manifests.get(id) ?? importedManifest(db, env.RELEASES, id);
        manifests.set(id, known);
        return await known;
      },
    };
    const read = await eachLimited(
      toRead,
      options.concurrency,
      async (row) =>
        [
          row.id,
          await within(
            options.rowDeadlineMs,
            async (signal) => await liveOf(sources, row, signal),
            unknownStatus
          ),
        ] as const
    );
    for (const [id, live] of read) {
      answers.set(id, live);
    }
    if (options.cache) {
      await Promise.all(
        read
          .filter(([, live]) => allKnown(live))
          .map(async ([id, live]) => {
            await keep(id, live);
          })
      );
    }
  }
  return Object.fromEntries(answers);
};
