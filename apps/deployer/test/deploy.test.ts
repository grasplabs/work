import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import {
  manifestKey,
  releaseManifestSchema,
  sha256OfBytes,
} from "@grasp-os/shared/release";
import { env } from "cloudflare:workers";
import { and, eq, inArray, like } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { getClientSetup } from "../src/clients/setup.ts";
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
  releases,
} from "../src/db/schema.ts";
import { DeployError } from "../src/deploy/errors.ts";
import { importedManifest } from "../src/deploy/release.ts";
import { retryClient } from "../src/rollout/channels.ts";
import { rolloutLimits } from "../src/rollout/plan.ts";
import { channelsProgress } from "../src/rollout/progress.ts";
import { rolloutPass } from "../src/rollout/scheduler.ts";
import { checkRevocation } from "../src/rollout/shared-secrets.ts";
import { deliveredShared } from "../src/rollout/targets.ts";
import { adminWorkflow, adminWorkflows } from "../src/workflow-runs.ts";
import type { ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { releaseToEdge } from "./edge.ts";
import { db, staff } from "./hosting.ts";
import { livePlacedClient, placedRelease, scriptsOf } from "./placed.ts";
import type { PlacedClient } from "./placed.ts";
import { onPi } from "./releases.ts";
import {
  deliverAlarm,
  ended,
  followAdminRuns,
  holdBatchOf,
  reached,
  startsOf,
  timeOutAttempt,
} from "./runs.ts";
import type { LostWrite } from "./runs.ts";
import {
  emptyStoreSecret,
  setStoreSecret,
  useStoreSecrets,
} from "./secrets-store.ts";

// One client's deploy, as the rollout pass starts it (src/rollout/org-rollout.ts,
// src/rollout/scheduler.ts), broken where it can break. How it can fail,
// each tried below (the run's own steps broken one by one in
// org-rollout.test.ts):
// - a release that fails its probe once live left on the client, or
//   restored to one that can't read the chats it stores;
// - a client deployed while another runner (an apply, provisioning) has it;
// - an attempt that timed out, or lost its step's result, acting twice or
//   counted failed;
// - a deploy whose run was terminated left deploying for good;
// - a change in Secrets Store (a value changed, put back, added or
//   removed) never reaching a client, or reaching it again and again;
// - a secrets deploy that failed never tried again once staff retry;
// - an old secret called revocable while a client still runs it.

const token = "test-deployer-token-deploy-8c4e1b";
const cloudflare = mockCloudflareApi(token);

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
      // A rollout run's steps reach the call later than the wait's
      // default second under a busy suite.
      await vi.waitFor(
        () => {
          if (!answered) {
            throw new Error("The call hasn't been answered yet");
          }
        },
        { timeout: 20_000, interval: 50 }
      );
    },
    release: () => {
      released.resolve(true);
    },
  };
};

/** A call for a database's Time Travel bookmark. */
const isBookmark = ({ path }: ApiCall): boolean =>
  path.endsWith("/time_travel/bookmark");

/** A call that sends migration `0001_more.sql`, with its record. */
const isMoreSent = ({ path, body }: ApiCall): boolean =>
  path.endsWith("/query") &&
  JSON.stringify(body).includes("INSERT INTO d1_migrations") &&
  JSON.stringify(body).includes("0001_more");

/** A live client on `releaseId`, following Edge. */
const live = async (releaseId: string): Promise<PlacedClient> =>
  await livePlacedClient(cloudflare, releaseId, { channel: "edge" });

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

/** How many deploys of client `clientId` started, as the audit log keeps them. */
const startedOf = async (clientId: string): Promise<number> =>
  await db.$count(
    auditEvents,
    and(
      eq(auditEvents.clientId, clientId),
      eq(auditEvents.action, "deploy.start")
    )
  );

