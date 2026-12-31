import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { actors } from "../src/actors.ts";
import { applySettings } from "../src/clients/apply.ts";
import { setSignIn } from "../src/clients/settings.ts";
import {
  clientProvisions,
  clientRuns,
  clients,
  clientWorkers,
} from "../src/db/schema.ts";
import { deployContext, deploySecrets } from "../src/deploy/context.ts";
import { rotateClientSecrets } from "../src/deploy/rotation.ts";
import { runClientProvision } from "../src/hosting/operation.ts";
import { startClientRelease } from "../src/hosting/operation/start.ts";
import { readClientDrift } from "../src/rollout/drift.ts";
import { isConfigPending } from "../src/rollout/targets.ts";
import { claimRun, releaseRun } from "../src/runners.ts";
import type { HeldClient } from "../src/runners.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import type { ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { clientScripts } from "./grasp-account.ts";
import { db, staff } from "./hosting.ts";
import { livePlacedClient, placedRelease, scriptsOf } from "./placed.ts";
import type { PlacedClient } from "./placed.ts";
import {
  deliverAlarm,
  holdBatchOf,
  hurry,
  journalOf,
  ended as runEnded,
  startsOf,
  timeOutAttempt,
} from "./runs.ts";
import type { LostWrite } from "./runs.ts";
import { emptyStoreSecret, useStoreSecrets } from "./secrets-store.ts";

// Applying a client's settings: its release run again, as a run of its
// own (src/clients/apply.ts), and what a client's changes count as once
// its core runs them. How it can fail, each tried below:
// - a run that stops before it could run, leaving the client held;
// - an attempt that timed out, or lost its step's result, acting twice;
// - a change made while a run goes on counted as live;
// - drift read as in sync once the client was changed outside the admin;
// - a step a 429 refused tried again inside Cloudflare's five-minute
//   block, which extends the block on the stage's one deployer token.

const token = "test-deployer-token-apply-5d1e7a";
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
      await vi.waitFor(() => {
        if (!answered) {
          throw new Error("The call hasn't been answered yet");
        }
      });
    },
    release: () => {
      released.resolve(true);
    },
  };
};

/** A live client on `releaseId`. */
const live = async (releaseId: string): Promise<PlacedClient> =>
  await livePlacedClient(cloudflare, releaseId);

/** The release each of the client's Workers runs, as the admin recorded it, by Worker. */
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

/** Pins client `clientId` to `releaseId` (or none) as its record alone: no deploy of it. */
const pinTo = async (clientId: string, releaseId: string | null) => {
  await db
    .update(clients)
    .set({ pinnedReleaseId: releaseId })
    .where(eq(clients.id, clientId));
};

/** Both Workers on `releaseId`. */
const on = (releaseId: string) => ({ connect: releaseId, core: releaseId });

/** The runner client `clientId` has, if any. */
const runnerOf = async (clientId: string) => {
  const [row] = await db
    .select({ runId: clientRuns.runId, kind: clientRuns.kind })
    .from(clientRuns)
    .where(eq(clientRuns.clientId, clientId));
  return row ?? null;
};

/** A new attempt holding client `clientId`, as starting a release claims one. */
const attemptOf = async (clientId: string): Promise<HeldClient> => {
  const before = await runnerOf(clientId);
  const runId = await claimRun(
    db,
    staff,
    clientId,
    before?.runId ?? null,
    { action: "client.release_placed", clientId },
    {
      kind: "provision_placed",
      runId: `${clientId}-p${crypto.randomUUID().slice(0, 8)}`,
    }
  );
  if (runId === undefined) {
    throw new Error("The attempt wasn't claimed");
  }
  return { clientId, runId };
};

/** How many uploads each of `client`'s scripts has had. */
const uploadsOf = (client: PlacedClient): number =>
  client.account.scriptUploads.length;

