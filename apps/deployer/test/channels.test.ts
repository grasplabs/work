import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import type { MaintenanceWindow } from "@grasp-os/shared/deployer/rollout";
import { weekdays } from "@grasp-os/shared/deployer/weekdays";
import { env } from "cloudflare:workers";
import { and, asc, desc, eq, inArray, like, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { clientGrid } from "../src/clients/grid.ts";
import { getClientSetup } from "../src/clients/setup.ts";
import { adminDatabase } from "../src/db/act.ts";
import {
  alerts,
  apiBudget,
  auditEvents,
  channels,
  clientDeploys,
  clientRuns,
  clients,
  clientWorkers,
  leases,
  rollouts,
} from "../src/db/schema.ts";
import { PlacementError, placeAndProvision } from "../src/hosting/placement.ts";
import { recordApiUsage } from "../src/rollout/api-budget.ts";
import {
  deployOutsideWindow,
  resumeRollout,
  retryClient,
  setMaintenanceWindow,
  toEdge,
} from "../src/rollout/channels.ts";
import { RolloutError } from "../src/rollout/errors.ts";
import { rolloutLimits } from "../src/rollout/plan.ts";
import { rolloutPass } from "../src/rollout/scheduler.ts";
import { channelReleases } from "../src/rollout/targets.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import type { ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { moveTo, pin, promote, releaseToEdge } from "./edge.ts";
import { db, onChannel, staff } from "./hosting.ts";
import {
  livePlacedClient,
  placedClientRecord,
  placedRelease,
  scriptsOf,
} from "./placed.ts";
import { racingDb, racingRead } from "./racing-db.ts";
import { onPi } from "./releases.ts";
import { ended, followAdminRuns, wrapBindingOf } from "./runs.ts";
import { setStoreSecret, useStoreSecrets } from "./secrets-store.ts";

// Release channels, their rollouts and the rollout pass
// (src/rollout/channels.ts, src/rollout/scheduler.ts): actions set the
// desired state and start a channel's rollout, and each pass deploys
// every client whose Workers run something else than its target, in the
// rollout's order. How it can fail, each tried below:
// - a new release never reaching Edge, or reaching clients beyond it;
// - a move of a channel without its rollout, or leaving the one before
//   live;
// - a promotion deploying a pinned client;
// - a release skipping a channel, or promoted past one where it halted;
// - a channel set back to a release that can't read the chats its
//   clients store;
// - a rollout going on after 3 failed, or more than one first;
//   stopping at fewer, or on a platform fault; never going again once
//   staff resume it, or halting again on what it was resumed past;
// - a halt told twice, or never;
// - a release that reaches Edge while Edge deploys, dropped;
// - a client moved to another channel left on its old channel's release;
// - a new client started on a release its channel doesn't have, or on
//   none while its channel has none;
// - two passes at once deploying one client twice, or more than slow
//   start allows between them, or more than the fleet's slots across
//   channels, deploys outside a rollout among them;
// - a pass cut off mid-way losing what it didn't start, or starting a
//   client twice once run again;
// - a rollout halted or superseded mid-pass, still claimed for;
// - clients another runner has taking the rollout's slots for good.

const token = "test-deployer-token-channels-3b7f2c";
const cloudflare = mockCloudflareApi(token);

/** A live client on `releaseId`, following `channel`. */
const live = async (channel: Channel, releaseId: string) =>
  await livePlacedClient(cloudflare, releaseId, { channel });

/** The release each of the client's Workers runs, by Worker. */
const releasesOf = async (clientId: string) => {
  const rows = await db
    .select({
      worker: clientWorkers.worker,
      releaseId: clientWorkers.releaseId,
    })
    .from(clientWorkers)
    .where(eq(clientWorkers.clientId, clientId));
  return Object.fromEntries(
    rows.map(({ worker, releaseId }) => [worker, releaseId])
  );
};

/** Both Workers on `releaseId`. */
const on = (releaseId: string) => ({ connect: releaseId, core: releaseId });

/** Client `clientId`'s last deploy: its release, status and error. */
const deployOf = async (clientId: string) =>
  (await db
    .select({
      releaseId: clientDeploys.releaseId,
      status: clientDeploys.status,
      error: clientDeploys.error,
    })
    .from(clientDeploys)
    .where(eq(clientDeploys.clientId, clientId))
    .get()) ?? null;

/**
 * `count` active clients following `channel` that run nothing yet, so
 * each waits for its target; their ids start with `prefix` and sort in
 * the order made.
 */
const waitingClients = async (
  channel: Channel,
  prefix: string,
  count: number
): Promise<string[]> => {
  const run = crypto.randomUUID().slice(0, 8);
  const ids = Array.from(
    { length: count },
    (_, index) => `${prefix}-${run}-${String(index).padStart(2, "0")}`
  );
  await Promise.all(
    ids.map(async (id) => await placedClientRecord(cloudflare, { id, channel }))
  );
  await db
    .update(clients)
    .set({ status: "active" })
    .where(inArray(clients.id, ids));
  return ids;
};

/** How many deploys of clients `clientIds` started, as the audit log keeps them. */
const startedOf = async (clientIds: readonly string[]): Promise<number> =>
  await db.$count(
    auditEvents,
    and(
      inArray(auditEvents.clientId, [...clientIds]),
      eq(auditEvents.action, "deploy.start")
    )
  );

/** The clients deploys of `releaseId` started for, in the order they started, as the audit log keeps them. */
const startsOf = async (releaseId: string): Promise<(string | null)[]> => {
  const rows = await db
    .select({ clientId: auditEvents.clientId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, "deploy.start"),
        eq(auditEvents.target, releaseId)
      )
    )
    .orderBy(sql`rowid`);
  return rows.map(({ clientId }) => clientId);
};

/** Why nothing new deploys on client `clientId`'s channel, as its grid row tells staff; null while something may. */
const channelStoppedAt = async (clientId: string): Promise<string | null> => {
  const grid = await clientGrid(env);
  return grid.find(({ id }) => id === clientId)?.rollout.channelStopped ?? null;
};

/** How many deploys of client `clientId` started, as the audit log keeps them. */
const deploysStarted = async (clientId: string): Promise<number> =>
  await db.$count(
    auditEvents,
    and(
      eq(auditEvents.clientId, clientId),
      eq(auditEvents.action, "deploy.start")
    )
  );

/**
 * Holds every batch each organization's run started from now on writes,
 * before it lands, until `release`: none records its end meanwhile, so
 * none refills a slot or counts toward a halt while a test reads what a
 * pass started. `settle` waits for each to end.
 */
const holdRuns = () => {
  const released = Promise.withResolvers<unknown>();
  let holding = true;
  const runs = followAdminRuns(async (stub, workflow) => {
    if (holding && workflow === adminWorkflows.orgRollout) {
      await wrapBindingOf(stub, "DB", (database) =>
        // SAFETY: an object whose prototype is `database` is a database:
        // it has every member, and the ones the run calls are kept.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        Object.assign(Object.create(database) as D1Database, {
          prepare: (query: string) => database.prepare(query),
          exec: async (query: string) => await database.exec(query),
          withSession: (
            constraint?: Parameters<D1Database["withSession"]>[0]
          ) => database.withSession(constraint),
          batch: async <T>(statements: D1PreparedStatement[]) => {
            await released.promise;
            return await database.batch<T>(statements);
          },
        })
      );
    }
  });
  return {
    release: () => {
      holding = false;
      released.resolve(true);
    },
    settle: async (): Promise<void> => {
      await Promise.all(
        runs
          .of(adminWorkflows.orgRollout)
          .map(async (id) => await ended(adminWorkflows.orgRollout, id))
      );
    },
    [Symbol.asyncDispose]: async () => {
      released.resolve(true);
      await runs[Symbol.asyncDispose]();
    },
  };
};