/** The shared secrets client `clientId`'s operation last delivered, by name, whatever Worker holds them. */
const deliveredNames = async (clientId: string): Promise<string[]> => {
  const row = await db
    .select({ progress: clientProvisions.progress })
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();
  const delivered = deliveredShared(row?.progress ?? null);
  return [
    ...new Set(
      Object.values(delivered).flatMap((prints) => Object.keys(prints))
    ),
  ].toSorted();
};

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
 * Release `releaseId` as one built at the deployer's config shape: its
 * manifest rewritten so, as an admin updated to the shape it was built at
 * would read it.
 */
const atAdminShape = async (releaseId: string): Promise<void> => {
  const stored = await env.RELEASES.get(manifestKey(releaseId));
  const manifest = releaseManifestSchema.parse(
    JSON.parse((await stored?.text()) ?? "{}")
  );
  const text = JSON.stringify({ ...manifest, coreConfigShape });
  await env.RELEASES.put(manifestKey(releaseId), text);
  await db
    .update(releases)
    .set({
      manifestSha256: await sha256OfBytes(new TextEncoder().encode(text)),
    })
    .where(eq(releases.id, releaseId));
};

/** The runner client `clientId` has, if any. */
const runnerOf = async (clientId: string) => {
  const [row] = await db
    .select({ runId: clientRuns.runId, kind: clientRuns.kind })
    .from(clientRuns)
    .where(eq(clientRuns.clientId, clientId));
  return row ?? null;
};

/** Whether `call` uploads one of client `client`'s scripts. */
const uploadOf = async (
  client: PlacedClient
): Promise<(call: ApiCall) => boolean> => {
  const { core, connect } = await scriptsOf(client.clientId);
  return (call) =>
    call.method === "PUT" &&
    (call.path.endsWith(`/scripts/${core}`) ||
      call.path.endsWith(`/scripts/${connect}`));
};

/**
 * The admin's runs as the test starts them, retries and sleeps going at
 * once: `tick` is the cron's rollout pass, `settle` waits for every deploy
 * started so far to end, `converge` ticks until nothing is left to do, and
 * `latest` is the newest deploy's run, once there is one.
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
    converge: async (): Promise<void> => {
      for (let round = 0; round < 4; round += 1) {
        const before = runs.of(adminWorkflows.orgRollout).length;
        // oxlint-disable-next-line no-await-in-loop -- one tick at a time
        await rolloutPass(env);
        // oxlint-disable-next-line no-await-in-loop -- one tick at a time
        await settle();
        if (runs.of(adminWorkflows.orgRollout).length === before) {
          return;
        }
      }
    },
    latest: async (): Promise<string> =>
      await vi.waitFor(() => {
        const last = runs.of(adminWorkflows.orgRollout).at(-1);
        if (last === undefined) {
          throw new Error("No deploy was started");
        }
        return last;
      }),
    [Symbol.asyncDispose]: async () => {
      await runs[Symbol.asyncDispose]();
    },
  };
};

/**
 * Sets aside what earlier tests left: their clients offboarded, and no
 * release on any channel.
 */
const setAsideEarlierTests = async (): Promise<void> => {
  await db
    .update(clients)
    .set({ status: "offboarded" })
    .where(inArray(clients.status, ["active", "provisioning"]));
  await db.delete(channels);
};

