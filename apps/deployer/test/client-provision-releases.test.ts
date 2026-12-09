import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { moduleKey } from "@grasp-os/shared/release";
import type { WorkerEntry } from "@grasp-os/shared/release";
import { routerHostKey } from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  auditEvents,
  clientProvisions,
  clientResources,
  clients,
} from "../src/db/schema.ts";
import { failureKind } from "../src/failure-kind.ts";
import { clientInventory } from "../src/hosting/inventory.ts";
import {
  deletePlacedClient,
  offboardPlacedClient,
} from "../src/hosting/offboarding.ts";
import {
  runClientProvision,
  startClientRelease,
} from "../src/hosting/operation.ts";
import { getClientHosting } from "../src/hosting/placement.ts";
import {
  token,
  cloudflare,
  domain,
  context,
  importRelease,
  setUp,
  operationOf,
  failing,
  codeFrom,
  appliedMigrations,
  resourceOf,
  scriptsOf,
  holdings,
  holdingsOf,
  isUpload,
  liveClient,
  attempt,
  runs,
  codeOf,
  offboardedDaysAgo,
  mappedRoute,
} from "./client-provision-harness.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { clientScripts } from "./grasp-account.ts";
import { db, staff } from "./hosting.ts";
import { onPi } from "./releases.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Here: releasing a live client, rolling it back, and offboarding it; the
// rest in the other client-provision-*.test.ts files.

mockCloudflareApi(token, cloudflare);

/** Core with no Knowledge database: a release that no longer names it. */
const withoutKnowledge = (core: WorkerEntry): WorkerEntry => ({
  ...core,
  bindings: core.bindings.filter(({ name }) => name !== "KNOWLEDGE"),
  d1Databases: core.d1Databases.filter(
    ({ binding }) => binding !== "KNOWLEDGE"
  ),
});

/** Core binding its Knowledge database, `grasp-os-knowledge`. */
const withKnowledge = (core: WorkerEntry): WorkerEntry => {
  const without = withoutKnowledge(core);
  return {
    ...without,
    bindings: [
      ...without.bindings,
      { type: "d1", name: "KNOWLEDGE", id: "$D1_KNOWLEDGE_ID" },
    ],
    d1Databases: [
      ...without.d1Databases,
      {
        binding: "KNOWLEDGE",
        databaseName: "grasp-os-knowledge",
        migrations: without.d1Databases[0]?.migrations ?? [],
      },
    ],
  };
};

/** Deletes client `clientId`'s Knowledge database from its account, as a person would by hand. */
const deleteKnowledge = async (
  account: { d1: { uuid: string }[] },
  clientId: string
) => {
  const row = await resourceOf(clientId, "d1:grasp-os-knowledge");
  const at = account.d1.findIndex(({ uuid }) => uuid === row.providerId);
  if (at === -1) {
    throw new Error(`${clientId} has no Knowledge database to delete`);
  }
  account.d1.splice(at, 1);
  return row;
};

/**
 * Runs client `clientId`'s operation as a new attempt, which a database
 * stops: the last step it finished, its code, what its message says of
 * the database named `physicalName`, and the code its hosting gives the
 * admin's Setup, which shows it with its words (the admin's
 * setup.test.tsx).
 */
const stoppedRun = async (clientId: string, physicalName: string) => {
  const error = await failing(await attempt(clientId));
  if (!(error instanceof Error && "code" in error)) {
    throw new Error(`${clientId}'s run didn't stop`);
  }
  const operation = await operationOf(clientId);
  const hosting = await getClientHosting(env, clientId);
  return {
    finished: operation?.step,
    code: error.code,
    names: error.message.includes(physicalName),
    missing: error.message.includes("is missing from its account"),
    another: error.message.includes("is another database"),
    hosting: hosting?.operation?.error,
  };
};