/**
 * The admin's runs as the test starts them, retries and sleeps going at
 * once: `tick` is the cron's rollout pass, `settle` waits for every
 * deploy started so far to end, and `converge` runs passes until nothing
 * is left to do, at the time `clock` says (now, unless given).
 */
const followRuns = () => {
  const runs = followAdminRuns();
  const settle = async (): Promise<void> => {
    await Promise.all(
      runs
        .of(adminWorkflows.orgRollout)
        .map(async (id) => await ended(adminWorkflows.orgRollout, id))
    );
  };
  return {
    tick: async (): Promise<void> => {
      await rolloutPass(env);
    },
    settle,
    converge: async (clock?: () => Date): Promise<void> => {
      for (let round = 0; round < 6; round += 1) {
        const before = runs.of(adminWorkflows.orgRollout).length;
        // oxlint-disable-next-line no-await-in-loop -- one pass at a time
        await rolloutPass(env, clock);
        // oxlint-disable-next-line no-await-in-loop -- one pass at a time
        await settle();
        if (runs.of(adminWorkflows.orgRollout).length === before) {
          return;
        }
      }
    },
    [Symbol.asyncDispose]: async () => {
      await runs[Symbol.asyncDispose]();
    },
  };
};

/**
 * A minute six hours from now: when a test's maintenance window opens, so
 * every pass the runs make by themselves meanwhile, at the real time,
 * finds it closed.
 */
const windowAhead = (): Date => {
  const at = new Date(Date.now() + 6 * 60 * 60 * 1000);
  at.setUTCSeconds(0, 0);
  return at;
};

/** The refusal's code staff's leave for `clientId` to take `releaseId` outside its window answers, or null when given. */
const leave = async (
  clientId: string,
  releaseId: string,
  now?: Date,
  through: Env = env
): Promise<string | null> => {
  try {
    await deployOutsideWindow(through, staff, { clientId, releaseId }, now);
    return null;
  } catch (error) {
    if (error instanceof RolloutError) {
      return error.code;
    }
    throw error;
  }
};

/** Noon on 30 November 2026, UTC: the clock the tests of a leave read. */
const noon = new Date(Date.UTC(2026, 10, 30, 12, 0));

/** A window open every day from 18:00 to 19:00 UTC: closed at `noon`. */
const evenings: MaintenanceWindow = {
  days: [...weekdays],
  from: "18:00",
  to: "19:00",
  timeZone: "UTC",
};

/** The database, with `change` made just before a write lands. */
const landing = (change: string, ...values: string[]) =>
  racingDb(async (target) => {
    await target
      .prepare(change)
      .bind(...values)
      .run();
  });