describe("a client's deploy", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("restores the release before when the release fails its probe once live, and records the deploy failed with the probe's code", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const client = await live(before);
    // Its connect changed too, so the release and its rollback upload it.
    const release = await placedRelease("feat(core): broken once live", {
      connect: "export default { broken: true };",
    });
    const isConnectUpload = (call: { method: string; path: string }) =>
      call.method === "PUT" &&
      call.path.startsWith(`/accounts/${client.account.id}/`) &&
      call.path.endsWith("-connect");
    // The release's core answers the probe as another client; the
    // rollback's connect upload finds it answering as it should again.
    client.core.coreProbe = { asClient: "someone-else" };
    // oxlint-disable require-await -- the fake waits on these; nothing to wait for
    cloudflare.beforeAnswering(isConnectUpload, async () => {
      cloudflare.beforeAnswering(isConnectUpload, async () => {
        delete client.core.coreProbe;
      });
    });
    // oxlint-enable require-await
    await using runs = followRuns();

    await releaseToEdge(env, [release]);
    await runs.converge();

    const [failed] = await db
      .select({ detail: auditEvents.detail })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, client.clientId),
          eq(auditEvents.action, "deploy.fail")
        )
      );

    expect({
      deploy: await deployOf(client.clientId),
      restored: z
        .object({ restored: z.boolean() })
        .parse(JSON.parse(failed?.detail ?? "{}")).restored,
      runs: await releasesOf(client.clientId),
      runner: await runnerOf(client.clientId),
    }).toStrictEqual({
      deploy: {
        releaseId: release,
        status: "failed",
        error: "probe_identity_mismatch",
      },
      restored: true,
      runs: on(before),
      runner: null,
    });
  });

  it("holds a release whose core reads a newer config than the admin writes, setting nobody aside and telling nobody, and takes it out once the admin reaches its shape", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const client = await live(before);
    const newer = await placedRelease("feat(core): a newer shape", {
      coreConfigShape: coreConfigShape + 1,
    });
    await using runs = followRuns();

    await releaseToEdge(env, [newer]);
    // More passes than set an organization aside after faults in a row.
    for (
      let pass = 0;
      pass < rolloutLimits.platformFaultsToSetAside + 2;
      pass += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one pass at a time
      await runs.converge();
    }
    const shown = async () => {
      const progress = await channelsProgress(env);
      const setup = await getClientSetup(
        env,
        client.clientId,
        new Date(Date.UTC(2026, 11, 3, 12, 0))
      );
      return {
        channel: progress.channels.find(({ channel }) => channel === "edge")
          ?.waitsForAdmin,
        setup: setup?.targetWaitsForAdmin,
      };
    };
    const held = {
      shown: await shown(),
      deploy: await deployOf(client.clientId),
      runs: await releasesOf(client.clientId),
      alerts: await db
        .select({ key: alerts.key })
        .from(alerts)
        .where(like(alerts.key, `%${client.clientId}%`)),
    };
    // The admin reaches the release's shape: the release reads exactly
    // what it writes now.
    await atAdminShape(newer);
    await runs.converge();

    expect({
      held,
      after: await releasesOf(client.clientId),
      shownAfter: await shown(),
    }).toStrictEqual({
      held: {
        shown: { channel: true, setup: true },
        deploy: null,
        runs: on(before),
        alerts: [],
      },
      after: on(newer),
      shownAfter: { channel: false, setup: false },
    });
  });

  it("says an organization pinned to a release newer than the admin waits for the admin, on Platform as on Setup, though no channel is on that release", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const client = await live(before);
    const newer = await placedRelease("feat(core): a newer shape", {
      coreConfigShape: coreConfigShape + 1,
    });
    await db
      .update(clients)
      .set({ pinnedReleaseId: newer })
      .where(eq(clients.id, client.clientId));
    await using runs = followRuns();
    await runs.converge();

    const progress = await channelsProgress(env);
    const edge = progress.channels.find(({ channel }) => channel === "edge");
    const setup = await getClientSetup(
      env,
      client.clientId,
      new Date(Date.UTC(2026, 11, 3, 12, 0))
    );

    expect({
      channel: edge?.waitsForAdmin,
      row: edge?.clients.find(({ id }) => id === client.clientId)?.retrying,
      setup: setup?.targetWaitsForAdmin,
      whereItIs: setup?.standing?.retrying,
      runs: await releasesOf(client.clientId),
    }).toStrictEqual({
      channel: false,
      row: "waits_for_admin",
      setup: true,
      whereItIs: "waits_for_admin",
      runs: on(before),
    });
  });

  it("takes the one free slot to a release that's ready when the first in line waits for the admin", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const waiting = await live(before);
    const pinned = await live(before);
    const newer = await placedRelease("feat(core): a newer shape", {
      coreConfigShape: coreConfigShape + 1,
    });
    const ready = await placedRelease("feat(core): ready");
    await db
      .update(clients)
      .set({ pinnedReleaseId: ready })
      .where(eq(clients.id, pinned.clientId));
    // Room for one run: the budget left in the deployer token's window.
    await db
      .insert(apiBudget)
      .values({
        token: "DEPLOYER_API_TOKEN",
        remaining: 230,
        resetAt: new Date(Date.now() + 60 * 60 * 1000),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: apiBudget.token,
        set: { remaining: 230, resetAt: new Date(Date.now() + 60 * 60 * 1000) },
      });
    await using runs = followRuns();
    try {
      // Edge's rollout comes first in line, and waits for the admin.
      await releaseToEdge(env, [newer]);
      await runs.tick();
      await runs.settle();

      expect({
        waiting: await releasesOf(waiting.clientId),
        pinned: await releasesOf(pinned.clientId),
      }).toStrictEqual({ waiting: on(before), pinned: on(ready) });
    } finally {
      await db.delete(apiBudget);
    }
  });

  it("goes on with every other deploy when one release's manifest can't be read", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const broken = await live(before);
    const fine = await live(before);
    const unreadable = await placedRelease("feat(core): its manifest gone");
    const ready = await placedRelease("feat(core): ready");
    await env.RELEASES.delete(manifestKey(unreadable));
    await db
      .update(clients)
      .set({ pinnedReleaseId: unreadable })
      .where(eq(clients.id, broken.clientId));
    await db
      .update(clients)
      .set({ pinnedReleaseId: ready })
      .where(eq(clients.id, fine.clientId));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using runs = followRuns();
    try {
      await runs.tick();
      await runs.settle();

      expect({
        fine: await releasesOf(fine.clientId),
        broken: await releasesOf(broken.clientId),
      }).toStrictEqual({ fine: on(ready), broken: on(before) });
    } finally {
      errors.mockRestore();
    }
  });

  it("refuses a release whose stored manifest is of an older format, saying so, and goes on with every other deploy", async () => {
    const before = await placedRelease("feat(core): before");
    await releaseToEdge(env, [before]);
    const older = await live(before);
    const fine = await live(before);
    const formerly = await placedRelease("feat(core): an older format");
    const ready = await placedRelease("feat(core): ready");
    // As an import before the manifest named its config shape kept it.
    const stored = await env.RELEASES.get(manifestKey(formerly));
    const { coreConfigShape: _shape, ...manifest } =
      releaseManifestSchema.parse(JSON.parse((await stored?.text()) ?? "{}"));
    const text = JSON.stringify(manifest);
    await env.RELEASES.put(manifestKey(formerly), text);
    await db
      .update(releases)
      .set({
        manifestSha256: await sha256OfBytes(new TextEncoder().encode(text)),
      })
      .where(eq(releases.id, formerly));
    await db
      .update(clients)
      .set({ pinnedReleaseId: formerly })
      .where(eq(clients.id, older.clientId));
    await db
      .update(clients)
      .set({ pinnedReleaseId: ready })
      .where(eq(clients.id, fine.clientId));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using runs = followRuns();
    try {
      await runs.tick();
      await runs.settle();

      expect({
        fine: await releasesOf(fine.clientId),
        older: await releasesOf(older.clientId),
        read: await importedManifest(db, env.RELEASES, formerly).catch(
          (error: unknown) =>
            error instanceof DeployError
              ? { code: error.code, message: error.message }
              : error
        ),
      }).toStrictEqual({
        fine: on(ready),
        older: on(before),
        read: {
          code: "release_format_retired",
          message: `${manifestKey(formerly)} (manifest) is of a format this deployer no longer reads: an older release's, refused`,
        },
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("leaves a release that fails its probe once live on the client when the release before can't read the chats it stores, and records why", async () => {
    const before = await placedRelease("feat(core): pi 1.4", onPi("1.4.2"));
    await releaseToEdge(env, [before]);
    const client = await live(before);
    const release = await placedRelease(
      "chore(deps): pi 1.6, broken once live",
      onPi("1.6.1")
    );
    client.core.coreProbe = { asClient: "someone-else" };
    await using runs = followRuns();

    await releaseToEdge(env, [release]);
    await runs.converge();

    expect({
      deploy: await deployOf(client.clientId),
      runs: await releasesOf(client.clientId),
      started: await startedOf(client.clientId),
    }).toStrictEqual({
      deploy: {
        releaseId: release,
        status: "failed",
        error: "restore_refused",
      },
      runs: on(release),
      started: 1,
    });
  });

  it("never deploys a client while another runner has it, and deploys it once that run has ended", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    const release = await placedRelease("feat(core): wait your turn");
    const runId = `${client.clientId}-pheld`;
    await db.insert(clientRuns).values({
      clientId: client.clientId,
      runId,
      kind: "provision_placed",
      claimedAt: new Date(),
    });
    await using runs = followRuns();
    await releaseToEdge(env, [release]);

    await runs.converge();
    const whileHeld = {
      deploy: await deployOf(client.clientId),
      releases: await releasesOf(client.clientId),
      runner: await runnerOf(client.clientId),
    };
    // An hour on, the attempt never started: it has ended.
    await db
      .update(clientRuns)
      .set({ claimedAt: new Date(Date.now() - 3_600_000) })
      .where(eq(clientRuns.clientId, client.clientId));
    await runs.converge();

    expect({
      whileHeld,
      releases: await releasesOf(client.clientId),
    }).toStrictEqual({
      whileHeld: {
        deploy: null,
        releases: on(before),
        runner: { runId, kind: "provision_placed" },
      },
      releases: on(release),
    });
  });

  it("deploys a client once when its deploy's attempt times out and its retry runs, the attempt that timed out acting no more", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    const release = await placedRelease("feat(core): on a retry");
    // Each attempt is held once a script of the client was uploaded: the
    // first times out there, and its retry starts.
    const first = heldAfter(await uploadOf(client));
    const retry = heldAfter(await uploadOf(client));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using runs = followRuns();
    try {
      await releaseToEdge(env, [release]);
      await runs.tick();
      const runId = await runs.latest();
      await first.read();
      const { retried } = await timeOutAttempt(
        adminWorkflows.orgRollout,
        runId
      );
      // The retry takes the client, then waits, before it sends, for the
      // call the one that timed out still has on its way. That one goes on
      // and is refused at its next check.
      await vi.waitFor(async () => {
        const claim = await db
          .select({ attempt: clientRuns.attempt })
          .from(clientRuns)
          .where(eq(clientRuns.clientId, client.clientId))
          .get();
        if ((claim?.attempt ?? 0) < 2) {
          throw new Error("The retry hasn't taken the client yet");
        }
      });
      first.release();
      await vi.waitFor(() => {
        const stopped = errors.mock.calls.some((logged) =>
          JSON.stringify(logged).includes("runner_replaced")
        );
        if (!stopped) {
          throw new Error("The attempt that timed out hasn't stopped yet");
        }
      });
      await retry.read();
      retry.release();
      await retried;
      await runs.settle();
    } finally {
      // Whatever failed, no run is left held, and console is itself again.
      first.release();
      retry.release();
      errors.mockRestore();
    }

    expect({
      deploy: await deployOf(client.clientId),
      releases: await releasesOf(client.clientId),
      runner: await runnerOf(client.clientId),
    }).toStrictEqual({
      deploy: { releaseId: release, status: "done", error: null },
      releases: on(release),
      runner: null,
    });
  });

  it("cuts a deploy's attempt once it kept its restore point, as an admin redeploy would, and its retry keeps that one and migrates once", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    const release = await placedRelease("feat(core): a table more", {
      migrations: {
        "0000_init.sql": "CREATE TABLE a (id TEXT);",
        "0001_more.sql": "CREATE TABLE b (id TEXT);",
      },
    });
    const scripts = await scriptsOf(client.clientId);
    const core = client.account.d1.find(
      ({ name }) => name === `${scripts.core}-db`
    );
    // The attempt is held once its restore point is kept, as it reads
    // which migrations core's database still needs: there the admin's
    // redeploy cuts it, before anything migrated.
    const first = heldAfter(
      (call: ApiCall) =>
        cloudflare.calls.some(isBookmark) &&
        call.path.endsWith(`/d1/database/${core?.uuid ?? "none"}/query`) &&
        JSON.stringify(call.body).includes("SELECT name FROM d1_migrations")
    );
    const takeovers: Promise<void>[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using runs = followRuns();
    try {
      await releaseToEdge(env, [release]);
      await runs.tick();
      const runId = await runs.latest();
      await first.read();
      const cutAt = {
        bookmarks: cloudflare.calls.filter(isBookmark).length,
        sent: cloudflare.calls.filter(isMoreSent).length,
      };
      // Another activation takes the run over, as after the restart.
      takeovers.push(deliverAlarm(adminWorkflows.orgRollout, runId));
      const run = await ended(adminWorkflows.orgRollout, runId);

      expect({
        cutAt,
        status: run.status,
        deploy: await deployOf(client.clientId),
        releases: await releasesOf(client.clientId),
        bookmarks: cloudflare.calls.filter(isBookmark).length,
        sent: cloudflare.calls.filter(isMoreSent).length,
      }).toStrictEqual({
        cutAt: { bookmarks: 1, sent: 0 },
        status: "complete",
        deploy: { releaseId: release, status: "done", error: null },
        releases: on(release),
        bookmarks: 1,
        sent: 1,
      });
    } finally {
      first.release();
      await Promise.allSettled(takeovers);
      errors.mockRestore();
    }
  });

  it("counts a deploy done when its attempt loses the step's result after the operation completed", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    const release = await placedRelease("feat(core): deployed, result lost");
    let held: LostWrite | undefined;
    // Held once the deploy's operation on the client is done: its last
    // write, which also gave the client's attempt back.
    using deploys = startsOf(adminWorkflows.orgRollout, async (stub) => {
      held = await holdBatchOf(stub, async (database) => {
        const row = await database
          .prepare(
            "SELECT status, release_id AS releaseId FROM client_provisions WHERE client_id = ?"
          )
          .bind(client.clientId)
          .first<{ status: string; releaseId: string }>();
        return row?.status === "done" && row.releaseId === release;
      });
    });
    try {
      await releaseToEdge(env, [release]);
      await rolloutPass(env);
      const [started] = deploys.started;
      if (started === undefined || held === undefined) {
        throw new Error("The deploy's run wasn't started");
      }
      await held.committed;
      // The activation is lost before the step's result is kept: the step
      // runs again, finds the deploy's operation done, and goes on.
      await deliverAlarm(adminWorkflows.orgRollout, started);
      const run = await ended(adminWorkflows.orgRollout, started);

      expect({
        status: run.status,
        deploy: await deployOf(client.clientId),
        releases: await releasesOf(client.clientId),
        runner: await runnerOf(client.clientId),
      }).toStrictEqual({
        status: "complete",
        deploy: { releaseId: release, status: "done", error: null },
        releases: on(release),
        runner: null,
      });
    } finally {
      held?.lose();
    }
  });

  it("settles a deploy whose run was terminated mid-way as failed on the next tick, and deploys the client again once staff retry", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    const release = await placedRelease("feat(core): terminated");
    const held = heldAfter(await uploadOf(client));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await using runs = followRuns();
    let settled: Awaited<ReturnType<typeof deployOf>> = null;
    try {
      await releaseToEdge(env, [release]);
      await runs.tick();
      const runId = await runs.latest();
      await held.read();
      const instance = await adminWorkflow(env, adminWorkflows.orgRollout).get(
        runId
      );
      await instance.terminate();
      await reached(adminWorkflows.orgRollout, runId, "terminated");
      held.release();
      await runs.tick();
      settled = await deployOf(client.clientId);
    } finally {
      held.release();
      errors.mockRestore();
    }
    await retryClient(env, staff, { clientId: client.clientId });
    await runs.converge();

    expect({
      settled,
      releases: await releasesOf(client.clientId),
    }).toStrictEqual({
      settled: { releaseId: release, status: "failed", error: "run_ended" },
      releases: on(release),
    });
  });
});

