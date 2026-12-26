import { operationPhases } from "@grasp-os/shared/deployer/hosting";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { releaseSteps, restoresFrom } from "@grasp-os/shared/release-apply";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq, inArray, like } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  alerts,
  apiBudget,
  auditEvents,
  channels,
  clientDeploys,
  clientProvisions,
  clientRuns,
  clients,
  clientWorkers,
  rollouts as rolloutRows,
} from "../src/db/schema.ts";
import { deployContext } from "../src/deploy/context.ts";
import { runClientProvision } from "../src/hosting/operation.ts";
import { startClientRelease } from "../src/hosting/operation/start.ts";
import { operationErrorCode } from "../src/hosting/operation/state.ts";
import { recordRunEnded } from "../src/rollout/deploy.ts";
import { rolloutPass } from "../src/rollout/scheduler.ts";
import { claimRun, currentRun, hasEnded, takeAttempt } from "../src/runners.ts";
import { adminWorkflow, adminWorkflows } from "../src/workflow-runs.ts";
import type { ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { releaseToEdge } from "./edge.ts";
import { db } from "./hosting.ts";
import { livePlacedClient, placedRelease, scriptsOf } from "./placed.ts";
import type { PlacedClient } from "./placed.ts";
import { onPi, retireRelease } from "./releases.ts";
import {
  deliverAlarm,
  ended,
  followAdminRuns,
  holdBatchOf,
  hurry,
  journalOf,
  reached,
  runObject,
  wrapBindingOf,
} from "./runs.ts";
import type { LostWrite } from "./runs.ts";
import { emptyStoreSecret, useStoreSecrets } from "./secrets-store.ts";

// One organization's rollout of a release, as the fleet's pass starts it
// (src/rollout/org-rollout.ts): a step a phase, restored once install
// started, broken where it can break. Each test starts the run as the pass
// will (`startRollout`): the client claimed, its deploy recorded, the run
// created.

const token = "test-deployer-token-org-rollout-5d2a9c";

/** How long a test waits for a run to get somewhere: long, as a loaded machine is slow. */
const patiently = { timeout: 20_000, interval: 50 } as const;
const cloudflare = mockCloudflareApi(token);
const rollouts = adminWorkflows.orgRollout;

/** A live client on `releaseId`, following Edge. */
const live = async (releaseId: string): Promise<PlacedClient> =>
  await livePlacedClient(cloudflare, releaseId, { channel: "edge" });

/**
 * Starts client `clientId`'s rollout of `releaseId`, as the pass does:
 * claimed in place of a run that ended (none while one goes, as for any
 * runner), its deploy recorded as the release's running rollout's, then
 * the run created. Its id; undefined
 * when another runner has the client.
 */
const startRollout = async (
  clientId: string,
  releaseId: string
): Promise<string | undefined> => {
  const current = await currentRun(env, clientId);
  if (current !== null && !hasEnded(current.status)) {
    return undefined;
  }
  const runId = await claimRun(
    db,
    "system",
    clientId,
    current?.runId ?? null,
    { action: "deploy.start", clientId, target: releaseId },
    { kind: "rollout", runId: `rollout-${crypto.randomUUID().slice(0, 12)}` }
  );
  if (runId === undefined) {
    return undefined;
  }
  // Edge's rollout of the release, as the pass admits it to, when there's one.
  const rollout = await db
    .select({ id: rolloutRows.id })
    .from(rolloutRows)
    .where(
      and(
        eq(rolloutRows.releaseId, releaseId),
        eq(rolloutRows.status, "running")
      )
    )
    .get();
  const deploy = {
    releaseId,
    runId,
    status: "deploying" as const,
    error: null,
    startedAt: new Date(),
    endedAt: null,
    rolloutId: rollout?.id ?? null,
  };
  await db
    .insert(clientDeploys)
    .values({ clientId, ...deploy })
    .onConflictDoUpdate({ target: clientDeploys.clientId, set: deploy });
  await adminWorkflow(env, rollouts).create({
    id: runId,
    params: { clientId, releaseId },
  });
  return runId;
};

/**
 * Client `clientId` claimed for a run of `releaseId`, its deploy recorded,
 * as the pass does, with no run created: a test runs its steps itself.
 */
const claimedDeploy = async (
  clientId: string,
  releaseId: string
): Promise<string> => {
  const current = await currentRun(env, clientId);
  const runId = await claimRun(
    db,
    "system",
    clientId,
    current?.runId ?? null,
    { action: "deploy.start", clientId, target: releaseId },
    { kind: "rollout", runId: `rollout-${crypto.randomUUID().slice(0, 12)}` }
  );
  if (runId === undefined) {
    throw new Error(`${clientId} wasn't claimed`);
  }
  const deploy = {
    releaseId,
    runId,
    status: "deploying" as const,
    error: null,
    startedAt: new Date(),
    endedAt: null,
    rolloutId: null,
  };
  await db
    .insert(clientDeploys)
    .values({ clientId, ...deploy })
    .onConflictDoUpdate({ target: clientDeploys.clientId, set: deploy });
  return runId;
};

/** `startRollout`, which must start. */
const rollOut = async (clientId: string, releaseId: string) => {
  const runId = await startRollout(clientId, releaseId);
  if (runId === undefined) {
    throw new Error(`${clientId}'s rollout didn't start`);
  }
  return runId;
};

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

/** Client `clientId`'s deploy, and the runner it has. */
const deployOf = async (clientId: string) => ({
  deploy:
    (await db
      .select({
        releaseId: clientDeploys.releaseId,
        status: clientDeploys.status,
        error: clientDeploys.error,
      })
      .from(clientDeploys)
      .where(eq(clientDeploys.clientId, clientId))
      .get()) ?? null,
  runner:
    (await db
      .select({ runId: clientRuns.runId })
      .from(clientRuns)
      .where(eq(clientRuns.clientId, clientId))
      .get()) ?? null,
});

/** Fields `keys` of the details of client `clientId`'s audit events `action`, in order. */
const auditedOf = async (
  clientId: string,
  action: string,
  keys: readonly string[] = []
): Promise<Record<string, unknown>[]> => {
  const rows = await db
    .select({ detail: auditEvents.detail })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.clientId, clientId), eq(auditEvents.action, action))
    )
    .orderBy(auditEvents.at);
  return rows.map(({ detail }) => {
    const parsed = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(detail ?? "{}"));
    return Object.fromEntries(keys.map((key) => [key, parsed[key]]));
  });
};

/** What client `clientId`'s alert says now, if it has one: the release it still runs too, when it names one. */
const alertOf = async (clientId: string) => {
  const row = await db
    .select({ failing: alerts.failing, event: alerts.event })
    .from(alerts)
    .where(eq(alerts.key, `deploy:${clientId}`))
    .get();
  if (row === undefined) {
    return null;
  }
  const { kind, runs } = z
    .object({ kind: z.string(), runs: z.string().optional() })
    .parse(JSON.parse(row.event));
  return {
    failing: row.failing,
    kind,
    ...(runs === undefined ? {} : { runs }),
  };
};

/** Uploads of client `client`'s scripts, by Worker, as the fake got them. */
const uploadsOf = async (client: PlacedClient) => {
  const scripts = await scriptsOf(client.clientId);
  const count = (script: string) =>
    cloudflare.calls.filter(
      ({ method, path }) =>
        method === "PUT" &&
        path.startsWith(`/accounts/${client.account.id}/`) &&
        path.endsWith(`/scripts/${script}`)
    ).length;
  return { connect: count(scripts.connect), core: count(scripts.core) };
};