/** Client `clientId`'s stored leave to deploy outside its window. */
const leaveOf = async (clientId: string): Promise<string | null> => {
  const row = await db
    .select({ release: clients.outsideWindowReleaseId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  return row?.release ?? null;
};

/** `at`'s time of day in UTC, `HH:MM`. */
const clockOf = (at: Date): string => at.toISOString().slice(11, 16);

/** A window open every day for an hour from `opensAt`'s time of day, in UTC. */
const dailyFrom = (opensAt: Date): MaintenanceWindow => ({
  days: [...weekdays],
  from: clockOf(opensAt),
  to: clockOf(new Date(opensAt.getTime() + 60 * 60 * 1000)),
  timeZone: "UTC",
});

/** Takes `releaseId` to `channel` as staff would: Edge first, then each channel before it. */
const promoteTo = async (channel: Channel, releaseId: string) => {
  await releaseToEdge(env, [releaseId]);
  if (channel === "edge") {
    return;
  }
  await promote(env, staff, { channel: "beta", releaseId });
  if (channel === "stable") {
    await promote(env, staff, { channel: "stable", releaseId });
  }
};

/** `channel`'s rollout started last: its status, why it halted, its counts and approver. */
const rolloutOf = async (channel: Channel) =>
  (await db
    .select({
      id: rollouts.id,
      releaseId: rollouts.releaseId,
      status: rollouts.status,
      haltedReason: rollouts.haltedReason,
      startedBy: rollouts.startedBy,
      done: rollouts.done,
      failed: rollouts.failed,
    })
    .from(rollouts)
    .where(eq(rollouts.channel, channel))
    .orderBy(desc(rollouts.startedAt), desc(sql`rowid`))
    .get()) ?? null;

/** `channel`'s rollouts of `releaseIds`, oldest first: each one's release, status and approver. */
const rolloutsOf = async (channel: Channel, releaseIds: readonly string[]) =>
  await db
    .select({
      releaseId: rollouts.releaseId,
      status: rollouts.status,
      startedBy: rollouts.startedBy,
    })
    .from(rollouts)
    .where(
      and(
        eq(rollouts.channel, channel),
        inArray(rollouts.releaseId, [...releaseIds])
      )
    )
    .orderBy(asc(rollouts.startedAt), asc(sql`rowid`));

/** Clients `clientIds` run `releaseId` on both Workers, as a deploy leaves them. */
const runOn = async (
  clientIds: readonly string[],
  releaseId: string
): Promise<void> => {
  await db.insert(clientWorkers).values(
    clientIds.flatMap((clientId) =>
      (["core", "connect"] as const).map((worker) => ({
        clientId,
        worker,
        scriptName: `${clientId}-${worker}`,
        releaseId,
      }))
    )
  );
};

/** Clients `clientIds`' deploys of rollout `rolloutId`'s release, recorded failed with `error`, as a run's end records them. */
const failedOn = async (
  clientIds: readonly string[],
  rollout: { id: string; releaseId: string },
  error = "smoke_check_failed"
): Promise<void> => {
  const now = new Date();
  await db.insert(clientDeploys).values(
    clientIds.map((clientId) => ({
      clientId,
      releaseId: rollout.releaseId,
      runId: `deploy-${crypto.randomUUID().slice(0, 8)}`,
      status: "failed" as const,
      error,
      startedAt: now,
      endedAt: now,
      rolloutId: rollout.id,
    }))
  );
};

/** How many audit events `action` names `target`. */
const eventsOf = async (action: string, target: string): Promise<number> =>
  await db.$count(
    auditEvents,
    and(eq(auditEvents.action, action), eq(auditEvents.target, target))
  );

/** How many alerts the halts of rollout `rolloutId` recorded. */
const haltAlertsOf = async (rolloutId: string): Promise<number> =>
  await db.$count(alerts, like(alerts.key, `halt:${rolloutId}:%`));

/** The rollout a channel has, or a refusal, as an error's code. */
const codeOf = (error: unknown) =>
  error instanceof RolloutError ? error.code : error;

/**
 * What picks out a call to upload client `clientId`'s core. By its script:
 * every placed client's scripts share Grasp's account (test/placed.ts), so
 * the account alone picks out whichever client's core uploads first.
 */
const coreUpload = async (
  clientId: string
): Promise<(call: ApiCall) => boolean> => {
  const { core } = await scriptsOf(clientId);
  return (call) =>
    call.method === "PUT" && call.path.endsWith(`/scripts/${core}`);
};

/**
 * Sets aside what earlier tests left: their clients offboarded, no
 * release on any channel, and no count of the API's budget their runs
 * recorded.
 */
const setAsideEarlierTests = async (): Promise<void> => {
  await db
    .update(clients)
    .set({ status: "offboarded" })
    .where(inArray(clients.status, ["active", "provisioning"]));
  await db.delete(channels);
  await db.delete(apiBudget);
};

describe("release channels", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("takes a newly imported release to Edge's clients by itself, and no one else's", async () => {
    const before = await placedRelease("feat(core): before");
    const edge = await live("edge", before);
    const stable = await live("stable", before);
    const older = await placedRelease("feat(core): imported first");
    const release = await placedRelease("feat(core): imported");
    await using runs = followRuns();

    // As the cron does after an import that brought both.
    await releaseToEdge(env, [older, release]);
    await runs.converge();
    // An import that brings only an older release leaves Edge alone.
    await releaseToEdge(env, [before]);

    expect({
      edge: await releasesOf(edge.clientId),
      stable: await releasesOf(stable.clientId),
      deploy: await deployOf(edge.clientId),
      rollouts: await rolloutsOf("edge", [before, older, release]),
    }).toStrictEqual({
      edge: on(release),
      stable: on(before),
      deploy: { releaseId: release, status: "done", error: null },
      // One rollout a move, by the admin itself, and none for the
      // releases that never moved Edge.
      rollouts: [{ releaseId: release, status: "done", startedBy: "system" }],
    });
  });

  it("starts a rollout with each move of a channel, approved by who moved it", async () => {
    const first = await placedRelease("feat(core): first");
    const second = await placedRelease("feat(core): second");
    await releaseToEdge(env, [first]);
    await releaseToEdge(env, [second]);
    await promote(env, staff, { channel: "beta", releaseId: first });
    await promote(env, staff, { channel: "beta", releaseId: second });
    // Set back by staff: a rollout of its own, approved by them.
    await promote(env, staff, { channel: "edge", releaseId: first });

    expect({
      edge: await rolloutsOf("edge", [first, second]),
      beta: await rolloutsOf("beta", [first, second]),
    }).toStrictEqual({
      edge: [
        { releaseId: first, status: "superseded", startedBy: "system" },
        { releaseId: second, status: "superseded", startedBy: "system" },
        { releaseId: first, status: "running", startedBy: staff.email },
      ],
      beta: [
        { releaseId: first, status: "superseded", startedBy: staff.email },
        { releaseId: second, status: "running", startedBy: staff.email },
      ],
    });
  });

  it("deploys a release promoted to Stable to each Stable client, skipping a pinned one", async () => {
    const before = await placedRelease("feat(core): before");
    const first = await live("stable", before);
    const second = await live("stable", before);
    const pinned = await live("stable", before);
    const beta = await live("beta", before);
    await pin(env, staff, {
      clientId: pinned.clientId,
      releaseId: before,
    });
    const release = await placedRelease("feat(core): promoted");
    await using runs = followRuns();

    await promoteTo("stable", release);
    await runs.converge();

    expect({
      first: await releasesOf(first.clientId),
      second: await releasesOf(second.clientId),
      pinned: await releasesOf(pinned.clientId),
      // Beta has the release too: its client takes it as well.
      beta: await releasesOf(beta.clientId),
    }).toStrictEqual({
      first: on(release),
      second: on(release),
      pinned: on(before),
      beta: on(release),
    });
  });

  it("deploys a client with a maintenance window only once its window opens, the rest of its channel meanwhile, never failing or halting on it", async () => {
    const before = await placedRelease("feat(core): before the window");
    const windowed = await live("stable", before);
    const other = await live("stable", before);
    const opensAt = windowAhead();
    await setMaintenanceWindow(env, staff, {
      clientId: windowed.clientId,
      window: dailyFrom(opensAt),
    });
    const release = await placedRelease("feat(core): deployed in the window");
    await using runs = followRuns();

    await promoteTo("stable", release);
    await runs.converge();
    const waiting = {
      windowed: await releasesOf(windowed.clientId),
      other: await releasesOf(other.clientId),
      deploy: await deployOf(windowed.clientId),
      rollout: await rolloutOf("stable"),
    };
    await runs.converge(() => new Date(opensAt.getTime() + 60_000));

    expect({
      waiting: {
        ...waiting,
        rollout: waiting.rollout && {
          status: waiting.rollout.status,
          failed: waiting.rollout.failed,
        },
      },
      inWindow: await releasesOf(windowed.clientId),
      rollout: await rolloutOf("stable").then((rollout) => rollout?.status),
    }).toStrictEqual({
      waiting: {
        windowed: on(before),
        other: on(release),
        // Never started, so never failed.
        deploy: null,
        rollout: { status: "running", failed: 0 },
      },
      inWindow: on(release),
      rollout: "done",
    });
  });

  it("deploys a client outside its window once staff let the release they confirmed through, audited, takes that leave back once it's done, and refuses it where it makes no sense", async () => {
    const before = await placedRelease("feat(core): before the urgent one");
    const windowed = await live("stable", before);
    const unwindowed = await live("stable", before);
    const open = await live("stable", before);
    await setMaintenanceWindow(env, staff, {
      clientId: windowed.clientId,
      window: dailyFrom(windowAhead()),
    });
    // Open now: it opened half an hour ago.
    await setMaintenanceWindow(env, staff, {
      clientId: open.clientId,
      window: dailyFrom(new Date(Date.now() - 30 * 60 * 1000)),
    });
    const release = await placedRelease("fix(core): urgent");
    await using runs = followRuns();
    await promoteTo("stable", release);
    await runs.converge();
    const waited = await releasesOf(windowed.clientId);
    // The page staff confirmed on was out of date: another release.
    const stale = await leave(windowed.clientId, before);
    const granted = await leave(windowed.clientId, release);
    await runs.converge();
    const leftOver = await db
      .select({ release: clients.outsideWindowReleaseId })
      .from(clients)
      .where(eq(clients.id, windowed.clientId))
      .get();

    expect({
      waited,
      stale,
      granted,
      deployed: await releasesOf(windowed.clientId),
      // Done: a later deploy of it waits for the window again.
      leftOver: leftOver?.release,
      again: await leave(windowed.clientId, release),
      unwindowed: await leave(unwindowed.clientId, release),
      openWindow: await leave(open.clientId, release),
      events: await eventsOf("client.outside_window", release),
    }).toStrictEqual({
      waited: on(before),
      stale: "target_changed",
      granted: null,
      deployed: on(release),
      leftOver: null,
      again: "up_to_date",
      unwindowed: "no_window",
      openWindow: "window_open",
      events: 1,
    });
  });

  it("takes a leave to deploy outside a window back when the window changes, so the client waits for its new window", async () => {
    const before = await placedRelease("feat(core): before the change");
    const windowed = await live("stable", before);
    await setMaintenanceWindow(env, staff, {
      clientId: windowed.clientId,
      window: dailyFrom(windowAhead()),
    });
    const release = await placedRelease("fix(core): let through, then not");
    await promoteTo("stable", release);
    await deployOutsideWindow(env, staff, {
      clientId: windowed.clientId,
      releaseId: release,
    });

    await setMaintenanceWindow(env, staff, {
      clientId: windowed.clientId,
      window: dailyFrom(new Date(windowAhead().getTime() + 60 * 60 * 1000)),
    });
    await using runs = followRuns();
    await runs.converge();
    const stored = await db
      .select({ release: clients.outsideWindowReleaseId })
      .from(clients)
      .where(eq(clients.id, windowed.clientId))
      .get();

    expect({
      leave: stored?.release,
      runs: await releasesOf(windowed.clientId),
    }).toStrictEqual({ leave: null, runs: on(before) });
  });

  it("lets a client on its release take new shared secrets outside its window, refused as up to date only while none are behind", async () => {
    const release = await placedRelease("feat(core): what it runs");
    await promoteTo("stable", release);
    const windowed = await live("stable", release);
    await setMaintenanceWindow(env, staff, {
      clientId: windowed.clientId,
      window: evenings,
    });

    const upToDate = await leave(windowed.clientId, release, noon);
    // Deploy platform copied a new OpenAI key into the store: a leaked
    // one revoked can't wait for the evening.
    await setStoreSecret(
      env.OPENAI_API_KEY,
      "OPENAI_API_KEY",
      "grasp-openai-key-rotated"
    );
    const setup = await getClientSetup(env, windowed.clientId, noon);
    const granted = await leave(windowed.clientId, release, noon);

    expect({
      upToDate,
      behind: setup?.maintenance.secretsBehind,
      granted,
      leave: await leaveOf(windowed.clientId),
    }).toStrictEqual({
      upToDate: "up_to_date",
      behind: true,
      granted: null,
      leave: release,
    });
  });

  it("takes a leave back once its channel moves to another release, or its pin or channel changes, and gives none for a window changed as it was asked", async () => {
    const before = await placedRelease("feat(core): before");
    await promoteTo("stable", before);
    const clientsOf = await Promise.all(
      [0, 1, 2, 3].map(async () => await live("stable", before))
    );
    const [moved = "", pinned = "", switched = "", rewindowed = ""] =
      clientsOf.map(({ clientId }) => clientId);
    const urgent = await placedRelease("fix(core): urgent");
    await promoteTo("stable", urgent);
    for (const clientId of [moved, pinned, switched, rewindowed]) {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      await setMaintenanceWindow(env, staff, { clientId, window: evenings });
    }
    for (const clientId of [moved, pinned, switched]) {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      await leave(clientId, urgent, noon);
    }
    const given = await leaveOf(moved);

    const later = await placedRelease("fix(core): later still");
    await promoteTo("stable", later);
    await pin(env, staff, { clientId: pinned, releaseId: before });
    await moveTo(env, staff, { clientId: switched, channel: "beta" });
    // Its window changes just before the leave lands.
    const changing = racingDb(async (target) => {
      await target
        .prepare("UPDATE clients SET maintenance_window = ? WHERE id = ?")
        .bind(
          JSON.stringify({ ...evenings, from: "20:00", to: "21:00" }),
          rewindowed
        )
        .run();
    });
    await leave(rewindowed, later, noon, { ...env, DB: changing });

    expect({
      given,
      moved: await leaveOf(moved),
      pinned: await leaveOf(pinned),
      switched: await leaveOf(switched),
      rewindowed: await leaveOf(rewindowed),
      events: await eventsOf("client.outside_window", later),
    }).toStrictEqual({
      given: urgent,
      moved: null,
      pinned: null,
      switched: null,
      rewindowed: null,
      events: 0,
    });
  });

  it("stores no leave a promotion or a pin landing just before it made moot, so a return to that release later waits for the window", async () => {
    const before = await placedRelease("feat(core): before");
    await promoteTo("stable", before);
    const clientsOf = await Promise.all(
      [0, 1].map(async () => await live("stable", before))
    );
    const [promoted = "", pinned = ""] = clientsOf.map(
      ({ clientId }) => clientId
    );
    const urgent = await placedRelease("fix(core): urgent");
    await promoteTo("stable", urgent);
    const later = await placedRelease("fix(core): later");
    await releaseToEdge(env, [later]);
    for (const clientId of [promoted, pinned]) {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      await setMaintenanceWindow(env, staff, { clientId, window: evenings });
    }

    await leave(promoted, urgent, noon, {
      ...env,
      DB: racingDb(async () => await onChannel(later)),
    });
    await leave(pinned, urgent, noon, {
      ...env,
      DB: landing(
        "UPDATE clients SET pinned_release_id = ? WHERE id = ?",
        before,
        pinned
      ),
    });
    // Stable set back to the urgent release: nothing lets it through.
    await onChannel(urgent);

    expect({
      promoted: await leaveOf(promoted),
      pinned: await leaveOf(pinned),
      events: await eventsOf("client.outside_window", urgent),
    }).toStrictEqual({ promoted: null, pinned: null, events: 0 });
  });

  it("refuses a release that skips a channel, and sets a channel back to a release it had", async () => {
    const previous = await placedRelease("feat(core): the one before");
    const client = await live("beta", previous);
    await using runs = followRuns();
    await promoteTo("beta", previous);
    const release = await placedRelease("feat(core): goes wrong");
    await releaseToEdge(env, [release]);

    const skipping = await promote(env, staff, {
      channel: "stable",
      releaseId: release,
    })
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof RolloutError ? error.code : error
      );
    await promote(env, staff, { channel: "beta", releaseId: release });
    await runs.converge();
    const promoted = await releasesOf(client.clientId);
    await promote(env, staff, { channel: "beta", releaseId: previous });
    await runs.converge();

    expect({
      skipping,
      promoted,
      rolledBack: await releasesOf(client.clientId),
    }).toStrictEqual({
      skipping: "promotion_not_allowed",
      promoted: on(release),
      rolledBack: on(previous),
    });
  });

  it.each([
    {
      what: "can't read the chats its release stores",
      before: onPi("1.4.2"),
      after: onPi("1.6.1"),
      code: "channel_behind_chat_storage",
    },
    {
      what: "lacks a migration of a database its release changed",
      before: {},
      after: {
        migrations: {
          "0000_init.sql": "CREATE TABLE a (id TEXT);",
          "0001_more.sql": "CREATE TABLE b (id TEXT);",
        },
      },
      code: "channel_behind_database",
    },
  ])(
    "refuses to set a channel back to a release that $what, leaving its clients where they are",
    async ({ before, after, code }) => {
      const previous = await placedRelease("feat(core): before", before);
      const client = await live("beta", previous);
      await using runs = followRuns();
      await promoteTo("beta", previous);
      const release = await placedRelease("feat(core): after", after);
      await promoteTo("beta", release);
      await runs.converge();

      const back = await promote(env, staff, {
        channel: "beta",
        releaseId: previous,
      })
        .then(() => null)
        .catch((error: unknown) =>
          error instanceof RolloutError ? error.code : error
        );
      await runs.converge();

      const pointing = await channelReleases(db);

      expect({
        back,
        channel: pointing.beta,
        runs: await releasesOf(client.clientId),
      }).toStrictEqual({
        back: code,
        channel: release,
        runs: on(release),
      });
    }
  );

  it("deploys the smallest first by the count each core answered its last probe with, an unknown count as 0, alone, halts at the third failure before the rest deploy, tells it once, and goes on once staff resume it", async () => {
    const before = await placedRelease("feat(core): before");
    // How many members each core counts as its deploy probes
    // it: the failing ones fewest, one from before the count none.
    const counting = async (people?: number) => {
      const id = `client-${crypto.randomUUID().slice(0, 8)}`;
      cloudflare.coreOf(id).coreProbe = people === undefined ? {} : { people };
      return await livePlacedClient(cloudflare, before, {
        id,
        channel: "stable",
      });
    };
    const failing = [await counting(), await counting(2), await counting(3)];
    const largest = await counting(50);
    const ids = [...failing, largest].map(({ clientId }) => clientId);
    const rows = await db
      .select({ id: clients.id, people: clients.people })
      .from(clients)
      .where(inArray(clients.id, ids));
    const counted = ids.map(
      (clientId) => rows.find((row) => row.id === clientId)?.people
    );
    const release = await placedRelease("feat(core): fails on three");
    await using runs = followRuns();
    await promoteTo("beta", release);
    // Each failing client's core upload is refused once.
    for (const { clientId } of failing) {
      // oxlint-disable-next-line no-await-in-loop -- three matchers
      cloudflare.failNext(await coreUpload(clientId), 400);
    }

    await promote(env, staff, { channel: "stable", releaseId: release });
    await runs.converge();
    const rollout = await rolloutOf("stable");
    const id = rollout?.id ?? "";
    const halted = {
      rollout,
      failed: await Promise.all(
        failing.map(async ({ clientId }) => {
          const deploy = await deployOf(clientId);
          return deploy?.status;
        })
      ),
      largest: await releasesOf(largest.clientId),
      started: await startsOf(release),
      stopped: await channelStoppedAt(largest.clientId),
      halts: await eventsOf("rollout.halt", id),
      told: await haltAlertsOf(id),
    };
    await resumeRollout(env, staff, { channel: "stable" });
    await runs.converge();
    const after = await rolloutOf("stable");

    expect({
      counted,
      halted,
      after,
      everyone: await Promise.all(
        [...failing, largest].map(
          async ({ clientId }) => await releasesOf(clientId)
        )
      ),
      stopped: await channelStoppedAt(largest.clientId),
      resumed: await db
        .select({ actor: auditEvents.actor, detail: auditEvents.detail })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, "rollout.resume"),
            eq(auditEvents.target, id)
          )
        ),
      told: await haltAlertsOf(id),
    }).toStrictEqual({
      // As each core answered the probe after its deploy: none from the
      // one from before the count.
      counted: [null, 2, 3, 50],
      halted: {
        rollout: {
          id,
          releaseId: release,
          status: "halted",
          haltedReason: "failed",
          startedBy: staff.email,
          done: 0,
          failed: 3,
        },
        failed: ["failed", "failed", "failed"],
        // One at a time while none was done, then halted: the largest
        // never started.
        largest: on(before),
        started: failing.map(({ clientId }) => clientId),
        stopped: "failed",
        halts: 1,
        told: 1,
      },
      after: {
        id,
        releaseId: release,
        status: "done",
        haltedReason: "failed",
        startedBy: staff.email,
        done: 4,
        failed: 0,
      },
      everyone: [on(release), on(release), on(release), on(release)],
      stopped: null,
      resumed: [
        {
          actor: staff.email,
          detail: JSON.stringify({ channel: "stable", release, cleared: 3 }),
        },
      ],
      told: 1,
    });
  });

  it("stops telling staff a channel is stopped once it moves past its halted rollout", async () => {
    const first = await placedRelease("feat(core): halts on edge");
    const client = await live("edge", first);
    await releaseToEdge(env, [first]);
    await db
      .update(rollouts)
      .set({ status: "halted", haltedReason: "failed" })
      .where(and(eq(rollouts.channel, "edge"), eq(rollouts.releaseId, first)));
    const halted = await channelStoppedAt(client.clientId);
    const next = await placedRelease("feat(core): next on edge");
    await using runs = followRuns();

    await releaseToEdge(env, [next]);
    await runs.converge();

    expect({
      halted,
      moved: await channelStoppedAt(client.clientId),
      rollouts: await rolloutsOf("edge", [first, next]),
    }).toStrictEqual({
      halted: "failed",
      moved: null,
      rollouts: [
        { releaseId: first, status: "superseded", startedBy: "system" },
        { releaseId: next, status: "done", startedBy: "system" },
      ],
    });
  });

  it("logs a channel with a release and no rollout of it as an error, and starts nothing on it", async () => {
    const before = await placedRelease("feat(core): before");
    const waiting = await live("beta", before);
    const release = await placedRelease("feat(core): no rollout");
    // What no move in the admin leaves: Beta on a release, with no
    // rollout of it.
    const now = new Date();
    await db
      .insert(channels)
      .values({ id: "beta", releaseId: release, updatedAt: now })
      .onConflictDoUpdate({
        target: channels.id,
        set: { releaseId: release, updatedAt: now },
      });
    const entries: unknown[] = [];
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation((entry: unknown) => {
        entries.push(entry);
      });
    try {
      await rolloutPass(env);
    } finally {
      errors.mockRestore();
    }

    expect({
      logged: entries.filter(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          Reflect.get(entry, "event") === "rollout.channel_without_rollout"
      ),
      started: await startedOf([waiting.clientId]),
    }).toStrictEqual({
      logged: [
        {
          event: "rollout.channel_without_rollout",
          channel: "beta",
          releaseId: release,
        },
      ],
      started: 0,
    });
  });

  it("logs no channel without its rollout when a promotion lands between the pass's read of the channels and of their rollouts", async () => {
    const before = await placedRelease("feat(core): before");
    await promoteTo("beta", before);
    const next = await placedRelease("feat(core): promoted mid-pass");
    await releaseToEdge(env, [next]);
    // Beta moves to the next release, its rollout of the one before
    // superseded, after the pass read Beta's release.
    let promoted = false;
    const racing = racingRead(
      (query) => /^select/iu.test(query) && query.includes('"rollouts"'),
      async () => {
        await promote(env, staff, { channel: "beta", releaseId: next });
        promoted = true;
      }
    );
    const entries: unknown[] = [];
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation((entry: unknown) => {
        entries.push(entry);
      });
    try {
      await rolloutPass({ ...env, DB: racing });
    } finally {
      errors.mockRestore();
    }
    const pointing = await channelReleases(db);

    expect({
      promoted,
      beta: pointing.beta,
      logged: entries.filter(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          Reflect.get(entry, "event") === "rollout.channel_without_rollout"
      ),
    }).toStrictEqual({ promoted: true, beta: next, logged: [] });
  });

  it("goes on past two failures, halts at the third, never counts a platform fault, and counts from 0 once resumed", async () => {
    const release = await placedRelease("feat(core): fails on three");
    const [a = "", b = "", c = "", d = "", ...rest] = await waitingClients(
      "edge",
      "k-fails",
      6
    );
    await releaseToEdge(env, [release]);
    const rollout = await rolloutOf("edge");
    if (rollout === null) {
      throw new Error("Edge has no rollout");
    }
    // The rest run the release.
    await runOn(rest, release);
    await failedOn([a, b], rollout);
    await failedOn([c], rollout, "cloudflare_429_10000");
    // C, tried again for its platform fault, and D are held by another
    // runner, so nothing starts here.
    const now = new Date();
    await db.insert(clientRuns).values(
      [c, d].map((clientId) => ({
        clientId,
        runId: `${clientId}-pbusy`,
        kind: "provision_placed" as const,
        claimedAt: now,
      }))
    );

    await rolloutPass(env);
    const atTwo = await rolloutOf("edge");
    await failedOn([d], rollout);
    await rolloutPass(env);
    await rolloutPass(env);
    const atThree = await rolloutOf("edge");
    const told = await haltAlertsOf(rollout.id);
    const halts = await eventsOf("rollout.halt", rollout.id);
    await resumeRollout(env, staff, { channel: "edge" });
    const resumed = await rolloutOf("edge");

    expect({
      atTwo: [atTwo?.status, atTwo?.failed, atTwo?.done],
      started: await startedOf([a, b, c, d]),
      atThree: [atThree?.status, atThree?.haltedReason, atThree?.failed],
      told,
      halts,
      resumed: [resumed?.status, resumed?.failed],
      cleared: await db.$count(
        clientDeploys,
        inArray(clientDeploys.clientId, [a, b, c, d])
      ),
      again: await resumeRollout(env, staff, { channel: "edge" })
        .then(() => null)
        .catch(codeOf),
    }).toStrictEqual({
      atTwo: ["running", 2, 2],
      started: 0,
      atThree: ["halted", "failed", 3],
      told: 1,
      halts: 1,
      resumed: ["running", 0],
      cleared: 0,
      again: "not_halted",
    });
  });

  it("counts no failure of an organization offboarded since toward a halt", async () => {
    const release = await placedRelease("feat(core): one failed and left");
    const [a = "", b = "", gone = "", next = ""] = await waitingClients(
      "edge",
      "r-left",
      4
    );
    await releaseToEdge(env, [release]);
    const rollout = await rolloutOf("edge");
    if (rollout === null) {
      throw new Error("Edge has no rollout");
    }
    await runOn([a, b], release);
    await failedOn([gone], rollout);
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.id, gone));
    // Two more fail: the third counted would be the offboarded one's.
    const failing = await waitingClients("edge", "r-left-fails", 2);
    await failedOn(failing, rollout);

    await rolloutPass(env);
    const after = await rolloutOf("edge");

    expect({
      status: after?.status,
      started: await startedOf([next]),
    }).toStrictEqual({ status: "running", started: 1 });
  });

  it("sets aside an organization whose deploys ended in 3 platform faults in a row, tells it once, and starts the next", async () => {
    const release = await placedRelease("feat(core): kept rate limited");
    const [stuck = "", next = ""] = await waitingClients("edge", "s-aside", 2);
    await releaseToEdge(env, [release]);
    const rollout = await rolloutOf("edge");
    if (rollout === null) {
      throw new Error("Edge has no rollout");
    }
    // Its third 429 in a row, as the claims before counted them.
    const now = new Date();
    await db.insert(clientDeploys).values({
      clientId: stuck,
      releaseId: release,
      runId: `deploy-${crypto.randomUUID().slice(0, 8)}`,
      status: "failed",
      error: "cloudflare_429_10000",
      startedAt: now,
      endedAt: now,
      rolloutId: rollout.id,
      platformFaults: 2,
    });

    await rolloutPass(env);
    await rolloutPass(env);
    const after = await rolloutOf("edge");

    expect({
      stuck: await startedOf([stuck]),
      next: await startedOf([next]),
      status: after?.status,
      told: await db.$count(alerts, like(alerts.key, `aside:${stuck}:%`)),
    }).toStrictEqual({ stuck: 0, next: 1, status: "running", told: 1 });
  });

  it("refuses to promote a release past a channel where its rollout halted, until staff resume it there", async () => {
    const release = await placedRelease("feat(core): halted on edge");
    await releaseToEdge(env, [release]);
    await db
      .update(rollouts)
      .set({ status: "halted", haltedReason: "failed" })
      .where(and(eq(rollouts.channel, "edge"), eq(rollouts.status, "running")));

    const refused = await promote(env, staff, {
      channel: "beta",
      releaseId: release,
    })
      .then(() => null)
      .catch(codeOf);
    await resumeRollout(env, staff, { channel: "edge" });
    await promote(env, staff, { channel: "beta", releaseId: release });

    const pointing = await channelReleases(db);

    expect({
      refused,
      beta: pointing.beta,
      rollout: await rolloutsOf("beta", [release]),
    }).toStrictEqual({
      refused: "previous_channel_halted",
      beta: release,
      rollout: [
        { releaseId: release, status: "running", startedBy: staff.email },
      ],
    });
  });

  it("retries a pinned client whose deploy failed when staff retry it, its channel going on meanwhile", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const pinned = await live("edge", before);
    const other = await live("edge", before);
    const pinnedTo = await placedRelease("feat(core): pinned to");
    await using runs = followRuns();
    // The pinned client's core upload is refused once.
    cloudflare.failNext(await coreUpload(pinned.clientId), 400);
    await pin(env, staff, { clientId: pinned.clientId, releaseId: pinnedTo });
    await runs.converge();
    const failed = await deployOf(pinned.clientId);
    // A pinned client's failure never stops its channel: Edge's next
    // release reaches the other client.
    const next = await placedRelease("feat(core): next on edge");
    await releaseToEdge(env, [next]);
    await runs.converge();
    const otherWhileFailed = await releasesOf(other.clientId);
    const stillFailed = await deployOf(pinned.clientId);

    await retryClient(env, staff, { clientId: pinned.clientId });
    await runs.converge();

    expect({
      failed: failed?.status,
      stillFailed: stillFailed?.status,
      otherWhileFailed,
      pinned: await releasesOf(pinned.clientId),
      deploy: await deployOf(pinned.clientId),
      retried: await db.$count(
        auditEvents,
        and(
          eq(auditEvents.clientId, pinned.clientId),
          eq(auditEvents.action, "client.retry")
        )
      ),
    }).toStrictEqual({
      failed: "failed",
      stillFailed: "failed",
      otherWhileFailed: on(next),
      pinned: on(pinnedTo),
      deploy: { releaseId: pinnedTo, status: "done", error: null },
      retried: 1,
    });
  });

  it("picks up a release that reaches Edge mid-deploy on the next tick", async () => {
    const before = await placedRelease("feat(core): before");
    const edge = await live("edge", before);
    const first = await placedRelease("feat(core): deploying");
    // The first deploy's core upload is held until released.
    let held = false;
    const released = Promise.withResolvers<unknown>();
    cloudflare.afterAnswering(await coreUpload(edge.clientId), async () => {
      held = true;
      await released.promise;
    });
    await using runs = followRuns();
    await releaseToEdge(env, [first]);
    await runs.tick();
    // A rollout run's steps reach it later than the wait's default
    // second under a busy suite.
    await vi.waitFor(
      () => {
        if (!held) {
          throw new Error("The deploy hasn't reached core yet");
        }
      },
      { timeout: 20_000, interval: 50 }
    );

    const second = await placedRelease("feat(core): arrives mid-deploy");
    await releaseToEdge(env, [second]);
    // A tick while it deploys starts nothing more for it.
    await runs.tick();
    const whileDeploying = await deploysStarted(edge.clientId);
    released.resolve(true);
    await runs.settle();
    await runs.converge();

    expect({
      whileDeploying,
      edge: await releasesOf(edge.clientId),
    }).toStrictEqual({ whileDeploying: 1, edge: on(second) });
  });

  it("takes a client moved to another channel to that channel's release", async () => {
    const before = await placedRelease("feat(core): before");
    const moved = await live("stable", before);
    await using runs = followRuns();
    await promoteTo("stable", before);
    const release = await placedRelease("feat(core): on beta");
    await promoteTo("beta", release);
    await runs.converge();
    const onStable = await releasesOf(moved.clientId);

    await moveTo(env, staff, {
      clientId: moved.clientId,
      channel: "beta",
    });
    await runs.converge();

    expect({
      onStable,
      onBeta: await releasesOf(moved.clientId),
    }).toStrictEqual({ onStable: on(before), onBeta: on(release) });
  });

  it("provisions a new client on its channel's release, and a Stable one waits while Stable has none", async () => {
    const stableRelease = await placedRelease("feat(core): goes to stable");
    const edgeRelease = await placedRelease("feat(core): only on edge");
    const waiting = await placedClientRecord(cloudflare);
    await releaseToEdge(env, [stableRelease]);
    const refused = await placeAndProvision(env, staff, {
      clientId: waiting.clientId,
    })
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof PlacementError ? error.code : error
      );
    await promoteTo("stable", stableRelease);
    await releaseToEdge(env, [edgeRelease]);
    await using runs = followRuns();

    const runId = await placeAndProvision(env, staff, {
      clientId: waiting.clientId,
    });
    await ended(adminWorkflows.provisionPlacedClient, runId);
    await runs.converge();

    expect({
      refused,
      provisioned: await releasesOf(waiting.clientId),
    }).toStrictEqual({ refused: "no_release", provisioned: on(stableRelease) });
  });

  it("never deploys one client twice from two ticks at once", async () => {
    const before = await placedRelease("feat(core): before");
    const edge = await live("edge", before);
    const release = await placedRelease("feat(core): two ticks");
    await using runs = followRuns();
    await releaseToEdge(env, [release]);

    await Promise.all([runs.tick(), runs.tick(), runs.tick()]);
    await runs.settle();
    await runs.converge();

    expect({
      started: await deploysStarted(edge.clientId),
      edge: await releasesOf(edge.clientId),
    }).toStrictEqual({ started: 1, edge: on(release) });
  });

  it("starts only what slow start allows when two passes overlap, the second acting not at all", async () => {
    const release = await placedRelease("feat(core): two passes, many clients");
    const waiting = await waitingClients("edge", "a-many", 13);
    await releaseToEdge(env, [release]);
    // The first pass is held right before its first write lands.
    let held = false;
    const released = Promise.withResolvers<unknown>();
    const holding = racingDb(async () => {
      held = true;
      await released.promise;
    });

    const first = rolloutPass({ ...env, DB: holding });
    try {
      await vi.waitFor(() => {
        if (!held) {
          throw new Error("The first pass hasn't reached a write yet");
        }
      });
      await rolloutPass(env);
    } finally {
      released.resolve(true);
    }
    const whileHeld = await startedOf(waiting);
    await first;

    expect({ whileHeld, started: await startedOf(waiting) }).toStrictEqual({
      whileHeld: 0,
      // A rollout with none done yet has 1 out.
      started: 1,
    });
  });

  it(`takes turns across channels, and starts no more than ${rolloutLimits.maxInFlight} out across the fleet, deploys outside a rollout counted`, async () => {
    const release = await placedRelease("feat(core): two channels at once");
    const edge = await waitingClients("edge", "e-edge", 10);
    const beta = await waitingClients("beta", "f-beta", 10);
    // Each has 10 on the release, so slow start leaves room for 11.
    await runOn(await waitingClients("edge", "e-on", 10), release);
    await runOn(await waitingClients("beta", "f-on", 10), release);
    // 4 deploys out already outside any rollout (a pin, new shared secrets).
    const busy = await waitingClients("stable", "g-busy", 4);
    const now = new Date();
    await db.insert(clientDeploys).values(
      busy.map((clientId) => ({
        clientId,
        releaseId: release,
        runId: `deploy-older-${clientId}`,
        status: "deploying" as const,
        startedAt: now,
      }))
    );
    await promoteTo("beta", release);
    await using held = holdRuns();

    try {
      await rolloutPass(env);
      expect({
        edge: await startedOf(edge),
        beta: await startedOf(beta),
      }).toStrictEqual({
        // The slots the deploys outside a rollout leave, one each in turn.
        edge: (rolloutLimits.maxInFlight - busy.length) / 2,
        beta: (rolloutLimits.maxInFlight - busy.length) / 2,
      });
    } finally {
      held.release();
    }
  });

  it("starts the next organization as a run ends: the run's own end runs the pass, with no pass or tick after the first", async () => {
    const before = await placedRelease("feat(core): before the next");
    const first = await live("edge", before);
    const second = await live("edge", before);
    const both = [first.clientId, second.clientId];
    const release = await placedRelease("feat(core): one run starts the next");
    await releaseToEdge(env, [release]);
    await using held = holdRuns();

    // Slow start: the first alone, held before it writes anything.
    await rolloutPass(env);
    const afterPass = await startedOf(both);
    held.release();
    await vi.waitFor(
      async () => {
        const deploys = await Promise.all(
          both.map(async (clientId) => await deployOf(clientId))
        );
        if (deploys.some((deploy) => deploy?.status !== "done")) {
          throw new Error("Both haven't deployed yet");
        }
      },
      { timeout: 20_000, interval: 50 }
    );

    expect({
      afterPass,
      started: await startedOf(both),
      first: await releasesOf(first.clientId),
      second: await releasesOf(second.clientId),
    }).toStrictEqual({
      afterPass: 1,
      started: 2,
      first: on(release),
      second: on(release),
    });
  });

  it.each([
    "no row",
    "a row from a window since reset, none left in it",
  ] as const)(
    "reads the API's budget as a fresh window when it has %s: the reserve kept back and every run out counted",
    async (budgetRow) => {
      const release = await placedRelease(`feat(core): budget, ${budgetRow}`);
      const waiting = await waitingClients("edge", "q-unknown", 4);
      // 10 on the release, so slow start leaves room for 11.
      await runOn(await waitingClients("edge", "q-on", 10), release);
      // 14 deploys out already outside any rollout.
      const busy = await waitingClients("stable", "q-busy", 14);
      const now = new Date();
      await db.insert(clientDeploys).values(
        busy.map((clientId) => ({
          clientId,
          releaseId: release,
          runId: `deploy-older-${clientId}`,
          status: "deploying" as const,
          startedAt: now,
        }))
      );
      if (budgetRow !== "no row") {
        // Read as it stands, it would start no one.
        await db.insert(apiBudget).values({
          token: "DEPLOYER_API_TOKEN",
          remaining: 0,
          resetAt: new Date(now.getTime() - 1000),
          blockedUntil: null,
          updatedAt: new Date(now.getTime() - 5 * 60_000),
        });
      }
      await releaseToEdge(env, [release]);
      await using held = holdRuns();

      try {
        await rolloutPass(env);
        // A fresh window covers 19 runs at their most, past the 16 slots:
        // the 14 out leave 2.
        await expect(startedOf(waiting)).resolves.toBe(2);
      } finally {
        held.release();
      }
    }
  );

  it("loses nothing when a pass is cut off mid-way: once its lease runs out, the next starts what it didn't, and no client twice", async () => {
    const release = await placedRelease("feat(core): a pass cut off");
    const waiting = await waitingClients("edge", "m-cut", 4);
    await runOn(await waitingClients("edge", "m-on", 3), release);
    await releaseToEdge(env, [release]);
    // The pass stops dead at its second claim, never landing it, as one
    // whose isolate was killed there: the claims before it stand.
    let claiming = false;
    let claims = 0;
    const killed = Promise.withResolvers<unknown>();
    const dying = new Proxy(env.DB, {
      get: (target, property) => {
        if (property === "prepare") {
          return (query: string) => {
            claiming ||= query.startsWith('insert into "client_runs"');
            return target.prepare(query);
          };
        }
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            if (claiming) {
              claiming = false;
              claims += 1;
              if (claims === 2) {
                await killed.promise;
                throw new Error("The pass was cut off");
              }
            }
            return await target.batch(statements);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using held = holdRuns();
    try {
      const cut = rolloutPass({ ...env, DB: dying });
      // Each run's start is held first (`holdRuns`), so the claims come
      // slower than the wait's default second under a busy suite.
      await vi.waitFor(
        () => {
          if (claims < 2) {
            throw new Error("The pass hasn't reached its second claim yet");
          }
        },
        { timeout: 20_000, interval: 50 }
      );
      // A pass while it holds the lease does nothing; once the lease has
      // run out, the next goes on.
      await rolloutPass(env);
      const whileLeased = await startedOf(waiting);
      await db
        .update(leases)
        .set({ expiresAt: new Date(0) })
        .where(eq(leases.id, "reconciler"));
      await rolloutPass(env);
      killed.resolve(true);
      await cut;
      const each = await Promise.all(
        waiting.map(async (clientId) => await deploysStarted(clientId))
      );

      expect({ cutShort: whileLeased < waiting.length, each }).toStrictEqual({
        cutShort: true,
        each: waiting.map(() => 1),
      });
    } finally {
      killed.resolve(true);
      held.release();
      errors.mockRestore();
    }
  });

  it("settles claims whose runs were never created as the platform's fault, never halting, and starts them again", async () => {
    const release = await placedRelease("feat(core): runs never created");
    const orphans = await waitingClients("edge", "q-orphan", 3);
    await runOn(await waitingClients("edge", "q-on", 2), release);
    await releaseToEdge(env, [release]);
    const rollout = await rolloutOf("edge");
    // Claimed by a pass cut off before it created their runs, past the
    // time a run counts as starting.
    const claimedAt = new Date(Date.now() - 5 * 60_000);
    await db.batch([
      db.insert(clientRuns).values(
        orphans.map((clientId) => ({
          clientId,
          runId: `deploy-never-${clientId}`,
          kind: "rollout" as const,
          claimedAt,
        }))
      ),
      db.insert(clientDeploys).values(
        orphans.map((clientId) => ({
          clientId,
          releaseId: release,
          runId: `deploy-never-${clientId}`,
          status: "deploying" as const,
          startedAt: claimedAt,
          rolloutId: rollout?.id,
        }))
      ),
    ]);

    await rolloutPass(env);
    const after = await rolloutOf("edge");
    const failures = await db
      .select({ detail: auditEvents.detail })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, "deploy.fail"),
          inArray(auditEvents.clientId, orphans)
        )
      );

    expect({
      status: after?.status,
      failed: after?.failed,
      notCreated: failures.map(({ detail }) =>
        detail?.includes('"error":"run_not_created"')
      ),
      // Tried again: 2 done, so room for 3.
      started: await startedOf(orphans),
    }).toStrictEqual({
      status: "running",
      failed: 0,
      notCreated: [true, true, true],
      started: 3,
    });
  });

  it("claims no client offboarded, given another window, or whose leave to deploy outside it was taken back, between the pass's read and its claim", async () => {
    const release = await placedRelease("feat(core): clients changed mid-pass");
    const waiting = await waitingClients("edge", "n-client", 4);
    const [offboarded = "", windowed = "", taken = ""] = waiting;
    await runOn(await waitingClients("edge", "n-client-on", 4), release);
    await releaseToEdge(env, [release]);
    const closed = JSON.stringify(dailyFrom(windowAhead()));
    await db
      .update(clients)
      .set({ maintenanceWindow: closed, outsideWindowReleaseId: release })
      .where(eq(clients.id, taken));
    // Right before each of the pass's writes.
    const racing = racingDb(async (database) => {
      const raced = adminDatabase(database);
      await raced.batch([
        raced
          .update(clients)
          .set({ status: "offboarded" })
          .where(eq(clients.id, offboarded)),
        raced
          .update(clients)
          .set({ maintenanceWindow: closed })
          .where(eq(clients.id, windowed)),
        raced
          .update(clients)
          .set({ outsideWindowReleaseId: null })
          .where(eq(clients.id, taken)),
      ]);
    });
    await using held = holdRuns();
    try {
      await rolloutPass({ ...env, DB: racing });

      await expect(
        Promise.all(waiting.map(async (id) => await deploysStarted(id)))
      ).resolves.toStrictEqual([0, 0, 0, 1]);
    } finally {
      held.release();
    }
  });

  it.each(["halted", "superseded", "failed on thrice"] as const)(
    "claims nothing for a rollout %s between the pass's read and its claim",
    async (what) => {
      const release = await placedRelease(`feat(core): ${what} mid-pass`);
      const waiting = await waitingClients("edge", `n-${what}`, 3);
      await runOn(await waitingClients("edge", `n-${what}-on`, 3), release);
      await releaseToEdge(env, [release]);
      const rollout = await rolloutOf("edge");
      // On the rollout's channel, so their failures count toward its halt.
      const failing = await waitingClients("edge", `n-${what}-fails`, 3);
      const newer = await placedRelease(`feat(core): after ${what}`);
      // Right before each of the pass's writes: the rollout halts, Edge
      // moves on, or a third deploy of it fails.
      const racing = racingDb(async (database) => {
        const raced = adminDatabase(database);
        if (what === "halted") {
          await raced
            .update(rollouts)
            .set({ status: "halted", haltedReason: "failed" })
            .where(eq(rollouts.releaseId, release));
          return;
        }
        if (what === "superseded") {
          await raced.batch(toEdge(raced, newer));
          return;
        }
        const now = new Date();
        await raced
          .insert(clientDeploys)
          .values(
            failing.map((clientId) => ({
              clientId,
              releaseId: release,
              runId: `deploy-failed-${clientId}`,
              status: "failed" as const,
              error: "smoke_check_failed",
              startedAt: now,
              endedAt: now,
              rolloutId: rollout?.id,
            }))
          )
          .onConflictDoNothing();
      });

      await rolloutPass({ ...env, DB: racing });

      await expect(startedOf([...waiting, ...failing])).resolves.toBe(0);
    }
  );

  it("starts nothing while a 429 blocks the deployer token, telling it once a block, nor past the budget's reserve", async () => {
    const release = await placedRelease("feat(core): over the budget");
    const waiting = await waitingClients("edge", "p-budget", 2);
    await releaseToEdge(env, [release]);
    const now = Date.now();
    const until = new Date(now + 5 * 60_000);
    await recordApiUsage(
      db,
      { clientId: "c-other", step: "upload" },
      {
        calls: 1,
        rated: 1,
        header: null,
        limit: { remaining: 1000, resetAt: until, at: new Date(now) },
        blockedUntil: until,
      }
    );

    await rolloutPass(env);
    await rolloutPass(env);
    const whileBlocked = {
      started: await startedOf(waiting),
      audited: await eventsOf("rollout.blocked", until.toISOString()),
      told: await db.$count(
        alerts,
        eq(alerts.key, `blocked:${until.getTime()}`)
      ),
    };
    // The block is over, but the window has under the reserve left.
    await db
      .update(apiBudget)
      .set({ blockedUntil: null, remaining: 199 })
      .where(eq(apiBudget.token, "DEPLOYER_API_TOKEN"));
    await rolloutPass(env);
    const underReserve = await startedOf(waiting);

    expect({ whileBlocked, underReserve }).toStrictEqual({
      whileBlocked: { started: 0, audited: 1, told: 1 },
      underReserve: 0,
    });
  });

  it("gives the slot of a client another runner holds to the next in order", async () => {
    const release = await placedRelease("feat(core): past busy clients");
    const busy = await waitingClients("edge", "c-busy", 8);
    const free = await waitingClients("edge", "d-free", 5);
    // Each busy client has a provisioning attempt starting a moment ago.
    await Promise.all(
      busy.map(
        async (clientId) =>
          await db.insert(clientRuns).values({
            clientId,
            runId: `${clientId}-pbusy`,
            kind: "provision_placed",
            claimedAt: new Date(),
          })
      )
    );
    await releaseToEdge(env, [release]);

    await rolloutPass(env);

    expect({
      busy: await startedOf(busy),
      free: await startedOf(free),
    }).toStrictEqual({ busy: 0, free: 1 });
  });
});