/** The shared-secret fingerprints client `clientId`'s operation last delivered, by Worker. */
const printsOf = async (clientId: string) => {
  const row = await db
    .select({ progress: clientProvisions.progress })
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();
  return deliveredShared(row?.progress ?? null);
};

describe("shared secrets as desired state", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("deploys each client once when Secrets Store changes, then calls the changed secret revocable", async () => {
    const release = await placedRelease("feat(core): runs");
    await releaseToEdge(env, [release]);
    const first = await live(release);
    const second = await live(release);
    await using runs = followRuns();
    // Given what the store holds by their deploys: nothing to do.
    await runs.converge();
    const before = [
      await startedOf(first.clientId),
      await startedOf(second.clientId),
    ];
    // Deploy platform copied a new OpenAI key into the store.
    await setStoreSecret(
      env.OPENAI_API_KEY,
      "OPENAI_API_KEY",
      "grasp-openai-key-rotated"
    );

    await runs.converge();
    // Settled: further ticks start nothing more.
    await runs.converge();
    const revocation = await checkRevocation(env);

    expect({
      before,
      started: [
        await startedOf(first.clientId),
        await startedOf(second.clientId),
      ],
      deploys: [
        await deployOf(first.clientId),
        await deployOf(second.clientId),
      ],
      revocable:
        typeof revocation === "string"
          ? revocation
          : revocation.revocable.includes("OPENAI_API_KEY"),
      behind:
        typeof revocation === "string"
          ? revocation
          : revocation.behind.OPENAI_API_KEY,
    }).toStrictEqual({
      before: [0, 0],
      started: [1, 1],
      deploys: [
        { releaseId: release, status: "done", error: null },
        { releaseId: release, status: "done", error: null },
      ],
      revocable: true,
      behind: [],
    });
  });

  it("deploys a client again when the store's earlier value is put back", async () => {
    const release = await placedRelease("feat(core): runs");
    await releaseToEdge(env, [release]);
    const client = await live(release);
    const original = await printsOf(client.clientId);
    await using runs = followRuns();
    await setStoreSecret(
      env.OPENAI_API_KEY,
      "OPENAI_API_KEY",
      "grasp-openai-key-new"
    );
    await runs.converge();
    const changed = await printsOf(client.clientId);

    // Put back as it was.
    await setStoreSecret(
      env.OPENAI_API_KEY,
      "OPENAI_API_KEY",
      "grasp-openai-key"
    );
    await runs.converge();
    await runs.converge();

    expect({
      changedAway:
        changed.connect?.OPENAI_API_KEY !== original.connect?.OPENAI_API_KEY,
      restored: await printsOf(client.clientId),
      started: await startedOf(client.clientId),
    }).toStrictEqual({ changedAway: true, restored: original, started: 2 });
  });

  it("delivers a provider key added to the store to a client that didn't have it", async () => {
    const release = await placedRelease("feat(core): runs");
    await releaseToEdge(env, [release]);
    const client = await live(release);
    await using runs = followRuns();
    const before = await deliveredNames(client.clientId);
    await setStoreSecret(
      env.ANTHROPIC_API_KEY,
      "ANTHROPIC_API_KEY",
      "anthropic-key"
    );

    await runs.converge();
    await runs.converge();
    const after = await deliveredNames(client.clientId);

    expect({
      before: before.includes("ANTHROPIC_API_KEY"),
      after: after.includes("ANTHROPIC_API_KEY"),
      started: await startedOf(client.clientId),
      deploy: await deployOf(client.clientId),
    }).toStrictEqual({
      before: false,
      after: true,
      started: 1,
      deploy: { releaseId: release, status: "done", error: null },
    });
  });

  it("takes a provider key removed from the store off a client that had it", async () => {
    const release = await placedRelease("feat(core): runs");
    await releaseToEdge(env, [release]);
    await setStoreSecret(
      env.ANTHROPIC_API_KEY,
      "ANTHROPIC_API_KEY",
      "anthropic-key"
    );
    const client = await live(release);
    await using runs = followRuns();
    const before = await deliveredNames(client.clientId);
    // Staff take the key out of the store.
    await emptyStoreSecret(env.ANTHROPIC_API_KEY, "ANTHROPIC_API_KEY");

    await runs.converge();
    await runs.converge();
    const after = await deliveredNames(client.clientId);

    expect({
      before: before.includes("ANTHROPIC_API_KEY"),
      after: after.includes("ANTHROPIC_API_KEY"),
      started: await startedOf(client.clientId),
      deploy: await deployOf(client.clientId),
    }).toStrictEqual({
      before: true,
      after: false,
      started: 1,
      deploy: { releaseId: release, status: "done", error: null },
    });
  });

  it("leaves a client whose secrets deploy failed until staff retry, then deploys it again", async () => {
    const release = await placedRelease("feat(core): runs");
    await releaseToEdge(env, [release]);
    const client = await live(release);
    await using runs = followRuns();
    await setStoreSecret(
      env.OPENAI_API_KEY,
      "OPENAI_API_KEY",
      "grasp-openai-key-rotated"
    );
    // The secrets deploy's first upload is refused: nothing is delivered.
    cloudflare.failNext(await uploadOf(client), 400);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let failed: Awaited<ReturnType<typeof deployOf>> = null;
    let whileFailed = 0;
    try {
      await runs.converge();
      failed = await deployOf(client.clientId);
      // Failed: ticks leave it for staff.
      await runs.converge();
      whileFailed = await startedOf(client.clientId);
    } finally {
      errors.mockRestore();
    }

    await retryClient(env, staff, { clientId: client.clientId });
    await runs.converge();

    expect({
      failed: failed?.status,
      whileFailed,
      started: await startedOf(client.clientId),
      deploy: await deployOf(client.clientId),
    }).toStrictEqual({
      failed: "failed",
      whileFailed: 1,
      started: 2,
      deploy: { releaseId: release, status: "done", error: null },
    });
  });

  it.each([
    {
      connect: "names the version its operation recorded",
      answering: "recorded" as const,
      held: false,
    },
    {
      connect: "answers as an earlier version",
      answering: "earlier" as const,
      held: true,
    },
    {
      connect: "names a newer version than its operation recorded",
      answering: "newer" as const,
      held: true,
    },
    {
      connect: "names no version (down, or no version metadata)",
      answering: null,
      held: true,
    },
  ])(
    "calls a namespace connect's secret revocable only while core's health says connect $connect",
    async ({ answering, held }) => {
      const release = await placedRelease("feat(core): runs");
      const internal = await live(release);
      const { clientId } = internal;
      const operation = await db
        .select({ progress: clientProvisions.progress })
        .from(clientProvisions)
        .where(eq(clientProvisions.clientId, clientId))
        .get();
      const { shared } = z
        .object({
          shared: z.record(z.string(), z.record(z.string(), z.string())),
        })
        .parse(JSON.parse(operation?.progress ?? "{}"));
      // Its connect in the namespace: drift reads it, as its core, through
      // core's health, which names the version connect answers as. Its
      // operation delivered the store's OpenAI key, as on record.
      expect(shared.connect).toHaveProperty("OPENAI_API_KEY");

      // A version of connect's other than the one its operation recorded.
      const earlier = "an-earlier-version";
      if (answering === "earlier") {
        internal.core.connectAnswering = earlier;
      } else if (answering === "newer") {
        await db
          .update(clientWorkers)
          .set({ versionId: earlier })
          .where(
            and(
              eq(clientWorkers.clientId, clientId),
              eq(clientWorkers.worker, "connect")
            )
          );
      } else if (answering === null) {
        internal.core.connectAnswering = null;
      }

      const revocation = await checkRevocation(env);
      expect(
        typeof revocation === "string"
          ? revocation
          : {
              revocable: revocation.revocable.includes("OPENAI_API_KEY"),
              behind: revocation.behind.OPENAI_API_KEY,
            }
      ).toStrictEqual({ revocable: !held, behind: held ? [clientId] : [] });
    }
  );
});