/** Whether `call` uploads the Worker `script` names. */
const uploading =
  (script: string) =>
  (call: { method: string; path: string }): boolean =>
    call.method === "PUT" && call.path.endsWith(`/scripts/${script}`);

/** Run `id`'s attempts at its step `name` (or that step's rollback), as its journal keeps them. */
const attemptsAt = async (
  id: string,
  name: string,
  type: "do" | "rollback" = "do"
) => {
  const { steps, attempts } = await journalOf(rollouts, id);
  const step = steps.find((row) => row.name === name && row.type === type);
  return attempts
    .filter((row) => row.ordinal === step?.ordinal)
    .map(({ ended: how, error, retry_at: retryAt, ended_at: endedAt }) => ({
      ended: how,
      error,
      waited: retryAt === null || endedAt === null ? null : retryAt - endedAt,
    }));
};

/** How run `id`'s attempts at its step `name` (or that step's rollback) ended. */
const endsAt = async (
  id: string,
  name: string,
  type: "do" | "rollback" = "do"
) => {
  const attempts = await attemptsAt(id, name, type);
  return attempts.map(({ ended: how }) => how);
};

/** How run `id`'s restore's tries ended: the attempts at the rollback of `install`. */
const restoreEndsOf = async (id: string) =>
  await endsAt(id, restoresFrom, "rollback");

/** Once run `id`'s restore has had `count` tries fail. */
const restoreFailed = async (id: string, count: number): Promise<void> => {
  await vi.waitFor(async () => {
    const ends = await restoreEndsOf(id);
    const failed = ends.filter((how) => how === "failed");
    if (failed.length < count) {
      throw new Error(`Run ${id}'s restore failed ${failed.length} times`);
    }
  }, patiently);
};

/**
 * Times out run `id`'s attempt that's out, as its timeout passing would,
 * once `count` attempts timed out in all, and makes its retry due: the
 * retry's activation, delivered, which settles once that attempt does.
 */
const timeOut = async (
  id: string,
  count: number
): Promise<{ delivered: Promise<void> }> => {
  const stub = runObject(rollouts, id);
  await runInDurableObject(stub, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE attempts SET deadline = ?1, ended_at = ?1, ended = 'superseded' WHERE ended_at IS NULL",
      Date.now()
    );
  });
  await deliverAlarm(rollouts, id);
  await vi.waitFor(async () => {
    const { attempts } = await journalOf(rollouts, id);
    if (attempts.filter((row) => row.ended === "timed_out").length < count) {
      throw new Error(`Run ${id}'s attempt hasn't timed out yet`);
    }
  }, patiently);
  await runInDurableObject(stub, (_object, state) => {
    state.storage.sql.exec(
      "UPDATE attempts SET retry_at = ? WHERE ended = 'timed_out' AND retry_at IS NOT NULL",
      Date.now()
    );
  });
  // Delivered here: the host holds the run's own alarm back while the
  // activation the attempt that timed out is in still runs.
  return { delivered: deliverAlarm(rollouts, id) };
};

/** Once run `id` ended, its retries made due until then: how it ended. */
const hurriedToEnd = async (id: string) =>
  await vi.waitFor(
    async () => {
      await hurry(rollouts, id);
      return await ended(rollouts, id, 200);
    },
    { timeout: 20_000, interval: 50 }
  );

/** Every attempt of run `id` that failed with a 429, and how long its retry waited. */
const rateLimitedOf = async (id: string) => {
  const { attempts } = await journalOf(rollouts, id);
  return attempts
    .filter(({ error }) => error?.includes("cloudflare_429") === true)
    .map(({ retry_at: retryAt, ended_at: endedAt }) =>
      retryAt === null || endedAt === null ? null : retryAt - endedAt
    );
};

/**
 * Holds the caller of the next Cloudflare call `matches` picks out, once
 * it has its answer, until released: `read` waits until it is held there.
 */
const heldAfter = (matches: (call: ApiCall) => boolean) => {
  let answered = false;
  const released = Promise.withResolvers<unknown>();
  cloudflare.afterAnswering(matches, async () => {
    answered = true;
    await released.promise;
  });
  return {
    read: async () => {
      await vi.waitFor(() => {
        if (!answered) {
          throw new Error("The call hasn't been answered yet");
        }
      }, patiently);
    },
    release: () => {
      released.resolve(true);
    },
  };
};

/** A release whose core has one migration more than `migrations` before it. */
const withMigration = {
  migrations: {
    "0000_init.sql": "CREATE TABLE a (id TEXT);",
    "0001_more.sql": "CREATE TABLE b (id TEXT);",
  },
};

/** Its connect changed too, so a release and its restore upload it. */
const connectChanged = { connect: "export default { changed: true };" };

/** Sets aside what earlier tests left: their clients offboarded, and no release on any channel. */
const setAsideEarlierTests = async (): Promise<void> => {
  await db
    .update(clients)
    .set({ status: "offboarded" })
    .where(inArray(clients.status, ["active", "provisioning"]));
  await db.delete(channels);
  await db.delete(apiBudget);
};

/**
 * Client `clientId` as one still on `older` reads: its Workers and its
 * operation on it, as before the deployer named shapes (live on it, as no
 * operation of the deployer's would take it there).
 */
const runsOlder = async (clientId: string, older: string): Promise<void> => {
  await db
    .update(clientWorkers)
    .set({ releaseId: older })
    .where(eq(clientWorkers.clientId, clientId));
  await db
    .update(clientProvisions)
    .set({ releaseId: older })
    .where(eq(clientProvisions.clientId, clientId));
};

/** A live client on a release, and a release after it on Edge, which the rollout takes it to. */
const clientAndRelease = async (
  spec: Parameters<typeof placedRelease>[1] = {},
  before: Parameters<typeof placedRelease>[1] = {}
) => {
  const from = await placedRelease("feat(core): before", before);
  const client = await live(from);
  const to = await placedRelease("feat(core): the release", spec);
  await releaseToEdge(env, [to]);
  // What the fake got from here on is the rollout's.
  cloudflare.calls.length = 0;
  return { client, from, to };
};