describe("applying a client's settings", () => {
  useStoreSecrets({ deployer: token });

  it("applies a client's settings by running its release again", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await live(release);
    const uploads = uploadsOf(client);
    const runId = await applySettings(env, staff, client.clientId);
    const ended = await runEnded(adminWorkflows.applyClient, runId);
    expect({
      status: ended.status,
      uploadedAgain: uploadsOf(client) > uploads,
      releases: await releasesOf(client.clientId),
      runner: await runnerOf(client.clientId),
    }).toStrictEqual({
      status: "complete",
      uploadedAgain: true,
      releases: on(release),
      runner: null,
    });
  });

  it("applies a client's settings after a release that changes a database failed before it migrated anything", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await live(release);
    const changed = await placedRelease("feat(core): a table more", {
      migrations: {
        "0000_init.sql": "CREATE TABLE a (id TEXT);",
        "0001_more.sql": "CREATE TABLE b (id TEXT);",
      },
    });
    const held = await attemptOf(client.clientId);
    await startClientRelease(db, env.RELEASES, staff, held, {
      releaseId: changed,
    });
    const context = await deployContext(env);
    // Its preflight's first call is refused outright: nothing migrated.
    cloudflare.failNext(() => true, 400);
    const failed = await runClientProvision(context, held)
      .then(() => false)
      .catch(() => true);
    // Its runner gives the client back, as a run that ends does.
    await releaseRun(db, held);

    const runId = await applySettings(env, staff, client.clientId);
    const ended = await runEnded(adminWorkflows.applyClient, runId);

    expect({
      failed,
      status: ended.status,
      releases: await releasesOf(client.clientId),
    }).toStrictEqual({
      failed: true,
      status: "complete",
      releases: on(release),
    });
  });

  it("refuses a client on a release whose core reads the shape before, an older config, uploading nothing, and a deploy of a current release cures it", async () => {
    // A release built before the platform's domain moved, whose core
    // refuses the new domain's sign-in origins.
    const older = await placedRelease("feat(core): before this config", {
      coreConfigShape: coreConfigShape - 1,
    });
    const current = await placedRelease("feat(core): runs");
    const client = await live(current);
    // As a client still on it reads: its Workers and its operation on it.
    await db
      .update(clientWorkers)
      .set({ releaseId: older })
      .where(eq(clientWorkers.clientId, client.clientId));
    await db
      .update(clientProvisions)
      .set({ releaseId: older })
      .where(eq(clientProvisions.clientId, client.clientId));
    const uploads = uploadsOf(client);
    // As Setup's Apply asks it: the refusal comes back for Setup to word.
    const answer = await actors.applySettings(env, staff, {
      kind: "applySettings",
      clientId: client.clientId,
    });
    const applied = {
      answer,
      uploaded: uploadsOf(client) - uploads,
      runner: await runnerOf(client.clientId),
    };

    const held = await attemptOf(client.clientId);
    await startClientRelease(db, env.RELEASES, staff, held, {
      releaseId: current,
    });
    await runClientProvision(await deployContext(env), held);

    expect({
      applied,
      after: await releasesOf(client.clientId),
    }).toStrictEqual({
      applied: {
        answer: { changed: null, refused: "release_older_than_config" },
        uploaded: 0,
        runner: null,
      },
      after: on(current),
    });
  });

  it("tries a step a 429 refused again only past Cloudflare's five-minute block, then applies", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await live(release);
    // Its first call is refused: the deployer token is blocked.
    cloudflare.failCall(1, { retryAfter: "300" });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await applySettings(env, staff, client.clientId);
      const waits = await vi.waitFor(
        async () => {
          const { attempts } = await journalOf(
            adminWorkflows.applyClient,
            runId
          );
          const refused = attempts.filter(
            ({ error }) => error?.includes("cloudflare_429") === true
          );
          if (refused.length === 0) {
            throw new Error(`Run ${runId} hasn't met the block yet`);
          }
          return refused.map(({ retry_at: retryAt, ended_at: endedAt }) =>
            retryAt === null || endedAt === null ? null : retryAt - endedAt
          );
        },
        { timeout: 20_000, interval: 50 }
      );
      const ended = await vi.waitFor(
        async () => {
          await hurry(adminWorkflows.applyClient, runId);
          return await runEnded(adminWorkflows.applyClient, runId, 200);
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({ waits, status: ended.status }).toStrictEqual({
        // Past the block, from when the attempt failed: not 1 minute.
        waits: [300_000],
        status: "complete",
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("records on its operation why applying stopped before it could run, a secret missing from Secrets Store by name, and gives the client back", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await live(release);
    await emptyStoreSecret(env.ROUTER_KEY, "ROUTER_KEY");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const runId = await applySettings(env, staff, client.clientId);
    const ended = await runEnded(adminWorkflows.applyClient, runId);
    errors.mockRestore();
    expect({
      status: ended.status,
      operation: await db
        .select({
          status: clientProvisions.status,
          error: clientProvisions.error,
        })
        .from(clientProvisions)
        .where(eq(clientProvisions.clientId, client.clientId))
        .get(),
      runner: await runnerOf(client.clientId),
    }).toStrictEqual({
      status: "errored",
      operation: {
        status: "failed",
        error: "store_secret_missing: ROUTER_KEY",
      },
      runner: null,
    });
  });

  it("applies a client's settings once when its operation's attempt times out and its retry runs, the attempt that timed out acting no more", async () => {
    const release = await placedRelease("feat(core): applied on a retry");
    const client = await live(release);
    // Each attempt is held once a script of the client was uploaded: the
    // first times out there, and its retry starts.
    const { core, connect } = await scriptsOf(client.clientId);
    const uploaded = (call: ApiCall): boolean =>
      call.method === "PUT" &&
      (call.path.endsWith(`/scripts/${core}`) ||
        call.path.endsWith(`/scripts/${connect}`));
    const first = heldAfter(uploaded);
    const retry = heldAfter(uploaded);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let ended: Awaited<ReturnType<typeof runEnded>>;
    try {
      const runId = await applySettings(env, staff, client.clientId);
      await first.read();
      const { retried } = await timeOutAttempt(
        adminWorkflows.applyClient,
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
      ended = await runEnded(adminWorkflows.applyClient, runId);
    } finally {
      // Whatever failed, no run is left held, and console is itself again.
      first.release();
      retry.release();
      errors.mockRestore();
    }

    expect({
      status: ended.status,
      releases: await releasesOf(client.clientId),
      runner: await runnerOf(client.clientId),
    }).toStrictEqual({
      status: "complete",
      releases: on(release),
      runner: null,
    });
  });

  it("reports a client's settings applied when its attempt loses the step's result after the operation completed", async () => {
    const release = await placedRelease("feat(core): applied, result lost");
    const client = await live(release);
    let held: LostWrite | undefined;
    // Held once the apply's operation is done: its last write, which also
    // gave the client's claim back.
    using attempts = startsOf(adminWorkflows.applyClient, async (stub) => {
      held = await holdBatchOf(stub, async (database) => {
        const row = await database
          .prepare(
            "SELECT status, run_id AS runId FROM client_provisions WHERE client_id = ?"
          )
          .bind(client.clientId)
          .first<{ status: string; runId: string }>();
        return row?.status === "done" && row.runId.startsWith("apply-");
      });
    });
    try {
      await applySettings(env, staff, client.clientId);
      const [finished] = attempts.started;
      if (finished === undefined || held === undefined) {
        throw new Error("No attempt was started");
      }
      await held.committed;
      // The activation is lost before the step's result is kept: the step
      // runs again, finds the operation done, and the run succeeds.
      await deliverAlarm(adminWorkflows.applyClient, finished);
      const ended = await runEnded(adminWorkflows.applyClient, finished);

      expect({
        status: ended.status,
        releases: await releasesOf(client.clientId),
        runner: await runnerOf(client.clientId),
      }).toStrictEqual({
        status: "complete",
        releases: on(release),
        runner: null,
      });
    } finally {
      held?.lose();
    }
  });

  it("reads a client's drift live: in sync once its operation is done and while a rotation waits for a deploy, off its pin, and drifted once changed outside the admin", async () => {
    const before = await placedRelease("feat(core): before");
    const client = await live(before);
    // As the admin reads it: through core's health, which names each version.
    const health = {
      dispatcher: env.CLIENT_DISPATCHER,
      secrets: await deploySecrets(env),
    };
    const synced = await readClientDrift(db, client.clientId, health);
    // A rotation reaches core only with its next deploy.
    const rotated = await rotateClientSecrets(
      db,
      staff,
      client.clientId,
      new Date()
    );
    const awaiting = await readClientDrift(db, client.clientId, health);
    const other = await placedRelease("feat(core): pinned to");
    await pinTo(client.clientId, other);
    const pinned = await readClientDrift(db, client.clientId, health);
    await pinTo(client.clientId, null);
    // Someone deploys a version of connect outside the admin, which core
    // then names.
    client.core.connectAnswering = "deployed-outside-the-admin";
    const changed = await readClientDrift(db, client.clientId, health);

    expect({
      synced: synced?.state,
      rotated,
      awaiting: awaiting?.state,
      pinned: pinned?.state,
      changed: changed?.state,
      nobody: await readClientDrift(db, "nobody", health),
    }).toStrictEqual({
      synced: "in_sync",
      rotated: true,
      awaiting: "in_sync",
      pinned: "off_pin",
      changed: "drifted",
      nobody: null,
    });
  });
});

/** Client `clientId`'s core script, as its operation recorded it. */
const coreScriptOf = async (clientId: string): Promise<string> => {
  const row = await db
    .select({ scriptName: clientWorkers.scriptName })
    .from(clientWorkers)
    .where(
      and(
        eq(clientWorkers.clientId, clientId),
        eq(clientWorkers.worker, "core")
      )
    )
    .get();
  return row?.scriptName ?? "";
};

/** The `PLATFORM_CHANGE` core's live version in `account` runs with. */
const platformChangeOf = (account: PlacedClient["account"], script: string) => {
  const state = clientScripts(account).get(script);
  const [only] = state?.deployments[0]?.versions ?? [];
  const version = state?.versions.find(({ id }) => id === only?.version_id);
  const bindings = z
    .array(z.looseObject({ name: z.string(), json: z.unknown().optional() }))
    .parse(version?.metadata.bindings ?? []);
  return bindings.find(({ name }) => name === "PLATFORM_CHANGE")?.json;
};

/** Claims client `clientId` for a new apply run, as an apply holds it. */
const heldForApply = async (clientId: string) => {
  const runId = `apply-${crypto.randomUUID().slice(0, 8)}`;
  await db.delete(clientRuns).where(eq(clientRuns.clientId, clientId));
  await db.insert(clientRuns).values({
    clientId,
    runId,
    kind: "apply",
    claimedAt: new Date(),
  });
  return { clientId, runId };
};

describe("a client's changes, counted", () => {
  useStoreSecrets({ deployer: token });

  it("counts settings live once core runs them, however often their run was resumed, and tells core what changed", async () => {
    const before = await placedRelease("feat(core): before");
    const internal = await live(before);
    const core = await coreScriptOf(internal.clientId);
    const held = await heldForApply(internal.clientId);
    await startClientRelease(db, env.RELEASES, staff, held, {
      releaseId: before,
      again: true,
      what: "settings",
    });
    // Its core upload refused once; a setting changes before it's resumed.
    cloudflare.failNext(
      (call) => call.method === "PUT" && call.path.endsWith(`/scripts/${core}`),
      400
    );
    await runClientProvision(await deployContext(env), held).catch(() => {
      /* stopped, to resume */
    });
    await db
      .update(clients)
      .set({ configChangedAt: new Date() })
      .where(eq(clients.id, internal.clientId));
    await startClientRelease(db, env.RELEASES, staff, held, {
      releaseId: before,
    });
    await runClientProvision(await deployContext(env), held);

    const client = await db
      .select({ configChangedAt: clients.configChangedAt })
      .from(clients)
      .where(eq(clients.id, internal.clientId))
      .get();
    expect({
      pending: await isConfigPending(
        db,
        internal.clientId,
        client?.configChangedAt ?? null
      ),
      what: z
        .looseObject({ what: z.string() })
        .safeParse(platformChangeOf(internal.account, core)).data?.what,
    }).toStrictEqual({ pending: false, what: "settings" });
  });

  it("leaves a sign-in changed while a run goes on waiting, though core went live after the change", async () => {
    const before = await placedRelease("feat(core): before");
    const internal = await live(before);
    const held = await heldForApply(internal.clientId);
    await startClientRelease(db, env.RELEASES, staff, held, {
      releaseId: before,
      again: true,
      what: "settings",
    });
    // Staff change the sign-in once the run read the client for what goes
    // live, as core's upload reaches the client's account; nothing refuses
    // a claimed client.
    cloudflare.beforeAnswering(
      (call) =>
        call.method === "PUT" &&
        call.path.startsWith(`/accounts/${internal.account.id}/`) &&
        call.path.endsWith("-core"),
      async () => {
        await setSignIn(env, staff, {
          clientId: internal.clientId,
          signIn: {
            domains: ["globex.test"],
            admins: ["ada@globex.test"],
            googleHostedDomain: "globex.test",
          },
        });
      }
    );
    await runClientProvision(await deployContext(env), held);

    const client = await db
      .select({ configChangedAt: clients.configChangedAt })
      .from(clients)
      .where(eq(clients.id, internal.clientId))
      .get();
    expect({
      changed: client?.configChangedAt !== null,
      pending: await isConfigPending(
        db,
        internal.clientId,
        client?.configChangedAt ?? null
      ),
    }).toStrictEqual({ changed: true, pending: true });
  });
});