describe("provisioning a placed client", () => {
  useStoreSecrets({ deployer: token });

  it("releases a live client to a later release on its stable scripts, migrating its databases and probing it before it's done", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const scripts = await scriptsOf(clientId);
    const uploadsBefore = account.scriptUploads.length;
    const later = await importRelease({
      notes: "feat(core): later",
      migrations: {
        "0000_init.sql": "CREATE TABLE a (id TEXT);",
        "0001_more.sql": "CREATE TABLE b (id TEXT);",
      },
    });

    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: later.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));

    expect({
      operation: await operationOf(clientId),
      runs: await runs(clientId),
      // Core uploaded once more, on its stable script; connect, whose
      // upload is the same as the release before's, left be.
      uploads: account.scriptUploads
        .slice(uploadsBefore)
        .map(({ script }) => script),
      scripts: holdings(account).scripts,
      applied: Object.values(await appliedMigrations(account)).some(
        (names) => names.join(",") === "0000_init.sql,0001_more.sql"
      ),
      route: await mappedRoute(env.ROUTER_HOSTS, `${clientId}.${domain}`),
    }).toMatchObject({
      operation: {
        releaseId: later.releaseId,
        previousReleaseId: first.releaseId,
        status: "done",
        error: null,
      },
      runs: { core: later.releaseId, connect: later.releaseId },
      uploads: [scripts.core],
      scripts: [scripts.connect, scripts.core].toSorted(),
      applied: true,
      route: { clientId, generation: 1 },
    });
  });

  it("rolls a live client back to the release it ran before, and refuses past a Durable Object migration or with nothing before", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const nothing = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    const second = await importRelease({
      notes: "feat(core): second",
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));

    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      rollback: true,
    });
    await runClientProvision(context, await attempt(clientId));
    const back = {
      operation: await operationOf(clientId),
      runs: await runs(clientId),
    };

    // A release that adds a Durable Object migration can't be rolled back.
    const third = await importRelease(
      { notes: "feat(core): new class" },
      (core) => ({
        ...core,
        durableObjectMigrations: [
          ...core.durableObjectMigrations,
          { tag: "v2", new_sqlite_classes: ["Extra"] },
        ],
      })
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: third.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    const past = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    // Nor released to an older one without it, before anything uploads.
    const uploads = account.scriptUploads.length;
    const behind = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: second.releaseId,
      })
    );

    expect({
      nothing,
      back,
      past,
      behind,
      uploaded: account.scriptUploads.length - uploads,
    }).toMatchObject({
      nothing: "nothing_to_roll_back",
      back: {
        operation: {
          releaseId: first.releaseId,
          previousReleaseId: second.releaseId,
          status: "done",
        },
        runs: { core: first.releaseId, connect: first.releaseId },
      },
      past: "rollback_past_migration",
      behind: "release_behind_migration",
      uploaded: 0,
    });
  });

  it.each([1, 2])(
    "waits out an isolate of the release that failed answering %i times while it puts the release before back, and records that release done",
    async (stale) => {
      const first = await importRelease();
      const { clientId } = await liveClient(first);
      const { core } = await scriptsOf(clientId);
      const second = await importRelease({ notes: "feat(core): second" });
      // The second release's database never answers its probe: never
      // recorded as live, its version is nothing the rollback refuses.
      cloudflare.coreOf(clientId).coreProbe = { down: ["DB"] };
      await startClientRelease(
        db,
        env.RELEASES,
        staff,
        await attempt(clientId),
        {
          releaseId: second.releaseId,
        }
      );
      const failed = codeFrom(await failing(await attempt(clientId)));
      // The failure's own words, naming the binding as its alert says them.
      const { errorDetail } = (await operationOf(clientId)) ?? {};
      delete cloudflare.coreOf(clientId).coreProbe;
      // Once the rollback's core upload landed, an isolate of the second
      // release still answers its health check and its probe, as itself.
      // oxlint-disable-next-line require-await -- the fake waits on it; nothing to wait for
      cloudflare.afterAnswering(isUpload(core), async () => {
        cloudflare.coreOf(clientId).earlierAnswers = stale;
      });
      await startClientRelease(
        db,
        env.RELEASES,
        staff,
        await attempt(clientId),
        {
          rollback: true,
        }
      );
      await runClientProvision(context, await attempt(clientId));

      expect({
        failed,
        errorDetail,
        operation: await operationOf(clientId),
        runs: await runs(clientId),
        isolate: cloudflare.coreOf(clientId).earlierAnswers,
      }).toMatchObject({
        failed: "probe_binding_unanswered",
        errorDetail:
          "The database DB didn't answer the health check after the deploy.",
        operation: {
          releaseId: first.releaseId,
          status: "done",
          error: null,
        },
        runs: { core: first.releaseId, connect: first.releaseId },
        // Each of its looks the isolate answered, waited out.
        isolate: 0,
      });
    }
  );

  it("stops with what the last look found, not the first: an isolate of another release answering once, then nothing at all", async () => {
    const first = await importRelease();
    const { clientId } = await liveClient(first);
    const { core } = await scriptsOf(clientId);
    const second = await importRelease({ notes: "feat(core): second" });
    cloudflare.coreOf(clientId).coreProbe = { down: ["DB"] };
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await failing(await attempt(clientId));
    delete cloudflare.coreOf(clientId).coreProbe;
    // Once the rollback's core upload landed, an isolate of the second
    // release answers the first look; from the next on nothing answers.
    const state = cloudflare.coreOf(clientId);
    let isolate = 0;
    Object.defineProperty(state, "earlierAnswers", {
      configurable: true,
      get: () => isolate,
      set: (left: number) => {
        isolate = left;
        if (left === 0) {
          state.unhealthy = 1000;
        }
      },
    });
    // oxlint-disable-next-line require-await -- the fake waits on it; nothing to wait for
    cloudflare.afterAnswering(isUpload(core), async () => {
      state.earlierAnswers = 2;
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      rollback: true,
    });

    expect(codeFrom(await failing(await attempt(clientId)))).toBe(
      "probe_unanswered"
    );
  });

  it("never takes a live client back across a change in how chats are stored, by a rollback or a release to an older one, and goes back within one", async () => {
    const first = await importRelease({
      notes: "feat(core): pi 1.4",
      ...onPi("1.4.2"),
    });
    const { account, clientId } = await liveClient(first);
    const second = await importRelease({
      notes: "chore(deps): pi 1.6",
      ...onPi("1.6.0"),
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    const uploads = account.scriptUploads.length;

    const past = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    const behind = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: first.releaseId,
      })
    );
    const refused = {
      uploaded: account.scriptUploads.length - uploads,
      operation: await operationOf(clientId),
    };
    // A patch of the same minor stores chats as it does: back is fine.
    const third = await importRelease({
      notes: "chore(deps): pi 1.6 patch",
      ...onPi("1.6.1"),
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: third.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    const back = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    await runClientProvision(context, await attempt(clientId));

    expect({
      past,
      behind,
      refused,
      back,
      runs: await runs(clientId),
    }).toMatchObject({
      past: "rollback_past_chat_storage",
      behind: "release_behind_chat_storage",
      refused: {
        uploaded: 0,
        operation: { releaseId: second.releaseId, status: "done" },
      },
      back: "started",
      runs: { core: second.releaseId, connect: second.releaseId },
    });
  });

  it("provisions nothing of a client on a release whose core reads an older config than the admin sends, stopping at its first phase", async () => {
    const older = await importRelease({
      notes: "feat(core): before shapes",
      coreConfigShape: "unnamed",
    });
    const { account, clientId, held } = await setUp(older);

    const code = await codeOf(runClientProvision(context, held));

    expect({
      code,
      uploaded: account.scriptUploads.length,
      operation: await operationOf(clientId),
    }).toMatchObject({
      code: "release_older_than_config",
      uploaded: 0,
      operation: { releaseId: older.releaseId, status: "failed" },
    });
  });

  it("takes a client whose release went out of the admin's shape mid-change on with a release at its shape, never leaving it without a way on", async () => {
    const first = await importRelease({ notes: "feat(core): first" });
    const { clientId } = await liveClient(first);
    const second = await importRelease({ notes: "feat(core): second" });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    // The admin moved to another shape between this change's phases: its
    // release no longer reads what it writes (as one from before shapes).
    const older = await importRelease({
      notes: "feat(core): before shapes",
      coreConfigShape: "unnamed",
    });
    await db
      .update(clientProvisions)
      .set({ releaseId: older.releaseId })
      .where(eq(clientProvisions.clientId, clientId));
    const stopped = await codeOf(
      runClientProvision(context, await attempt(clientId))
    );
    // The way on: a release at the admin's shape.
    const current = await importRelease({ notes: "feat(core): current" });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: current.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));

    expect({
      stopped,
      runs: await runs(clientId),
      operation: await operationOf(clientId),
    }).toMatchObject({
      stopped: "release_older_than_config",
      runs: { core: current.releaseId, connect: current.releaseId },
      operation: { releaseId: current.releaseId, status: "done" },
    });
  });

  it("holds a release whose core reads a newer config than the admin writes until the admin is updated, uploading nothing", async () => {
    const current = await importRelease({ notes: "feat(core): current" });
    const { account, clientId } = await liveClient(current);
    const newer = await importRelease({
      notes: "feat(core): a newer shape",
      coreConfigShape: coreConfigShape + 1,
    });
    const uploads = account.scriptUploads.length;

    const code = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: newer.releaseId,
      })
    );

    expect({
      code,
      kind: failureKind(code),
      uploaded: account.scriptUploads.length - uploads,
      runs: await runs(clientId),
    }).toMatchObject({
      code: "admin_older_than_release",
      // The platform's own, waiting outside the run: no retry within it,
      // and it goes out once the admin is updated.
      kind: "elsewhere",
      uploaded: 0,
      runs: { core: current.releaseId, connect: current.releaseId },
    });
  });

  it("never rolls a live client back, nor moves it, to a release whose core reads an older config than the admin sends", async () => {
    // A release from before shapes were named: older than the deployer's.
    const older = await importRelease({
      notes: "feat(core): before shapes",
      coreConfigShape: "unnamed",
    });
    const current = await importRelease({ notes: "feat(core): shapes" });
    const { account, clientId } = await liveClient(current);
    // As a client that ran the older one before: it is what a rollback
    // goes back to.
    await db
      .update(clientProvisions)
      .set({ previousReleaseId: older.releaseId })
      .where(eq(clientProvisions.clientId, clientId));
    const uploads = account.scriptUploads.length;

    const rollback = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );
    const pinned = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: older.releaseId,
      })
    );

    expect({
      rollback,
      pinned,
      uploaded: account.scriptUploads.length - uploads,
      runs: await runs(clientId),
    }).toMatchObject({
      rollback: "release_older_than_config",
      pinned: "release_older_than_config",
      uploaded: 0,
      runs: { core: current.releaseId, connect: current.releaseId },
    });
  });

  it("rolls back a release that stopped before any script ran its new Durable Object migration", async () => {
    const first = await importRelease();
    const { clientId } = await liveClient(first);
    const { connect } = await scriptsOf(clientId);
    // Declares a new class, and changes connect; stops at connect's
    // upload, before any script ran the class's migration.
    const later = await importRelease(
      {
        notes: "feat(core): new class, new table",
        connect: "export default { later: true };",
        migrations: {
          "0000_init.sql": "CREATE TABLE a (id TEXT);",
          "0001_more.sql": "CREATE TABLE b (id TEXT);",
        },
      },
      (core) => ({
        ...core,
        durableObjectMigrations: [
          ...core.durableObjectMigrations,
          { tag: "v2", new_sqlite_classes: ["Extra"] },
        ],
      })
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: later.releaseId,
    });
    cloudflare.failNext(isUpload(connect), 400);
    await failing(await attempt(clientId));

    const back = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );

    expect(back).toBe("started");
  });

  it("never lowers what a script ran on a stale read: an upload whose answer was lost still keeps a rollback from going back past its migration", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const { core } = await scriptsOf(clientId);
    const later = await importRelease(
      { notes: "feat(core): new class", core: "export default { core: 9 };" },
      (entry) => ({
        ...entry,
        durableObjectMigrations: [
          ...entry.durableObjectMigrations,
          { tag: "v2", new_sqlite_classes: ["Extra"] },
        ],
      })
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: later.releaseId,
    });
    // Core's upload runs its migration, and the answer never arrives.
    cloudflare.failNext(isUpload(core), "lost");
    await failing(await attempt(clientId));
    // An upload with no answer may still land: its mark keeps the next
    // attempt from sending until it ages out, as it has by now.
    await db
      .update(clientProvisions)
      .set({
        sending: sql`(SELECT json_group_object(key, json_set(value, '$.at', 0)) FROM json_each(${clientProvisions.sending}))`,
      })
      .where(eq(clientProvisions.clientId, clientId));
    // Resumed: core reads at the migration before, as a stale read would,
    // and the upload stops before it's sent (its module gone from the store).
    const script = clientScripts(account).get(core);
    if (script === undefined) {
      throw new Error("core isn't in the fake");
    }
    script.migrationTag = "v1";
    const [module] = later.workers.core?.modules ?? [];
    await env.RELEASES.delete(moduleKey(module?.sha256 ?? ""));
    await failing(await attempt(clientId));
    script.migrationTag = "v2";

    const back = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        rollback: true,
      })
    );

    expect(back).toBe("rollback_past_migration");
  });

  it("refuses a release of a client not live yet, and a start by a runner that lost the client, changing nothing; the holder takes an operation left running", async () => {
    const first = await importRelease();
    const pending = await setUp(first);
    const later = await importRelease({
      notes: "feat(core): later",
    });

    const notLive = await codeOf(
      startClientRelease(
        db,
        env.RELEASES,
        staff,
        await attempt(pending.clientId),
        {
          releaseId: later.releaseId,
        }
      )
    );
    const { clientId } = await liveClient(first);
    // Two starts: the first claims, the second claims in its place; the
    // first, no longer holding the client, writes nothing.
    const lost = await attempt(clientId);
    const holder = await attempt(clientId);
    const lostStart = await codeOf(
      startClientRelease(db, env.RELEASES, staff, lost, {
        releaseId: later.releaseId,
      })
    );
    const untouched = await operationOf(clientId);
    const started = await codeOf(
      startClientRelease(db, env.RELEASES, staff, holder, {
        releaseId: later.releaseId,
      })
    );
    // Its runner ended, the release still running: the next holder takes
    // the client back to the release it ran, or resumes it.
    const takenBack = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: first.releaseId,
      })
    );
    const resumed = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: first.releaseId,
      })
    );

    expect({
      notLive,
      lostStart,
      untouched,
      started,
      takenBack,
      resumed,
      operation: await operationOf(clientId),
    }).toMatchObject({
      notLive: "client_not_active",
      lostStart: "runner_replaced",
      untouched: { releaseId: first.releaseId, status: "done" },
      started: "started",
      takenBack: "started",
      resumed: "started",
      operation: { releaseId: first.releaseId, status: "running" },
    });
  });

  it("resumes a release that stopped part way, leaving its hostname where it was until it passes its probe", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const later = await importRelease({
      notes: "feat(core): later",
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: later.releaseId,
    });
    // Core's upload is refused: connect runs the later release already.
    cloudflare.failNext(
      (call) => call.method === "PUT" && call.path.endsWith("-core"),
      400
    );
    await expect(failing(await attempt(clientId))).resolves.toMatchObject({
      status: 400,
    });
    const stopped = {
      operation: await operationOf(clientId),
      route: await mappedRoute(env.ROUTER_HOSTS, `${clientId}.${domain}`),
    };

    // Started again, it resumes: connect isn't uploaded twice.
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: later.releaseId,
    });
    const uploadsBefore = account.scriptUploads.length;
    await runClientProvision(context, await attempt(clientId));
    const { core } = await scriptsOf(clientId);

    expect({
      stopped,
      resumed: account.scriptUploads
        .slice(uploadsBefore)
        .map(({ script }) => script),
      operation: await operationOf(clientId),
    }).toMatchObject({
      stopped: {
        operation: {
          releaseId: later.releaseId,
          status: "failed",
          error: "cloudflare_400_10000",
        },
        route: { clientId, generation: 1 },
      },
      resumed: [core],
      operation: { releaseId: later.releaseId, status: "done" },
    });
  });

  // Offboarding, then deleting its resources (apps/deployer/src/hosting/offboarding.ts):
  // the threat model is in its header.

  it("offboards a live client at once, unrouting it and deleting nothing, and no later release routes it again", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const before = holdings(account);
    const later = await importRelease({
      notes: "feat(core): later",
    });

    await offboardPlacedClient(env, staff, clientId);
    // Again: it's offboarded already, and its hostname stays out.
    await offboardPlacedClient(env, staff, clientId);
    const refused = await codeOf(
      startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
        releaseId: later.releaseId,
      })
    );
    const client = await db
      .select({ status: clients.status, offboardedAt: clients.offboardedAt })
      .from(clients)
      .where(eq(clients.id, clientId))
      .get();

    expect({
      status: client?.status,
      offboarded: client?.offboardedAt instanceof Date,
      route: await mappedRoute(env.ROUTER_HOSTS, `${clientId}.${domain}`),
      holdings: holdings(account),
      refused,
    }).toStrictEqual({
      status: "offboarded",
      offboarded: true,
      route: null,
      holdings: before,
      refused: "client_not_active",
    });
  });

  it("deletes an offboarded client's resources only after its retention, with staff confirming no export, and only its own", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    const other = await liveClient(first);
    const others = await holdingsOf(other.account, other.clientId);
    await offboardPlacedClient(env, staff, clientId);

    const early = await codeOf(
      deletePlacedClient(env, staff, clientId, { exportConfirmed: true })
    );
    await offboardedDaysAgo(clientId, retentionDays + 1);
    const unconfirmed = await codeOf(
      deletePlacedClient(env, staff, clientId, { exportConfirmed: false })
    );
    const live = await codeOf(
      deletePlacedClient(env, staff, other.clientId, { exportConfirmed: true })
    );
    const kept = await holdingsOf(account, clientId);
    const deletion = await deletePlacedClient(env, staff, clientId, {
      exportConfirmed: true,
    });
    const inventory = await clientInventory(db, clientId);
    const events = await db
      .select({ action: auditEvents.action, detail: auditEvents.detail })
      .from(auditEvents)
      .where(eq(auditEvents.clientId, clientId));
    const deletedEvents = events.filter(
      ({ action }) => action === "client.delete_resource"
    );
    const summary = events.find(
      ({ action }) => action === "client.delete_resources"
    );

    expect({
      early,
      unconfirmed,
      live,
      kept: kept.d1.length > 0 && kept.scripts.length > 0,
      deletion: deletion.emptying,
      gone: await holdingsOf(account, clientId),
      recorded: inventory.every((row) => row.deletedAt !== null),
      // Each resource audited as it went, then the whole, with what staff
      // confirmed.
      audited: deletedEvents.length,
      summary: z.unknown().parse(JSON.parse(summary?.detail ?? "null")),
      others: await holdingsOf(other.account, other.clientId),
    }).toMatchObject({
      early: "retention_running",
      unconfirmed: "export_unconfirmed",
      live: "not_offboarded",
      kept: true,
      deletion: [],
      gone: { d1: [], buckets: [], scripts: [] },
      recorded: true,
      audited: inventory.length,
      summary: { deleted: inventory.length, exportConfirmed: true },
      others,
    });
  });

  it("empties a bucket that still holds objects and deletes it on a later run, and keeps a database whose name another id has", async () => {
    const first = await importRelease();
    const { account, clientId } = await liveClient(first);
    await offboardPlacedClient(env, staff, clientId);
    await offboardedDaysAgo(clientId, retentionDays + 1);
    const files = await resourceOf(clientId, "r2:grasp-os-files");
    account.fullBuckets.add(files.physicalName);

    const firstRun = await deletePlacedClient(env, staff, clientId, {
      exportConfirmed: true,
    });
    const [emptied] = await db
      .select({ detail: auditEvents.detail })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, clientId),
          eq(auditEvents.action, "client.empty_bucket")
        )
      );
    const emptying = {
      emptying: firstRun.emptying,
      rule: account.lifecycles.has(files.physicalName),
      kept: account.buckets.some(({ name }) => name === files.physicalName),
      audited: z.unknown().parse(JSON.parse(emptied?.detail ?? "null")),
    };
    // Its objects expired since: the next run deletes it.
    account.fullBuckets.delete(files.physicalName);
    const secondRun = await deletePlacedClient(env, staff, clientId, {
      exportConfirmed: true,
    });

    // Another client's database under the recorded name: kept.
    const next = await liveClient(first);
    await offboardPlacedClient(env, staff, next.clientId);
    await offboardedDaysAgo(next.clientId, retentionDays + 1);
    const database = await resourceOf(next.clientId, "d1:grasp-os-core");
    const swapped = next.account.d1.find(
      ({ uuid }) => uuid === database.providerId
    );
    if (swapped !== undefined) {
      swapped.uuid = crypto.randomUUID();
    }
    const before = await holdingsOf(next.account, next.clientId);
    const notOwned = await codeOf(
      deletePlacedClient(env, staff, next.clientId, { exportConfirmed: true })
    );
    const left = await holdingsOf(account, clientId);

    expect({
      emptying,
      second: secondRun.emptying,
      bucketGone: left.buckets.length,
      notOwned,
      // Refused before anything went: its scripts and their objects too.
      untouched: await holdingsOf(next.account, next.clientId),
    }).toStrictEqual({
      emptying: {
        emptying: [files.physicalName],
        rule: true,
        kept: true,
        audited: { role: files.role, physicalName: files.physicalName },
      },
      second: [],
      bucketGone: 0,
      notOwned: "resource_not_owned",
      untouched: before,
    });
  });

  it("refuses deleting a row not named for its deployment, or a database whose id was never recorded, before anything goes", async () => {
    const first = await importRelease();
    const misnamed = await liveClient(first);
    const unrecorded = await liveClient(first);
    for (const { clientId } of [misnamed, unrecorded]) {
      // oxlint-disable-next-line no-await-in-loop -- two, in order
      await offboardPlacedClient(env, staff, clientId);
      // oxlint-disable-next-line no-await-in-loop -- two, in order
      await offboardedDaysAgo(clientId, retentionDays + 1);
    }
    const files = await resourceOf(misnamed.clientId, "r2:grasp-os-files");
    await db
      .update(clientResources)
      .set({ physicalName: "gsomeone-else-files" })
      .where(
        and(
          eq(clientResources.clientId, misnamed.clientId),
          eq(clientResources.role, files.role)
        )
      );
    await db
      .update(clientResources)
      .set({ providerId: null })
      .where(
        and(
          eq(clientResources.clientId, unrecorded.clientId),
          eq(clientResources.role, "d1:grasp-os-core")
        )
      );
    const before = {
      misnamed: await holdingsOf(misnamed.account, misnamed.clientId),
      unrecorded: await holdingsOf(unrecorded.account, unrecorded.clientId),
    };

    const refused = {
      misnamed: await codeOf(
        deletePlacedClient(env, staff, misnamed.clientId, {
          exportConfirmed: true,
        })
      ),
      unrecorded: await codeOf(
        deletePlacedClient(env, staff, unrecorded.clientId, {
          exportConfirmed: true,
        })
      ),
    };

    expect({
      refused,
      untouched: {
        misnamed: await holdingsOf(misnamed.account, misnamed.clientId),
        unrecorded: await holdingsOf(unrecorded.account, unrecorded.clientId),
      },
    }).toStrictEqual({
      refused: {
        misnamed: "resource_not_owned",
        unrecorded: "resource_not_owned",
      },
      untouched: before,
    });
  });

  it("refuses offboarding with no client domain set, or a hostname the router gives another client, and leaves the route", async () => {
    const first = await importRelease();
    const { clientId } = await liveClient(first);
    const other = await liveClient(first);
    const hostname = `${clientId}.${domain}`;

    const unconfigured = await codeOf(
      offboardPlacedClient({ ...env, CLIENT_DOMAIN: "" }, staff, clientId)
    );
    const status = await db
      .select({ status: clients.status })
      .from(clients)
      .where(eq(clients.id, clientId))
      .get();
    // The map gives its hostname the other client's entry.
    const otherEntry = await env.ROUTER_HOSTS.get(
      routerHostKey(`${other.clientId}.${domain}`)
    );
    await env.ROUTER_HOSTS.put(routerHostKey(hostname), otherEntry ?? "");
    const notOurs = await codeOf(offboardPlacedClient(env, staff, clientId));

    expect({
      unconfigured,
      status: status?.status,
      notOurs,
      route: await mappedRoute(env.ROUTER_HOSTS, hostname),
    }).toMatchObject({
      unconfigured: "routing_unconfigured",
      status: "active",
      notOurs: "hostname_not_ours",
      route: { clientId: other.clientId },
    });
  });

  it("releases on after a database the releases no longer name is deleted from the account, keeping its inventory row", async () => {
    const first = await importRelease(
      { notes: "feat(core): with knowledge" },
      withKnowledge
    );
    const { account, clientId } = await liveClient(first);
    const second = await importRelease(
      { notes: "feat(core): without knowledge" },
      withoutKnowledge
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    const knowledge = await deleteKnowledge(account, clientId);
    const third = await importRelease(
      { notes: "feat(core): later still" },
      withoutKnowledge
    );

    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: third.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));

    expect({
      operation: await operationOf(clientId),
      runs: await runs(clientId),
      row: await resourceOf(clientId, "d1:grasp-os-knowledge"),
    }).toMatchObject({
      operation: { releaseId: third.releaseId, status: "done", error: null },
      runs: { core: third.releaseId, connect: third.releaseId },
      // Kept as it was: the admin drops no role a release stops naming.
      row: { lifecycle: "allocated", providerId: knowledge.providerId },
    });
  });

  it("refuses a release that names a database missing from the account, or recreated there under its name, before anything uploads", async () => {
    const first = await importRelease(
      { notes: "feat(core): with knowledge" },
      withKnowledge
    );
    const { account, clientId } = await liveClient(first);
    const knowledge = await deleteKnowledge(account, clientId);
    const second = await importRelease(
      { notes: "feat(core): still with knowledge" },
      withKnowledge
    );
    const uploads = account.scriptUploads.length;

    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    const missing = await stoppedRun(clientId, knowledge.physicalName);
    // Someone makes another database under its name.
    account.d1.push({
      uuid: crypto.randomUUID(),
      name: knowledge.physicalName,
      jurisdiction: knowledge.jurisdiction,
    });
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    const recreated = await stoppedRun(clientId, knowledge.physicalName);

    expect({
      missing,
      recreated,
      uploaded: account.scriptUploads.length - uploads,
      runs: await runs(clientId),
    }).toMatchObject({
      // Each stopped at its migrations, the step after resources.
      missing: {
        finished: "resources",
        code: "foreign_resource",
        names: true,
        missing: true,
        another: false,
        hosting: "foreign_resource",
      },
      recreated: {
        finished: "resources",
        code: "foreign_resource",
        names: true,
        missing: false,
        another: true,
        hosting: "foreign_resource",
      },
      uploaded: 0,
      runs: { core: first.releaseId, connect: first.releaseId },
    });
  });

  it("refuses a rollback to a release that names a deleted database at its migrations, saying which, and never makes a new one for a later release naming it again", async () => {
    const first = await importRelease(
      { notes: "feat(core): with knowledge" },
      withKnowledge
    );
    const { account, clientId } = await liveClient(first);
    const second = await importRelease(
      { notes: "feat(core): without knowledge" },
      withoutKnowledge
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(clientId));
    const knowledge = await deleteKnowledge(account, clientId);
    const uploads = account.scriptUploads.length;

    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      rollback: true,
    });
    const back = await stoppedRun(clientId, knowledge.physicalName);
    const backRuns = await runs(clientId);
    // A later release names it again: refused the same way, not recreated.
    const again = await importRelease(
      { notes: "feat(core): knowledge again" },
      withKnowledge
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(clientId), {
      releaseId: again.releaseId,
    });
    const named = await stoppedRun(clientId, knowledge.physicalName);

    // Stopped at its migrations, the step after resources.
    const refused = {
      finished: "resources",
      code: "foreign_resource",
      names: true,
      missing: true,
      another: false,
      hosting: "foreign_resource",
    };
    expect({
      back,
      backRuns,
      named,
      uploaded: account.scriptUploads.length - uploads,
      databases: account.d1.filter(
        ({ name }) => name === knowledge.physicalName
      ),
      runs: await runs(clientId),
      route: await mappedRoute(env.ROUTER_HOSTS, `${clientId}.${domain}`),
    }).toMatchObject({
      back: refused,
      // Core runs the newer release still.
      backRuns: { core: second.releaseId, connect: second.releaseId },
      named: refused,
      uploaded: 0,
      databases: [],
      runs: { core: second.releaseId, connect: second.releaseId },
      route: { clientId, generation: 1 },
    });
  });

  it("makes a new deployment its own database on a release that names one another deployment deleted", async () => {
    const first = await importRelease(
      { notes: "feat(core): with knowledge" },
      withKnowledge
    );
    const { account, clientId: earlier } = await liveClient(first);
    const second = await importRelease(
      { notes: "feat(core): without knowledge" },
      withoutKnowledge
    );
    await startClientRelease(db, env.RELEASES, staff, await attempt(earlier), {
      releaseId: second.releaseId,
    });
    await runClientProvision(context, await attempt(earlier));
    await deleteKnowledge(account, earlier);

    // Placed on the release its channel still holds, which names it.
    const { clientId } = await liveClient(first);
    const knowledge = await resourceOf(clientId, "d1:grasp-os-knowledge");

    expect({
      operation: await operationOf(clientId),
      runs: await runs(clientId),
      databases: account.d1
        .filter(({ name }) => name === knowledge.physicalName)
        .map(({ uuid }) => uuid),
    }).toMatchObject({
      operation: { releaseId: first.releaseId, status: "done", error: null },
      runs: { core: first.releaseId, connect: first.releaseId },
      databases: [knowledge.providerId],
    });
  });
});