describe("an organization's rollout", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("takes an organization to a release, a step a phase, records it done, and keeps what it saw of the API's limit", async () => {
    const { client, to } = await clientAndRelease(withMigration);
    await using _runs = followAdminRuns();
    const runId = await rollOut(client.clientId, to);
    const run = await ended(rollouts, runId);
    const { steps } = await journalOf(rollouts, runId);
    const budget = await db.select().from(apiBudget).get();

    expect({
      status: run.status,
      ...(await deployOf(client.clientId)),
      releases: await releasesOf(client.clientId),
      steps: steps.filter(({ type }) => type === "do").map(({ name }) => name),
      remaining: budget?.remaining === cloudflare.rateLimit.remaining,
      blocked: budget?.blockedUntil ?? null,
    }).toStrictEqual({
      status: "complete",
      deploy: { releaseId: to, status: "done", error: null },
      runner: null,
      releases: on(to),
      steps: ["start", ...operationPhases],
      remaining: true,
      blocked: null,
    });
  });

  // Each step's own last write lands, and its activation is lost before
  // the step's result is kept: another activation takes the run over and
  // runs the step again, which finds what it did.
  const afterEffect: Record<string, string> = {
    start:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step IS NULL",
    preflight:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'resources'",
    snapshot:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'snapshot'",
    migrate:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'migrations'",
    install:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'core'",
    probe:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'probe'",
    route:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND step = 'route'",
    record:
      "SELECT 1 FROM client_provisions WHERE client_id = ?1 AND release_id = ?2 AND status = 'done'",
  };

  it.each(Object.keys(afterEffect))(
    "runs its %s step again once its activation is lost after the step's effect, doing nothing twice",
    async (name) => {
      const { client, to } = await clientAndRelease(withMigration);
      let held: LostWrite | undefined;
      const query = afterEffect[name] ?? "";
      await using runs = followAdminRuns(async (stub, workflow) => {
        if (workflow !== rollouts) {
          return;
        }
        held = await holdBatchOf(
          stub,
          async (database) =>
            (await database
              .prepare(query)
              .bind(client.clientId, to)
              .first()) !== null
        );
      });
      try {
        await rollOut(client.clientId, to);
        const [runId] = runs.of(rollouts);
        if (runId === undefined || held === undefined) {
          throw new Error("The rollout's run wasn't started");
        }
        await held.committed;
        await deliverAlarm(rollouts, runId);
        const run = await ended(rollouts, runId);

        expect({
          status: run.status,
          ...(await deployOf(client.clientId)),
          releases: await releasesOf(client.clientId),
          uploads: await uploadsOf(client),
          migrated: cloudflare.calls.filter(
            ({ path, body }) =>
              path.endsWith("/query") &&
              JSON.stringify(body).includes("INSERT INTO d1_migrations") &&
              JSON.stringify(body).includes("0001_more")
          ).length,
          bookmarks: cloudflare.calls.filter(({ path }) =>
            path.endsWith("/time_travel/bookmark")
          ).length,
          restored: await auditedOf(client.clientId, "release.rollback"),
        }).toStrictEqual({
          status: "complete",
          deploy: { releaseId: to, status: "done", error: null },
          runner: null,
          releases: on(to),
          // A step run again after its upload went out reads it back, and
          // sends no more; connect, the same as the release before's, is
          // skipped.
          uploads: { connect: 0, core: 1 },
          migrated: 1,
          bookmarks: 1,
          restored: [],
        });
      } finally {
        held?.lose();
      }
    }
  );

  it("finishes a step the admin's redeploys cut off more often than its retries, as a cut-off spends none", async () => {
    const { client, to } = await clientAndRelease();
    const { core } = await scriptsOf(client.clientId);
    // Each try of the install is held as it reads core's script: there the
    // admin's redeploy cuts it off. One more than its retries.
    const coreRead = (call: ApiCall) =>
      call.method === "GET" && call.path.endsWith(`/scripts/${core}`);
    const cuts = Array.from({ length: 4 }, () => heldAfter(coreRead));
    const takeovers: Promise<void>[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      for (const cut of cuts) {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        await cut.read();
        takeovers.push(deliverAlarm(rollouts, runId));
      }
      const run = await ended(rollouts, runId);
      const install = await attemptsAt(runId, "install");

      expect({
        status: run.status,
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        install: install.map(({ ended: how }) => how),
      }).toStrictEqual({
        status: "complete",
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        releases: on(to),
        install: [
          "superseded",
          "superseded",
          "superseded",
          "superseded",
          "succeeded",
        ],
      });
    } finally {
      for (const cut of cuts) {
        cut.release();
      }
      await Promise.allSettled(takeovers);
      errors.mockRestore();
    }
  });

  it("restores nothing when the router's map takes the hostname and every route step loses the answer: reconciled, it's done", async () => {
    const { client, to } = await clientAndRelease();
    let lost = 0;
    await using runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
      await wrapBindingOf(stub, "ROUTER_HOSTS", (hosts) =>
        // SAFETY: an object whose prototype is `hosts` is a namespace: it
        // has every member, and the ones the route calls are set below.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        Object.assign(Object.create(hosts) as KVNamespace, {
          get: hosts.get.bind(hosts),
          put: async (...args: Parameters<KVNamespace["put"]>) => {
            await hosts.put(...args);
            // Every try of the route step: written, its answer lost.
            if (lost < 4) {
              lost += 1;
              throw new TypeError("Network connection lost.");
            }
          },
        })
      );
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rollOut(client.clientId, to);
      const [runId] = runs.of(rollouts);
      if (runId === undefined) {
        throw new Error("The rollout's run wasn't started");
      }
      const run = await ended(rollouts, runId);

      expect({
        status: run.status,
        lost,
        route: await endsAt(runId, "route"),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        restored: await auditedOf(client.clientId, "release.rollback"),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        // The run's steps failed, so it did; its deploy is done.
        status: "errored",
        lost: 4,
        route: ["failed", "failed", "failed", "failed"],
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        releases: on(to),
        restored: [],
        alert: null,
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("restores the release before when core's upload is refused once connect went live", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    cloudflare.failNext(uploading(core), 400);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      const run = await ended(rollouts, runId);

      expect({
        status: run.status,
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        // Each the release's, then the restore's: core's whole, as what
        // it ran was forgotten before the release's upload was sent.
        uploads: await uploadsOf(client),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
        // Put back, and told so: with the release it runs again.
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        status: "errored",
        deploy: {
          releaseId: to,
          status: "failed",
          error: "cloudflare_400_10000",
        },
        runner: null,
        releases: on(from),
        uploads: { connect: 2, core: 2 },
        failed: [{ error: "cloudflare_400_10000", restored: true }],
        alert: { failing: true, kind: "deploy_failed", runs: from },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tries core's upload again that Cloudflare refused over its startup limit, restoring nothing and counting no failure, and calls the release done once it lands", async () => {
    const { client, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    cloudflare.failNext(uploading(core), "startup-cpu");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      const run = await hurriedToEnd(runId);
      const install = await attemptsAt(runId, "install");

      expect({
        status: run.status,
        install: install.map(({ ended: how, error }) => ({
          how,
          startup: error?.includes("startup_cpu_exceeded") ?? false,
        })),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail"),
        restored: await auditedOf(client.clientId, "release.rollback"),
      }).toStrictEqual({
        status: "complete",
        install: [
          { how: "failed", startup: true },
          { how: "succeeded", startup: false },
        ],
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        releases: on(to),
        failed: [],
        restored: [],
      });
    } finally {
      errors.mockRestore();
    }
  });

  /** Where a deploy that changes a database fails, once it started migrating, and what runs then. */
  const afterMigration = [
    {
      at: "its migration, refused",
      fail: () => {
        cloudflare.failNext(
          (call) =>
            call.path.endsWith("/query") &&
            JSON.stringify(call.body).includes("CREATE TABLE b"),
          400
        );
      },
      cause: "d1_migration_failed",
      // Nothing went out: the release before, on what the migration did.
      runs: (from: string) => on(from),
      uploads: { connect: 0, core: 0 },
    },
    {
      at: "core's upload, refused",
      fail: (client: PlacedClient, core: string) => {
        cloudflare.failNext(uploading(core), 400);
      },
      cause: "cloudflare_400_10000",
      // Core never went out: it runs the release before's code on the new
      // schema, beside connect on the release.
      runs: (from: string, to: string) => ({ connect: to, core: from }),
      uploads: { connect: 0, core: 1 },
    },
    {
      at: "the probe, answered wrongly",
      fail: (client: PlacedClient) => {
        client.core.coreProbe = { asClient: "someone-else" };
      },
      cause: "probe_identity_mismatch",
      runs: (_from: string, to: string) => on(to),
      uploads: { connect: 0, core: 1 },
    },
  ];

  it.each(afterMigration)(
    "leaves an organization whose deploy changing a database failed at $at as it is, tells staff at once, and takes the next release as usual",
    async ({ fail, cause, runs, uploads }) => {
      const { client, from, to } = await clientAndRelease(withMigration);
      const { core } = await scriptsOf(client.clientId);
      fail(client, core);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      await using _runs = followAdminRuns();
      try {
        const runId = await rollOut(client.clientId, to);
        await ended(rollouts, runId);
        const failed = {
          ...(await deployOf(client.clientId)),
          releases: await releasesOf(client.clientId),
          uploads: await uploadsOf(client),
          restored: await auditedOf(client.clientId, "release.rollback"),
          audited: await auditedOf(client.clientId, "deploy.fail", [
            "error",
            "cause",
          ]),
          alert: await alertOf(client.clientId),
        };
        // The cure: a release after it, which the fleet's pass starts.
        delete client.core.coreProbe;
        const next = await placedRelease("fix(core): the fix", {
          migrations: {
            ...withMigration.migrations,
            "0002_fix.sql": "CREATE TABLE c (id TEXT);",
          },
        });
        await releaseToEdge(env, [next]);
        await rolloutPass(env);
        const { runner } = await deployOf(client.clientId);
        if (runner === null) {
          throw new Error("The pass started no deploy of the next release");
        }
        await ended(rollouts, runner.runId);

        expect({
          failed,
          fixed: {
            ...(await deployOf(client.clientId)),
            releases: await releasesOf(client.clientId),
          },
        }).toStrictEqual({
          failed: {
            deploy: {
              releaseId: to,
              status: "failed",
              error: "restore_refused",
            },
            runner: null,
            releases: runs(from, to),
            // The release's own uploads, and no restore's.
            uploads,
            restored: [],
            audited: [{ error: "restore_refused", cause }],
            alert: { failing: true, kind: "restore_refused" },
          },
          fixed: {
            deploy: { releaseId: next, status: "done", error: null },
            runner: null,
            releases: on(next),
          },
        });
      } finally {
        errors.mockRestore();
      }
    }
  );

  it("restores at once when the probe gets a definite wrong answer, every Worker uploaded whole again", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer; the
    // restore's connect upload finds it answering as it should again.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        delete client.core.coreProbe;
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      const run = await ended(rollouts, runId);

      expect({
        status: run.status,
        probe: await endsAt(runId, "probe"),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        uploads: await uploadsOf(client),
        restoredTo: await auditedOf(client.clientId, "release.rollback", [
          "cause",
        ]),
      }).toStrictEqual({
        status: "errored",
        // Not tried again: it answered, wrongly.
        probe: ["failed"],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "probe_binding_unanswered",
        },
        runner: null,
        releases: on(from),
        uploads: { connect: 2, core: 2 },
        restoredTo: [{ cause: "probe_binding_unanswered" }],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("leaves an organization as its failed deploy left it, telling staff at once, when the release before was retired as it deployed", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer: it goes back.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    // A deployer updated past the release before as the release goes out:
    // from its connect upload on, that release reads as retired.
    cloudflare.beforeAnswering(uploading(connect), async () => {
      await retireRelease(from);
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        uploads: await uploadsOf(client),
        restoredTo: await auditedOf(client.clientId, "release.rollback"),
        audited: await auditedOf(client.clientId, "deploy.fail", ["error"]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_refused" },
        runner: null,
        // Nothing confirms the release before reads what this one stored.
        releases: on(to),
        uploads: { connect: 1, core: 1 },
        restoredTo: [],
        audited: [{ error: "restore_refused" }],
        alert: { failing: true, kind: "restore_refused" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tries a probe again that got no answer, and calls the release done once it passes", async () => {
    const { client, to } = await clientAndRelease();
    // Core doesn't answer the signed probe until the step's first try
    // failed; then it does.
    client.core.coreProbe = "absent";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await rollOut(client.clientId, to);
      await vi.waitFor(
        async () => {
          const ends = await endsAt(runId, "probe");
          if (ends[0] !== "failed") {
            throw new Error("The probe step's first try hasn't failed yet");
          }
        },
        { timeout: 20_000, interval: 50 }
      );
      delete client.core.coreProbe;
      await using _runs = followAdminRuns();
      const run = await hurriedToEnd(runId);

      expect({
        status: run.status,
        probe: await endsAt(runId, "probe"),
        ...(await deployOf(client.clientId)),
        restored: await auditedOf(client.clientId, "release.rollback"),
      }).toStrictEqual({
        status: "complete",
        probe: ["failed", "succeeded"],
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        restored: [],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("looks again when the probe answered at another version than the health check just before it, as two versions of a deploy answer for a moment, and calls the release done", async () => {
    const { client, to } = await clientAndRelease();
    // The health check is answered first by a version the deploy made
    // before its last; the probe by the last. Both are asked again.
    client.core.healthAnswersFirst = [crypto.randomUUID()];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      const run = await hurriedToEnd(runId);

      expect({
        status: run.status,
        probe: await endsAt(runId, "probe"),
        ...(await deployOf(client.clientId)),
        restored: await auditedOf(client.clientId, "release.rollback"),
      }).toStrictEqual({
        status: "complete",
        probe: ["succeeded"],
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        restored: [],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("restores the release before while an isolate of the release that failed still answers first", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer. Once the
    // restore put the release before back, an isolate of the one that
    // failed answers its first look, health check and probe alike.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    const failed = crypto.randomUUID();
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        delete client.core.coreProbe;
        client.core.healthAnswersFirst = [failed];
        client.core.probeAnswersFirst = [{ version: failed, release: to }];
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await hurriedToEnd(runId);

      expect({
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        restore: ["succeeded"],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "probe_binding_unanswered",
        },
        runner: null,
        releases: on(from),
        failed: [{ error: "probe_binding_unanswered", restored: true }],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("goes on with a restore an earlier try started, never rolling it back again onto the release that failed", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer. The restore's
    // first try puts the release before back, and its core doesn't answer the
    // probe; the next try's does.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        client.core.coreProbe = "absent";
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await rollOut(client.clientId, to);
      await restoreFailed(runId, 1);
      delete client.core.coreProbe;
      await using _runs = followAdminRuns();
      await hurriedToEnd(runId);

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        rollbacks: await auditedOf(client.clientId, "release.rollback", [
          "from",
        ]),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        deploy: {
          releaseId: to,
          status: "failed",
          error: "probe_binding_unanswered",
        },
        runner: null,
        releases: on(from),
        // Started once, from the release that failed.
        rollbacks: [{ from: to }],
        failed: [{ error: "probe_binding_unanswered", restored: true }],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tells staff which binding failed the deploy, in plain words, though the restore's own retried try recorded another failure", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's App sandbox never answers; once the restore put the
    // release before's connect back, core doesn't answer at all, for a try.
    client.core.coreProbe = { down: ["LOADER"] };
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        client.core.coreProbe = "absent";
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await rollOut(client.clientId, to);
      await restoreFailed(runId, 1);
      delete client.core.coreProbe;
      // Followed only now: the next try waits out its retry delay until
      // core answers again.
      await using _runs = followAdminRuns();
      await hurriedToEnd(runId);
      const row = await db
        .select({ event: alerts.event })
        .from(alerts)
        .where(eq(alerts.key, `deploy:${client.clientId}`))
        .get();
      const words =
        "The App sandbox LOADER didn't answer the health check after the deploy.";

      expect({
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
          "detail",
        ]),
        alert: z
          .object({
            kind: z.string(),
            code: z.string(),
            restored: z.boolean(),
            runs: z.string(),
            detail: z.string(),
          })
          .parse(JSON.parse(row?.event ?? "{}")),
      }).toStrictEqual({
        restore: ["failed", "succeeded"],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "probe_binding_unanswered",
        },
        runner: null,
        releases: on(from),
        failed: [
          { error: "probe_binding_unanswered", restored: true, detail: words },
        ],
        alert: {
          kind: "deploy_failed",
          code: "probe_binding_unanswered",
          restored: true,
          runs: from,
          detail: words,
        },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("puts the release before back at once when the probe step never got an answer, every retry of the restore its own", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // Core never answers the signed probe, as one that crashes at its
    // start: every try of the probe step fails, and so does the release
    // before's probe in the restore's first try. The restore's second
    // try's connect upload (the deploy's, then each try's) finds it
    // answering.
    client.core.coreProbe = "absent";
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        cloudflare.beforeAnswering(uploading(connect), async () => {
          delete client.core.coreProbe;
        });
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await hurriedToEnd(runId);

      expect({
        probe: await endsAt(runId, "probe"),
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        probe: ["failed", "failed", "failed", "failed"],
        // Never probing the release that failed again: put back at once,
        // and tried again once its own probe failed a moment.
        restore: ["failed", "succeeded"],
        deploy: { releaseId: to, status: "failed", error: "probe_unanswered" },
        runner: null,
        releases: on(from),
        failed: [{ error: "probe_unanswered", restored: true }],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("spends none of the restore's retries on tries the admin's redeploys cut off", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer: the restore
    // runs.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    // From core's upload on, the client key's first read is the probe
    // step's; each of the restore's next three tries is held at its own,
    // where the admin's redeploy cuts it off.
    const cuts = 3;
    const holding = { on: false, released: Promise.withResolvers<unknown>() };
    let reads = 0;
    await using _runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
      await wrapBindingOf(stub, "CLIENT_KEY", (secret) => ({
        get: async () => {
          if (holding.on) {
            reads += 1;
            if (reads > 1 && reads <= cuts + 1) {
              await holding.released.promise;
            }
          }
          return await secret.get();
        },
      }));
    });
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.afterAnswering(uploading(core), async () => {
      holding.on = true;
    });
    // oxlint-enable require-await
    const readsReached = async (count: number) => {
      await vi.waitFor(() => {
        if (reads < count) {
          throw new Error(`The client key was read ${reads} times`);
        }
      }, patiently);
    };
    const takeovers: Promise<void>[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await rollOut(client.clientId, to);
      // The release before's core doesn't answer at first.
      await readsReached(2);
      client.core.coreProbe = "absent";
      for (let cut = 1; cut <= cuts; cut += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        await readsReached(cut + 1);
        takeovers.push(deliverAlarm(rollouts, runId));
      }
      // The try after the cut-offs fails for a moment, and is tried again.
      await restoreFailed(runId, 1);
      delete client.core.coreProbe;
      // The tries cut off go on where they were held, and act no more: the
      // run's alarm, its retry's, waits for their activations to end.
      holding.released.resolve(true);
      await hurriedToEnd(runId);

      expect({
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        restore: [
          "superseded",
          "superseded",
          "superseded",
          "failed",
          "succeeded",
        ],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "probe_binding_unanswered",
        },
        runner: null,
        releases: on(from),
        failed: [{ error: "probe_binding_unanswered", restored: true }],
      });
    } finally {
      holding.released.resolve(true);
      await Promise.allSettled(takeovers);
      errors.mockRestore();
    }
  });

  it("records a restore whose every retry failed a moment as failed once the pass settles its run, and tells staff at once", async () => {
    const { client, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The release's core finds a bucket that doesn't answer; once the
    // restore put the release before back, its core never answers the probe.
    client.core.coreProbe = { down: ["AUDIT_ARCHIVE"] };
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(uploading(connect), async () => {
      cloudflare.beforeAnswering(uploading(connect), async () => {
        client.core.coreProbe = "absent";
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      // For Edge's rollout, as the pass claims it: there its failure
      // counts, and holds it back from starting the organization again.
      const edge = await db
        .select({ id: rolloutRows.id })
        .from(rolloutRows)
        .where(
          and(eq(rolloutRows.channel, "edge"), eq(rolloutRows.releaseId, to))
        )
        .get();
      await db
        .update(clientDeploys)
        .set({ rolloutId: edge?.id })
        .where(eq(clientDeploys.clientId, client.clientId));
      const run = await hurriedToEnd(runId);
      const unsettled = await deployOf(client.clientId);
      await rolloutPass(env);

      expect({
        status: run.status,
        restore: await restoreEndsOf(runId),
        unsettled: unsettled.deploy?.status,
        ...(await deployOf(client.clientId)),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        status: "errored",
        restore: ["failed", "failed", "failed", "failed"],
        // The run ended with its deploy out; the pass settled it.
        unsettled: "deploying",
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        failed: [{ error: "restore_failed", cause: "run_ended" }],
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it.each([
    {
      what: "a release that failed its probe",
      after: { connect: "to", core: "to" },
      // The release's core answers as another client.
      fail: async (client: PlacedClient) => {
        client.core.coreProbe = { asClient: "someone-else" };
        await Promise.resolve();
      },
    },
    {
      what: "connect alone, core's upload refused",
      after: { connect: "to", core: "from" },
      fail: async (client: PlacedClient) => {
        const { core } = await scriptsOf(client.clientId);
        cloudflare.failNext(uploading(core), 400);
      },
    },
  ] as const)(
    "records a restore whose every try failed reading the client, before it took it, as failed once the pass settles its run, and tells staff at once: on $what",
    async ({ after, fail }) => {
      const { client, from, to } = await clientAndRelease(connectChanged);
      await fail(client);
      // Once the operation is recorded failed, the run's database refuses
      // every read of it: each try of the restore fails at its first read.
      const failedRead =
        'select "status" from "client_provisions" where "client_id" = ?';
      await using _runs = followAdminRuns(async (stub, workflow) => {
        if (workflow !== rollouts) {
          return;
        }
        await wrapBindingOf(stub, "DB", (database) =>
          // SAFETY: an object whose prototype is `database` is a database:
          // it has every member, and the ones the run calls are kept.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          Object.assign(Object.create(database) as D1Database, {
            prepare: (query: string) => {
              const statement = database.prepare(query);
              if (!/^select .* from "client_provisions"/u.test(query)) {
                return statement;
              }
              const refused = async (): Promise<void> => {
                const status = await database
                  .prepare(failedRead)
                  .bind(client.clientId)
                  .first("status");
                if (status === "failed") {
                  throw new Error("D1_ERROR: the database is unreachable");
                }
              };
              const guard = (bound: D1PreparedStatement): D1PreparedStatement =>
                // SAFETY: as above, a statement with every member, the ones
                // the run calls kept.
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                Object.assign(Object.create(bound) as D1PreparedStatement, {
                  bind: (...values: unknown[]) => guard(bound.bind(...values)),
                  all: async () => {
                    await refused();
                    return await bound.all();
                  },
                  raw: async () => {
                    await refused();
                    return await bound.raw();
                  },
                  first: async (column: string) => {
                    await refused();
                    return await bound.first(column);
                  },
                  run: async () => {
                    await refused();
                    return await bound.run();
                  },
                });
              return guard(statement);
            },
            exec: async (query: string) => await database.exec(query),
            withSession: (
              constraint?: Parameters<D1Database["withSession"]>[0]
            ) => database.withSession(constraint),
            batch: async <T>(statements: D1PreparedStatement[]) =>
              await database.batch<T>(statements),
          })
        );
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const runId = await rollOut(client.clientId, to);
        // For Edge's rollout, as the pass claims it: there its failure
        // counts, and holds it back from starting the organization again.
        const edge = await db
          .select({ id: rolloutRows.id })
          .from(rolloutRows)
          .where(
            and(eq(rolloutRows.channel, "edge"), eq(rolloutRows.releaseId, to))
          )
          .get();
        await db
          .update(clientDeploys)
          .set({ rolloutId: edge?.id })
          .where(eq(clientDeploys.clientId, client.clientId));
        const run = await hurriedToEnd(runId);
        const unsettled = await deployOf(client.clientId);
        await rolloutPass(env);

        expect({
          status: run.status,
          restore: await restoreEndsOf(runId),
          unsettled: unsettled.deploy?.status,
          ...(await deployOf(client.clientId)),
          releases: await releasesOf(client.clientId),
          failed: await auditedOf(client.clientId, "deploy.fail", [
            "error",
            "cause",
          ]),
          alert: await alertOf(client.clientId),
        }).toStrictEqual({
          status: "errored",
          restore: ["failed", "failed", "failed", "failed"],
          // The run ended with its deploy out, the release live; the pass
          // settled it.
          unsettled: "deploying",
          releases: {
            connect: after.connect === "to" ? to : from,
            core: after.core === "to" ? to : from,
          },
          deploy: { releaseId: to, status: "failed", error: "restore_failed" },
          runner: null,
          failed: [{ error: "restore_failed", cause: "run_ended" }],
          alert: { failing: true, kind: "restore_failed" },
        });
      } finally {
        errors.mockRestore();
      }
    }
  );

  it("records a restore that can't read what it deploys with as failed, and tells staff at once", async () => {
    const { client, to } = await clientAndRelease();
    const { core } = await scriptsOf(client.clientId);
    // Once core went live, the deployer's token is gone from Secrets Store.
    cloudflare.afterAnswering(uploading(core), async () => {
      await emptyStoreSecret(env.DEPLOYER_API_TOKEN, "DEPLOYER_API_TOKEN");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
          "restoreCode",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        // Both name the secret, which their words need.
        failed: [
          {
            error: "restore_failed",
            cause: "store_secret_missing: DEPLOYER_API_TOKEN",
            restoreCode: "store_secret_missing: DEPLOYER_API_TOKEN",
          },
        ],
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("keeps a release whose restore is refused, as the release before can't open the chats it stores, and tells staff at once", async () => {
    const { client, to } = await clientAndRelease(onPi("1.6.1"), onPi("1.4.2"));
    client.core.coreProbe = { asClient: "someone-else" };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_refused" },
        runner: null,
        releases: on(to),
        failed: [
          { error: "restore_refused", cause: "probe_identity_mismatch" },
        ],
        alert: { failing: true, kind: "restore_refused" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("keeps a release whose restore is refused, as the release before reads an older config than the admin writes, and tells staff at once", async () => {
    const older = await placedRelease("feat(core): an older shape", {
      coreConfigShape: coreConfigShape - 1,
    });
    const { client, to } = await clientAndRelease();
    await runsOlder(client.clientId, older);
    client.core.coreProbe = { asClient: "someone-else" };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_refused" },
        runner: null,
        failed: [
          { error: "restore_refused", cause: "probe_identity_mismatch" },
        ],
        alert: { failing: true, kind: "restore_refused" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("deploys an organization on a release whose core reads an older config nothing of it again, telling staff it needs a current release", async () => {
    const older = await placedRelease("feat(core): an older shape", {
      coreConfigShape: coreConfigShape - 1,
    });
    const client = await live(await placedRelease("feat(core): current"));
    await runsOlder(client.clientId, older);
    cloudflare.calls.length = 0;
    const uploads = client.account.scriptUploads.length;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      // The release it runs, again, as a shared secret's rotation does.
      const runId = await rollOut(client.clientId, older);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        uploaded: client.account.scriptUploads.length - uploads,
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: {
          releaseId: older,
          status: "failed",
          error: "release_older_than_config",
        },
        runner: null,
        uploaded: 0,
        alert: { failing: true, kind: "deploy_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("records a deploy that met a release newer than the admin as waiting for it, telling nobody", async () => {
    const client = await live(await placedRelease("feat(core): current"));
    const newer = await placedRelease("feat(core): a newer shape", {
      coreConfigShape: coreConfigShape + 1,
    });
    cloudflare.calls.length = 0;
    const uploads = client.account.scriptUploads.length;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      // Started past the pass's hold, as a run that read the manifest
      // where the pass couldn't would be.
      const runId = await rollOut(client.clientId, newer);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        uploaded: client.account.scriptUploads.length - uploads,
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: {
          releaseId: newer,
          status: "failed",
          error: "admin_older_than_release",
        },
        runner: null,
        uploaded: 0,
        alert: null,
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("records a restore whose own probe fails too, and tells staff at once", async () => {
    const { client, to } = await clientAndRelease(connectChanged);
    // Whatever runs, its core answers as another client.
    client.core.coreProbe = { asClient: "someone-else" };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        failed: [{ error: "restore_failed", cause: "probe_identity_mismatch" }],
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tells staff the release before still runs when its restore's upload is refused too, as nothing took the place of what the organization ran", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    // Core's upload is refused, and so is the restore's of the release before.
    cloudflare.failNext(uploading(core), 400);
    cloudflare.failNext(uploading(core), 400);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        releases: on(from),
        failed: [{ error: "restore_failed", cause: "cloudflare_400_10000" }],
        alert: { failing: true, kind: "restore_failed", runs: from },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tries the restore's upload again that Cloudflare refused over its startup limit, and restores the release before", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    // Core's upload is refused for good; the restore's once, over the limit.
    cloudflare.failNext(uploading(core), 400);
    cloudflare.failNext(uploading(core), "startup-cpu");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await hurriedToEnd(runId);

      expect({
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        restore: ["failed", "succeeded"],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "cloudflare_400_10000",
        },
        runner: null,
        releases: on(from),
        failed: [{ error: "cloudflare_400_10000", restored: true }],
      });
    } finally {
      errors.mockRestore();
    }
  });

  it.each([
    { what: "a release", again: false, ends: "restore_failed" },
    { what: "a run again of what it runs", again: true, ends: "run_ended" },
  ])(
    "settles $what that ended unrecorded once it reached its migrate step as $ends",
    async ({ again, ends }) => {
      const { client, from, to } = await clientAndRelease(withMigration);
      const { clientId } = client;
      const releaseId = again ? from : to;
      const runId = await claimedDeploy(clientId, releaseId);
      await startClientRelease(
        db,
        env.RELEASES,
        "system",
        { clientId, runId },
        {
          releaseId,
          again,
        }
      );
      // Its run dies once its restore point is kept, as a crash leaves it.
      await db
        .update(clientProvisions)
        .set({ step: "snapshot" })
        .where(eq(clientProvisions.clientId, clientId));

      await expect(
        recordRunEnded(
          db,
          { clientId, runId, releaseId },
          { terminated: false }
        )
      ).resolves.toBe(ends);
    }
  );

  it("tells staff at once, never that the release before still runs, when a run that changed a database ends unrecorded with every Worker on the release before", async () => {
    const { client, from, to } = await clientAndRelease({
      ...withMigration,
      ...connectChanged,
    });
    const { clientId } = client;
    const { connect } = await scriptsOf(clientId);
    // Its steps run here: it migrates, then connect's upload is refused,
    // and it ends before any restore records.
    const runId = await claimedDeploy(clientId, to);
    const held = { clientId, runId };
    await startClientRelease(db, env.RELEASES, "system", held, {
      releaseId: to,
    });
    cloudflare.failNext(uploading(connect), 400);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const stopped = await runClientProvision(await deployContext(env), held)
        .then(() => null)
        .catch((error: unknown) => operationErrorCode(error));
      await recordRunEnded(
        db,
        { clientId, runId, releaseId: to },
        { terminated: false }
      );

      expect({
        stopped,
        ...(await deployOf(clientId)),
        releases: await releasesOf(clientId),
        alert: await alertOf(clientId),
      }).toStrictEqual({
        stopped: "cloudflare_400_10000",
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        releases: on(from),
        // Its databases may be the release's: urgent, naming nothing it runs.
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("tells staff the release before still runs once every try, the restore's too, was refused over the startup limit and the pass settled the run", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    // Each of the install's four tries, then each of the restore's four.
    for (let refused = 0; refused < 8; refused += 1) {
      cloudflare.failNext(uploading(core), "startup-cpu");
    }
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      const run = await hurriedToEnd(runId);
      await rolloutPass(env);

      expect({
        status: run.status,
        restore: await restoreEndsOf(runId),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "cause",
        ]),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        status: "errored",
        restore: ["failed", "failed", "failed", "failed"],
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        releases: on(from),
        failed: [{ error: "restore_failed", cause: "run_ended" }],
        alert: { failing: true, kind: "restore_failed", runs: from },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("names no release the organization still runs when an upload landed unrecorded, its read-back refused, and the restore stopped on a refused read too", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    const readsConnect = (call: ApiCall) =>
      call.method === "GET" && call.path.endsWith(`/scripts/${connect}`);
    // Connect's upload lands; reading it back is refused, before what the
    // organization runs is recorded. The restore's first read of it is
    // refused too.
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.afterAnswering(uploading(connect), async () => {
      cloudflare.failNext(readsConnect, 400);
      cloudflare.afterAnswering(readsConnect, async () => {
        cloudflare.failNext(readsConnect, 400);
      });
    });
    // oxlint-enable require-await
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        // Recorded on the release before, though connect's upload landed.
        releases: await releasesOf(client.clientId),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        releases: on(from),
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("names no release the organization still runs when the restore's refusal leaves its Workers on two releases", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect, core } = await scriptsOf(client.clientId);
    // Core's upload is refused once connect went live; so is the restore's
    // upload of connect, the next one after it.
    cloudflare.failNext(uploading(core), 400);
    // oxlint-disable-next-line require-await -- the fake waits on it; nothing to wait for
    cloudflare.afterAnswering(uploading(core), async () => {
      cloudflare.failNext(uploading(connect), 400);
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using _runs = followAdminRuns();
    try {
      const runId = await rollOut(client.clientId, to);
      await ended(rollouts, runId);

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        alert: await alertOf(client.clientId),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "restore_failed" },
        runner: null,
        releases: { connect: to, core: from },
        alert: { failing: true, kind: "restore_failed" },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("ends a probe step that never got to its own work as lost at the probe, and restores the release before", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { core } = await scriptsOf(client.clientId);
    // From core's upload on, every read of the client key hangs: each try
    // of the probe step stops there, before probing, and times out.
    const holding = { on: false, released: Promise.withResolvers<unknown>() };
    let reads = 0;
    await using runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
      await wrapBindingOf(stub, "CLIENT_KEY", (secret) => ({
        get: async () => {
          if (holding.on) {
            reads += 1;
            await holding.released.promise;
          }
          return await secret.get();
        },
      }));
    });
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.afterAnswering(uploading(core), async () => {
      holding.on = true;
    });
    // oxlint-enable require-await
    const deliveries: Promise<void>[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rollOut(client.clientId, to);
      const [runId] = runs.of(rollouts);
      if (runId === undefined) {
        throw new Error("The rollout's run wasn't started");
      }
      const readsReached = async (count: number) => {
        await vi.waitFor(() => {
          if (reads < count) {
            throw new Error(`The client key was read ${reads} times`);
          }
        }, patiently);
      };
      // Each of its four tries times out where it's held.
      for (let tries = 1; tries <= 4; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        await readsReached(tries);
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        const { delivered } = await timeOut(runId, tries);
        deliveries.push(delivered);
      }
      // The restore reads the key too, then puts the release before back
      // without probing the release the probe step never got through.
      await readsReached(5);
      holding.released.resolve(true);
      const run = await ended(rollouts, runId);

      expect({
        status: run.status,
        probe: await endsAt(runId, "probe"),
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        status: "errored",
        probe: ["timed_out", "timed_out", "timed_out", "timed_out"],
        deploy: {
          releaseId: to,
          status: "failed",
          error: "attempt_lost: probe",
        },
        runner: null,
        releases: on(from),
        failed: [{ error: "attempt_lost: probe", restored: true }],
      });
    } finally {
      holding.released.resolve(true);
      await Promise.allSettled(deliveries);
      errors.mockRestore();
    }
  });

  it("restores the release before when staff terminate the run with rollback, never reconciling onto the one they stopped", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    let held: LostWrite | undefined;
    // Held at the probe step's record: the release is live and probed.
    await using runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
      held = await holdBatchOf(
        stub,
        async (database) =>
          (await database
            .prepare(afterEffect.probe ?? "")
            .bind(client.clientId, to)
            .first()) !== null
      );
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rollOut(client.clientId, to);
      const [runId] = runs.of(rollouts);
      if (runId === undefined || held === undefined) {
        throw new Error("The rollout's run wasn't started");
      }
      await held.committed;
      const instance = await adminWorkflow(env, rollouts).get(runId);
      // The restore runs while the attempt is still held: the terminate
      // ends the activation holding it.
      await instance.terminate({ rollback: true });
      await reached(rollouts, runId, "terminated");

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "run_terminated" },
        runner: null,
        releases: on(from),
        failed: [{ error: "run_terminated", restored: true }],
      });
    } finally {
      held?.lose();
      errors.mockRestore();
    }
  });

  it("restores the release before when staff terminate the run with rollback just after it finished, taking the client back", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    let held: LostWrite | undefined;
    // Held at the record step's write: the operation done, the client given back.
    await using runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
      held = await holdBatchOf(
        stub,
        async (database) =>
          (await database
            .prepare(afterEffect.record ?? "")
            .bind(client.clientId, to)
            .first()) !== null
      );
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rollOut(client.clientId, to);
      const [runId] = runs.of(rollouts);
      if (runId === undefined || held === undefined) {
        throw new Error("The rollout's run wasn't started");
      }
      await held.committed;
      const instance = await adminWorkflow(env, rollouts).get(runId);
      // The restore runs while the attempt is still held: the terminate
      // ends the activation holding it.
      await instance.terminate({ rollback: true });
      await reached(rollouts, runId, "terminated");

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "run_terminated" },
        runner: null,
        releases: on(from),
        failed: [{ error: "run_terminated", restored: true }],
      });
    } finally {
      held?.lose();
      errors.mockRestore();
    }
  });

  it("leaves the restore staff asked for be when the record step that finished records its end late, after the restore took the client back", async () => {
    const { client, from, to } = await clientAndRelease(connectChanged);
    const { connect } = await scriptsOf(client.clientId);
    // The record step's write lands (the operation done, the client given
    // back), and its answer is held until `answered`; each batch the run
    // writes after it is counted.
    const answered = Promise.withResolvers<unknown>();
    let holding = false;
    let after = 0;
    await using runs = followAdminRuns(async (stub, workflow) => {
      if (workflow !== rollouts) {
        return;
      }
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
            const results = await database.batch<T>(statements);
            if (holding) {
              after += 1;
            } else if (
              (await database
                .prepare(afterEffect.record ?? "")
                .bind(client.clientId, to)
                .first()) !== null
            ) {
              holding = true;
              await answered.promise;
            }
            return results;
          },
        })
      );
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rollOut(client.clientId, to);
      const [runId] = runs.of(rollouts);
      if (runId === undefined) {
        throw new Error("The rollout's run wasn't started");
      }
      await vi.waitFor(() => {
        if (!holding) {
          throw new Error("The record step hasn't written yet");
        }
      }, patiently);
      // The restore is held at its connect upload, the client claimed
      // back for it.
      const restoring = heldAfter(uploading(connect));
      const instance = await adminWorkflow(env, rollouts).get(runId);
      // The restore runs beside the attempt still held, in an activation
      // of its own: the terminate ends the one holding it.
      await instance.terminate({ rollback: true });
      await restoring.read();
      // The record step's answer arrives: it goes on to record the end.
      const before = after;
      answered.resolve(true);
      await vi.waitFor(() => {
        if (after <= before) {
          throw new Error("The record step hasn't recorded its end yet");
        }
      }, patiently);
      restoring.release();
      await reached(rollouts, runId, "terminated");

      expect({
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        done: await auditedOf(client.clientId, "deploy.done"),
        failed: await auditedOf(client.clientId, "deploy.fail", [
          "error",
          "restored",
        ]),
      }).toStrictEqual({
        deploy: { releaseId: to, status: "failed", error: "run_terminated" },
        runner: null,
        releases: on(from),
        done: [],
        failed: [{ error: "run_terminated", restored: true }],
      });
    } finally {
      answered.resolve(true);
      errors.mockRestore();
    }
  });

  it("keeps an attempt that timed out and goes on beside the steps after it from acting", async () => {
    const { client, to } = await clientAndRelease();
    // The first try of the preflight is held once it read the client's
    // databases; it times out there, its retry and the steps after it go
    // on, and only then does it.
    const first = heldAfter(
      (call) => call.method === "GET" && call.path.endsWith("/d1/database")
    );
    const deliveries: Promise<void>[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await rollOut(client.clientId, to);
      await first.read();
      const { delivered } = await timeOut(runId, 1);
      deliveries.push(delivered);
      await vi.waitFor(async () => {
        const claim = await db
          .select({ step: clientRuns.step })
          .from(clientRuns)
          .where(eq(clientRuns.clientId, client.clientId))
          .get();
        // The install's, or later: two steps on.
        if ((claim?.step ?? 99) < 5) {
          throw new Error("The steps after the preflight haven't taken it");
        }
      }, patiently);
      const resources = await auditedOf(client.clientId, "provision.resources");
      first.release();
      await vi.waitFor(() => {
        const stopped = errors.mock.calls.some((logged) =>
          JSON.stringify(logged).includes("runner_replaced")
        );
        if (!stopped) {
          throw new Error("The attempt that timed out hasn't stopped yet");
        }
      }, patiently);
      await using _runs = followAdminRuns();
      const run = await ended(rollouts, runId);

      expect({
        status: run.status,
        ...(await deployOf(client.clientId)),
        releases: await releasesOf(client.clientId),
        // Only the retry recorded the resources.
        resources: await auditedOf(client.clientId, "provision.resources"),
      }).toStrictEqual({
        status: "complete",
        deploy: { releaseId: to, status: "done", error: null },
        runner: null,
        releases: on(to),
        resources,
      });
    } finally {
      first.release();
      await Promise.allSettled(deliveries);
      errors.mockRestore();
    }
  });
});

describe("a 429 storm across organizations' rollouts", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("parks each step it refuses past the block, sends nothing again at once, and tells staff of the block once", async () => {
    const release = await placedRelease("feat(core): before");
    const clientsOut = await Promise.all([
      live(release),
      live(release),
      live(release),
    ]);
    const to = await placedRelease("feat(core): through the storm");
    await releaseToEdge(env, [to]);
    // The first calls of every run are refused: the token is blocked.
    const refused = 6;
    for (let n = 1; n <= refused; n += 1) {
      cloudflare.failCall(n, { retryAfter: "300" });
    }
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runIds = await Promise.all(
        clientsOut.map(async ({ clientId }) => await rollOut(clientId, to))
      );
      // Each run's step that met the block waits past it; then each is
      // hurried along, and the next refused ones wait again.
      const parked = await Promise.all(
        runIds.map(async (id) => {
          const refusedOf = async () => await rateLimitedOf(id);
          return await vi.waitFor(async () => {
            const waits = await refusedOf();
            if (waits.length === 0) {
              throw new Error(`Run ${id} hasn't met the block yet`);
            }
            return waits;
          }, patiently);
        })
      );
      await using _runs = followAdminRuns();
      await Promise.all(runIds.map(async (id) => await hurriedToEnd(id)));
      const blocked = await db
        .select({ key: alerts.key })
        .from(alerts)
        .where(like(alerts.key, "blocked:%"));
      const audited = await db.$count(
        auditEvents,
        eq(auditEvents.action, "rollout.blocked")
      );
      const deploys = await Promise.all(
        clientsOut.map(async ({ clientId }) => {
          const { deploy } = await deployOf(clientId);
          return deploy;
        })
      );

      expect({
        // Past Cloudflare's five-minute block, from when each failed.
        parked: parked.map((waits) => waits[0]),
        // Each refused call failed at once: none sent again in place.
        refused: cloudflare.calls.length >= refused,
        alerts: blocked.length,
        audited,
        deploys,
      }).toStrictEqual({
        parked: runIds.map(() => 300_000),
        refused: true,
        alerts: 1,
        audited: 1,
        deploys: clientsOut.map(() => ({
          releaseId: to,
          status: "done",
          error: null,
        })),
      });
    } finally {
      errors.mockRestore();
    }
  });
});

describe("the step fence", () => {
  it("lets a later step of the run take the client from any attempt of an earlier one, and nothing take it back", async () => {
    const clientId = `fence-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date();
    await db.insert(clients).values({
      id: clientId,
      name: "Fence",
      channel: "edge",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(clientRuns).values({
      clientId,
      runId: "rollout-fence",
      kind: "rollout",
      claimedAt: now,
    });
    const held = (step: number, attempt: number) => ({
      clientId,
      runId: "rollout-fence",
      attempt,
      attemptKey: `key-${step}`,
      step,
    });

    expect({
      first: await takeAttempt(db, held(2, 1)),
      retry: await takeAttempt(db, held(2, 2)),
      olderAttempt: await takeAttempt(db, held(2, 1)),
      laterStep: await takeAttempt(db, held(3, 1)),
      earlierStep: await takeAttempt(db, held(2, 3)),
      otherRun: await takeAttempt(db, { ...held(4, 1), runId: "rollout-x" }),
      unstepped: await takeAttempt(db, {
        clientId,
        runId: "rollout-fence",
        attempt: 9,
        attemptKey: "key-3",
      }),
    }).toStrictEqual({
      first: true,
      retry: true,
      olderAttempt: false,
      laterStep: true,
      earlierStep: false,
      otherRun: false,
      unstepped: false,
    });
  });
});

describe("the steps an install on its own premises shares", () => {
  it("runs the release's steps in their order, and restores from the one the rules say", () => {
    expect({
      first: operationPhases.slice(0, releaseSteps.length),
      restoresFrom,
    }).toStrictEqual({ first: [...releaseSteps], restoresFrom: "migrate" });
  });
});
