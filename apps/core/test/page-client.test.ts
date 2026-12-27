import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import { GraspError } from "@grasp-os/runtime/page";
import { appIdSchema } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { versionFiles } from "../src/apps/apps.ts";
import {
  actionInvocation,
  invocationName,
} from "../src/apps/functions/action-invocation.ts";
import { readFunctionRequest } from "../src/apps/functions/functions.ts";
import { buildPages } from "../src/apps/versions/builds.ts";
import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import { versionManifest } from "../src/apps/versions/releases.ts";
import { StoreHost } from "../src/data-stores/host.ts";
import { actionInvocations } from "../src/db/core/schema.ts";
import { publishApp, testApp, withFiles, writeApp } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { countingRequests } from "./database-requests.ts";
import { gateVerdict } from "./draft-verdicts.ts";
import { makeLive } from "./live-version.ts";
import { apiOf, notesFiles as files } from "./notes-client-app.ts";
import {
  personApi,
  openedApp,
  clientFor,
  memberOf,
  pageTransport,
  titles,
  mockSessionIdp,
} from "./page-client.ts";
import { frameSocket } from "./page-frames.ts";
import { withReferencesFrom } from "./page-references.ts";
import { withSandbox } from "./sandbox-holds.ts";
import { person as sealedPerson } from "./sealed-apps.ts";
import { outcome } from "./sign-in.ts";

// The session client a page's queries, mutations and actions go through
// (spec 10.1, 10.7.1), over the frame's real connection to its App's own
// address on core: a Notes App created, loaded, edited and
// deleted; a lost response recovered from its receipt, never saved twice,
// on the connection made again when the last dropped after its commit; a
// write whose person lost the App before its commit committing nothing;
// a cancelled save that still commits and can't be duplicated; caller
// keys reused for other input or past their receipt refused; an action's
// lost response recovered from its receipt and a resend joining it while
// it runs, never run twice, its receipt kept from another person and from
// its own person once their role narrowed; each invocation's object
// listed for as long as it holds anything; and arguments the function
// can't take refused before anything is sent.

mockSessionIdp();

/** Why `promise` rejected: the structured error's code, category and details. */
const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof GraspError)) {
      throw error;
    }
    const { code, category, details } = error;
    return { code, category, details };
  }
  throw new Error("It resolved");
};

describe("the session client", { timeout: 120_000 }, () => {
  it("creates, loads, edits and deletes notes, with direct values", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);

    const id = await client.mutation(api.create, { title: "  Launch  " });
    const created = await client.query(api.get, { id });
    expect(created).toMatchObject({
      _id: id,
      title: "Launch",
      body: "",
    });
    const edited = await client.mutation(api.update, {
      id,
      title: "Launch plan",
      body: "Ship it",
    });
    expect(edited).toMatchObject({
      title: "Launch plan",
      body: "Ship it",
    });
    await expect(titles(client, api)).resolves.toStrictEqual(["Launch plan"]);
    await expect(client.mutation(api.remove, { id })).resolves.toBeNull();
    // Null is the query's own answer for a note that isn't there.
    await expect(client.query(api.get, { id })).resolves.toBeNull();
  });

  it("rejects a change of a record that is gone with data.conflict", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const id = await client.mutation(api.create, { title: "Draft" });
    await client.mutation(api.remove, { id });
    await expect(
      failureOf(client.mutation(api.remove, { id }))
    ).resolves.toMatchObject({ code: "data.conflict", category: "domain" });
    await expect(
      failureOf(client.mutation(api.update, { id, title: "Mine", body: "" }))
    ).resolves.toMatchObject({ code: "data.conflict", category: "domain" });
  });

  it("recovers a mutation whose answer was lost from its receipt, saving it once", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client, net } = clientFor(opened.frame);
    net.drop(1);
    const id = await client.mutation(api.create, { title: "Once" });
    // The retry reached core and got the first commit's answer.
    expect(net.sent()).toBe(2);
    await expect(client.query(api.get, { id })).resolves.toMatchObject({
      title: "Once",
    });
    await expect(titles(client, api)).resolves.toStrictEqual(["Once"]);
  });

  it("sends a write again under its key on the connection made again when its connection drops after the commit, saving it once", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    // The frame's socket, whose database tells the test as the call
    // reads the build's delivery again: after its commit, before its
    // answer goes back. The socket drops there.
    const drop: { armed: boolean; socket?: WebSocket } = { armed: false };
    const { db } = countingRequests(undefined, async (statement) => {
      if (drop.armed && statement.includes('"sdk_release_manifests"')) {
        drop.armed = false;
        drop.socket?.close();
      }
      await Promise.resolve();
    });
    let connections = 0;
    const client = new GraspClient(
      pageTransport(opened.frame, async () => {
        connections += 1;
        if (connections > 1) {
          return await frameSocket(opened.frame);
        }
        const first = await frameSocket(opened.frame, {
          coreEnv: { ...env, DB: db },
        });
        drop.socket = first.socket;
        return first;
      })
    );
    drop.armed = true;
    const id = await client.mutation(api.create, { title: "Once" });
    expect({ dropped: !drop.armed, connections }).toStrictEqual({
      dropped: true,
      connections: 2,
    });
    await expect(client.query(api.get, { id })).resolves.toMatchObject({
      title: "Once",
    });
    await expect(titles(client, api)).resolves.toStrictEqual(["Once"]);
  });

  it("commits nothing of a write whose person loses the App between its run and its commit, and clears what the page holds", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { them, frame } = await memberOf(opened);
    // The member's frame's socket, whose database tells the test as the
    // write's gate before its commit reads: the App is unshared then.
    const unshare = { armed: false };
    const { db } = countingRequests(async (statements) => {
      // The gate's batch: whether the release is in force, first, then
      // the roles.
      if (
        unshare.armed &&
        statements.length > 1 &&
        statements[0]?.includes("THEN 'dependency'") === true
      ) {
        unshare.armed = false;
        await opened.builder.api.apps.members.remove(opened.app, them);
      }
    });
    const client = new GraspClient(
      pageTransport(
        frame,
        async () => await frameSocket(frame, { coreEnv: { ...env, DB: db } })
      )
    );
    unshare.armed = true;
    await expect(
      failureOf(client.mutation(api.create, { title: "Too late" }))
    ).resolves.toMatchObject({ code: "app.not_found" });
    expect({
      unshared: !unshare.armed,
      fencedBy: clientInternals(client).fencedBy()?.code,
    }).toStrictEqual({ unshared: true, fencedBy: "app.not_found" });
    const { client: builders } = clientFor(opened.frame);
    await expect(titles(builders, api)).resolves.toStrictEqual([]);
  });

  it("makes each explicit call a submission of its own, and joins one with the same key and input", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const [first, second] = await Promise.all([
      client.mutation(api.create, { title: "Twin" }),
      client.mutation(api.create, { title: "Twin" }),
    ]);
    expect(first).not.toBe(second);
    const keyed = { idempotencyKey: "save-once" };
    const [one, again] = await Promise.all([
      client.mutation(api.create, { title: "Keyed" }, keyed),
      client.mutation(api.create, { title: "Keyed" }, keyed),
    ]);
    expect(again).toBe(one);
    await expect(titles(client, api)).resolves.toHaveLength(3);
  });

  it("refuses a caller key reused for other input, and one whose receipt expired", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "monday-report" };
    const id = await client.mutation(api.create, { title: "Report" }, keyed);
    await expect(
      client.mutation(api.create, { title: "Report" }, keyed)
    ).resolves.toBe(id);
    await expect(
      failureOf(client.mutation(api.create, { title: "Other" }, keyed))
    ).resolves.toMatchObject({ code: "submission.key_conflict" });
    // A key is bound to the input as sent, not as a release normalizes it:
    // a publish that adds a default never turns the same input into other
    // input (app-functions.test.ts), so input written otherwise is other.
    await expect(
      failureOf(client.mutation(api.create, { title: " Report " }, keyed))
    ).resolves.toMatchObject({ code: "submission.key_conflict" });

    const store = opened.release.store?.storeId ?? "";
    await runInDurableObject(
      env.DATA_STORES.getByName(store),
      async (_instance, state) => {
        // The store's sweep, as at 31 days from now: past the receipt's
        // retention, within its tombstone's.
        await new StoreHost(state, env).receipts.sweep(
          new Date(Date.now() + 31 * 24 * 3_600_000)
        );
      }
    );
    await expect(
      failureOf(client.mutation(api.create, { title: "Report" }, keyed))
    ).resolves.toMatchObject({ code: "submission.expired" });
    await expect(titles(client, api)).resolves.toStrictEqual(["Report"]);
  });

  it("stops a cancelled caller waiting, while the save commits and can't be sent twice", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client, net } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "cancelled-save" };
    const controller = new AbortController();
    // The answer is lost, so the save is still reconciling when it aborts.
    net.drop(1);
    const waiting = client.mutation(
      api.create,
      { title: "Kept" },
      { ...keyed, signal: controller.signal }
    );
    controller.abort();
    await expect(failureOf(waiting)).resolves.toMatchObject({
      code: "submission.cancelled",
      details: { sent: true },
    });
    // The same key and input joins the submission still in flight.
    const id = await client.mutation(api.create, { title: "Kept" }, keyed);
    await expect(titles(client, api)).resolves.toStrictEqual(["Kept"]);
    await expect(client.query(api.get, { id })).resolves.toMatchObject({
      title: "Kept",
    });
    // Aborted before it was sent, nothing is.
    const before = net.sent();
    await expect(
      failureOf(
        client.mutation(
          api.create,
          { title: "Never" },
          { signal: AbortSignal.abort() }
        )
      )
    ).resolves.toMatchObject({
      code: "submission.cancelled",
      details: { sent: false },
    });
    expect(net.sent()).toBe(before);
  });

  it("releases only the reader that aborts a query", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    await client.mutation(api.create, { title: "Shared" });
    const controller = new AbortController();
    const args = { pagination: { pageSize: 10 } };
    const aborted = client.query(api.list, args, { signal: controller.signal });
    const kept = client.query(api.list, args);
    controller.abort();
    await expect(failureOf(aborted)).resolves.toMatchObject({
      code: "query.cancelled",
    });
    await expect(kept).resolves.toMatchObject({
      items: [{ title: "Shared" }],
      hasMore: false,
    });
  });

  it("recovers an action whose answer was lost from its receipt, running it once", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client, net } = clientFor(opened.frame);
    // The empty input may be left out: its default applies.
    await expect(client.action(api.echo)).resolves.toBe("hello");
    // The action committed its note, then its answer was lost on the way
    // back: the resend under its key answers the receipt.
    net.drop(1);
    const before = net.sent();
    const keyed = { idempotencyKey: "stamp-once" };
    const first = await client.action(api.stamp, { title: "Once" }, keyed);
    expect(net.sent()).toBe(before + 2);
    // A deliberate call under the same key answers it again.
    await expect(
      client.action(api.stamp, { title: "Once" }, keyed)
    ).resolves.toStrictEqual(first);
    await expect(titles(client, api)).resolves.toStrictEqual(["Once"]);
    await expect(
      failureOf(client.action(api.stamp, { title: "Other" }, keyed))
    ).resolves.toMatchObject({ code: "submission.key_conflict" });
  });

  it("joins an action still running when it is sent again under its key", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    // Two tabs, so neither client joins the other's call on its own side.
    const one = clientFor(opened.frame).client;
    const two = clientFor(opened.frame).client;
    const keyed = { idempotencyKey: "stamp-slowly" };
    const input = { title: "Joined", pauseMs: 1500 };
    const first = one.action(api.stamp, input, keyed);
    await scheduler.wait(300);
    const [started, joined] = await Promise.all([
      first,
      two.action(api.stamp, input, keyed),
    ]);
    expect(joined).toStrictEqual(started);
    await expect(titles(one, api)).resolves.toStrictEqual(["Joined"]);
  });

  it("keeps an action's receipt from another person under the same key", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const keyed = { idempotencyKey: "everyones-key" };
    const input = { title: "Mine" };
    const mine = await clientFor(opened.frame).client.action(
      api.stamp,
      input,
      keyed
    );
    // From the admin's own page: an invocation of theirs, run for them.
    const { client: theirs } = clientFor(opened.admin.frame);
    const their = await theirs.action(api.stamp, input, keyed);
    expect(their.token).not.toBe(mine.token);
    // The builder's invocation itself, reached in the admin's name.
    const request = JSON.stringify({
      reference: { name: api.stamp.name, kind: "action" },
      args: { title: "Mine", pauseMs: 0 },
      idempotencyKey: keyed.idempotencyKey,
    });
    const app = appIdSchema.parse(opened.app);
    const call = readFunctionRequest(request);
    const name = await invocationName(
      opened.builderId,
      app,
      call,
      keyed.idempotencyKey,
      { streaming: false }
    );
    const frames = await actionInvocation(env, name).open({
      by: {
        userId: opened.admin.userId,
        role: "admin",
        teams: [],
        staff: false,
      },
      access: "the admin's",
      app,
      name,
      call,
      streaming: false,
      attach: false,
    });
    const refused = z
      .object({ result: z.object({ error: z.object({ code: z.string() }) }) })
      .parse(JSON.parse(await new Response(frames).text()));
    expect(refused.result.error.code).toBe("function.not_found");
  });

  it("withholds an action's receipt from its person once their role narrowed", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "before-demotion" };
    await client.action(api.stamp, { title: "Budget" }, keyed);
    await opened.admin.api.members.setRole(opened.builderId, "user");
    // Withheld, never told as a refusal: the action ran under that key.
    await expect(
      failureOf(client.action(api.stamp, { title: "Budget" }, keyed))
    ).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      category: "uncertain",
      details: {
        idempotencyKey: keyed.idempotencyKey,
        refusal: "function.access_changed",
      },
    });
    await expect(titles(client, api)).resolves.toStrictEqual(["Budget"]);
  });

  it("keeps an action's outcome unknown when its resend after a lost answer is refused", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client, net } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "lost-then-signed-out" };
    // Its answer is lost, and the person was removed before the resend.
    net.drop(1, async () => {
      await opened.admin.api.members.remove(opened.builderId);
    });
    await expect(
      failureOf(client.action(api.stamp, { title: "Ran" }, keyed))
    ).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      category: "uncertain",
      details: { idempotencyKey: keyed.idempotencyKey },
    });
  });

  it("withholds an action's answer from its person whose role narrowed while it ran", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "demoted-while-running" };
    const running = failureOf(
      client.action(api.stamp, { title: "Ran", pauseMs: 1500 }, keyed)
    );
    await scheduler.wait(300);
    await opened.admin.api.members.setRole(opened.builderId, "user");
    await expect(running).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      details: {
        idempotencyKey: keyed.idempotencyKey,
        refusal: "function.access_changed",
      },
    });
  });

  it("withholds an action's answer from its person removed while it ran, as an outcome unknown with its key", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "removed-while-running" };
    const running = failureOf(
      client.action(api.stamp, { title: "Ran", pauseMs: 1500 }, keyed)
    );
    await scheduler.wait(300);
    // Their page's connection ends with their session: the answer is
    // withheld or lost with it, and their page, connected again, is
    // refused.
    await opened.admin.api.members.remove(opened.builderId);
    await expect(running).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      category: "uncertain",
      details: { idempotencyKey: keyed.idempotencyKey },
    });
  });

  it("keeps an action's outcome unknown, with its key, when it is sent again past its receipt", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "kept-too-long" };
    const input = { title: "Ran" };
    await client.action(api.stamp, input, keyed);
    const request = JSON.stringify({
      reference: { name: api.stamp.name, kind: "action" },
      args: { ...input, pauseMs: 0 },
      idempotencyKey: keyed.idempotencyKey,
    });
    const name = await invocationName(
      opened.builderId,
      appIdSchema.parse(opened.app),
      readFunctionRequest(request),
      keyed.idempotencyKey,
      { streaming: false }
    );
    const stub = actionInvocation(env, name);
    // Its receipt kept past its time, so only its tombstone is left.
    await runInDurableObject(stub, (_instance, state) => {
      const record = z
        .object({ settledAt: z.number() })
        .loose()
        .parse(state.storage.kv.get("invocation"));
      state.storage.kv.put("invocation", {
        ...record,
        settledAt: Date.now() - 16 * 60_000,
      });
    });
    await runDurableObjectAlarm(stub);
    // A form that stayed uncertain that long sends it again: it ran, so
    // its outcome is unknown, never a failure a fresh key would repeat.
    await expect(
      failureOf(client.action(api.stamp, input, keyed))
    ).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      category: "uncertain",
      details: {
        idempotencyKey: keyed.idempotencyKey,
        refusal: "submission.expired",
      },
    });
    await expect(titles(client, api)).resolves.toStrictEqual(["Ran"]);
  });

  it("lists an action's invocation once, for as long as its object holds anything", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "listed-once" };
    const input = { title: "Listed" };
    const first = await client.action(api.stamp, input, keyed);
    await expect(client.action(api.stamp, input, keyed)).resolves.toStrictEqual(
      first
    );
    const listed = async () =>
      await drizzle(env.DB)
        .select({
          name: actionInvocations.name,
          personId: actionInvocations.personId,
          streaming: actionInvocations.streaming,
        })
        .from(actionInvocations)
        .where(eq(actionInvocations.appId, opened.app));
    const rows = await listed();
    expect(
      rows.map(({ personId, streaming }) => ({ personId, streaming }))
    ).toStrictEqual([{ personId: opened.builderId, streaming: false }]);
    // The row names the object that holds the receipt: kept past its
    // time, it leaves a tombstone, still listed.
    const stub = actionInvocation(env, rows[0]?.name ?? "");
    const held = async () =>
      await runInDurableObject(stub, (_instance, state) =>
        state.storage.kv.get("invocation")
      );
    await runInDurableObject(stub, (_instance, state) => {
      const record = z
        .object({ settledAt: z.number() })
        .loose()
        .parse(state.storage.kv.get("invocation"));
      state.storage.kv.put("invocation", {
        ...record,
        settledAt: Date.now() - 16 * 60_000,
      });
    });
    await runDurableObjectAlarm(stub);
    await expect(Promise.all([held(), listed()])).resolves.toMatchObject([
      { state: "expired" },
      rows,
    ]);
    // Once the tombstone goes, the object holds nothing and isn't listed:
    // its time over too.
    await runInDurableObject(stub, (_instance, state) => {
      const record = z
        .object({ expiresAt: z.number() })
        .loose()
        .parse(state.storage.kv.get("invocation"));
      state.storage.kv.put("invocation", {
        ...record,
        expiresAt: Date.now() - 60_000,
      });
    });
    await runDurableObjectAlarm(stub);
    await expect(Promise.all([held(), listed()])).resolves.toStrictEqual([
      undefined,
      [],
    ]);
  });

  it("withholds an action's answer made under a release revoked while it ran, its outcome unknown with its key", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const keyed = { idempotencyKey: "made-under-v1" };
    // It saves at once, then answers only once a read is refused because
    // its release is revoked, below.
    const running = failureOf(
      client.action(api.stamp, { title: "Ran", untilRevoked: true }, keyed)
    );
    await expect
      .poll(async () => await titles(client, api), { timeout: 20_000 })
      .toStrictEqual(["Ran"]);
    // Version 2 published, and version 1 revoked, while it runs.
    const { version } = await commitApp(
      opened.builder.api,
      opened.app,
      withFiles(files, {
        "server/notes.ts": `${files.files["server/notes.ts"] ?? ""}\n// The second version.\n`,
      })
    );
    await makeLive(env, await opened.builder.api.whoami(), opened.app, version);
    await revokeRelease(
      env,
      await sealedPerson("admin"),
      { app: appIdSchema.parse(opened.app), version: 1 },
      "Leaks data"
    );
    await expect(running).resolves.toMatchObject({
      code: "submission.outcome_unknown",
      category: "uncertain",
      details: {
        idempotencyKey: keyed.idempotencyKey,
        // Its frame was opened on version 1: its build is revoked with it.
        refusal: "page.revoked",
      },
    });
    // It answered, after the revoke: its receipt holds the answer withheld.
    const [row] = await drizzle(env.DB)
      .select({ name: actionInvocations.name })
      .from(actionInvocations)
      .where(eq(actionInvocations.appId, opened.app));
    await expect(
      runInDurableObject(
        actionInvocation(env, row?.name ?? ""),
        (_instance, state) => state.storage.kv.get("invocation")
      )
    ).resolves.toMatchObject({ state: "settled", result: { ok: true } });
  });

  it("answers an action whose receipt is larger than a page takes as uncertain, with its key", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened.frame);
    const failure = await failureOf(client.action(api.big));
    expect(failure).toMatchObject({
      code: "page.answer_too_large",
      category: "uncertain",
    });
    expect(failure.details).toHaveProperty("idempotencyKey");
  });

  it("saves from two tabs that read more at once than the person's request budget holds", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const tabs = [
      clientFor(opened.frame).client,
      clientFor(opened.frame).client,
    ];
    // Each tab reads a dozen queries at once and saves meanwhile: more
    // than the budget's burst between them, so some are refused, and the
    // saves wait for it to give requests back rather than fail.
    const saved = await Promise.all(
      tabs.map(async (client, tab) => {
        const reads = Array.from(
          { length: 12 },
          async (_, index) =>
            await client.query(api.list, {
              pagination: { pageSize: index + 1 },
            })
        );
        const id = await client.mutation(api.create, {
          title: `From tab ${tab + 1}`,
        });
        await Promise.all(reads);
        return id;
      })
    );
    expect(new Set(saved).size).toBe(2);
    const { client } = clientFor(opened.frame);
    await expect(titles(client, api)).resolves.toStrictEqual(
      expect.arrayContaining(["From tab 1", "From tab 2"])
    );
  });

  it("refuses arguments by the function's validator in core, options the call can't take before sending anything, and a call of another kind in core", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client, net } = clientFor(opened.frame);
    await expect(
      failureOf(client.mutation(api.create, { title: "   " }))
    ).resolves.toMatchObject({
      code: "contract.invalid_args",
      category: "contract",
      // Each issue by its path, so a form shows it beside the field.
      details: {
        issues: [{ path: ["title"], message: "The value is too short." }],
      },
    });
    await expect(
      failureOf(
        client.mutation(api.create, { title: "Fine" }, { idempotencyKey: "" })
      )
    ).resolves.toMatchObject({ code: "submission.key_invalid" });
    const id = await client.mutation(api.create, { title: "Real" });
    const sent = net.sent();
    // A query takes no key: the type refuses it, and so does the client.
    await expect(
      // @ts-expect-error -- a query takes no idempotency key
      client.query(api.get, { id }, { idempotencyKey: "no" })
    ).rejects.toThrow(TypeError);
    expect(net.sent()).toBe(sent);
    // A reference to a mutation, read as a query: it holds a name alone,
    // so core is what refuses it, by what the name is in the release.
    await expect(
      // @ts-expect-error -- a mutation isn't a query
      failureOf(client.query(api.create, { id }))
    ).resolves.toMatchObject({ code: "function.kind_mismatch" });
  });
});
/** A page of the Notes App whose component runs `body` first. */
const page = (body: string): string =>
  `import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

function Notes() {
${body}
  return null;
}
export const Route = createFileRoute("/")({ component: Notes });
`;

/**
 * The errors of the pages of a new App's draft holding `appFiles`, as its
 * gate builds them once a builder saved them: with the references the
 * release the draft seals to generates.
 */
const diagnosticsOf = async (appFiles: TestSource): Promise<string[]> => {
  const builder = await personApi("builder");
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const revision = await writeApp(builder.api, id, appFiles);
  const { builds } = await gateVerdict(appIdSchema.parse(id), revision);
  return builds.pages.diagnostics
    .filter(({ severity }) => severity === "error")
    .map(({ message }) => message);
};

describe("a page's build", { timeout: 120_000 }, () => {
  it("checks a draft's pages with the references its own code generates, publishing none that doesn't build", async () => {
    // The references come from the release the draft seals to, its own
    // code's.
    const builder = await personApi("builder");
    const { id } = await builder.api.apps.create({ name: "Notes" });
    const built = await outcome(publishApp(builder.api, id, files));
    const broken = await outcome(
      publishApp(
        builder.api,
        id,
        withFiles(files, {
          "src/routes/index.tsx": page(
            '  useQuery(api.notes.get, { noteId: "x" });'
          ),
        })
      )
    );
    expect({ built, broken }).toStrictEqual({
      built: "ok",
      broken: "app.draft_failed",
    });
  });

  it("inspects the same server code once, however often a save brings it", async () => {
    const builder = await personApi("builder");
    // Server code of its own, so no other test inspected it already.
    const serverCode = `${files.files["server/notes.ts"] ?? ""}\n// ${crypto.randomUUID()}\n`;
    const own = withFiles(files, {
      "server/notes.ts": serverCode,
    });
    const { id } = await builder.api.apps.create({ name: "Notes" });
    const app = appIdSchema.parse(id);
    /** `source` saved, its gate's verdict waited for. */
    const saved = async (source: TestSource): Promise<void> => {
      await gateVerdict(app, await writeApp(builder.api, id, source));
    };
    const counted = await withSandbox({}, async (sandbox) => {
      await saved(own);
      const first = sandbox.inspections();
      // A page changed, the server code not: what was inspected is kept.
      await saved(
        withFiles(own, {
          "src/routes/index.tsx": `${own.files["src/routes/index.tsx"] ?? ""}// A page changed.\n`,
        })
      );
      const paged = sandbox.inspections() - first;
      // Other server code is inspected for itself, once.
      await saved(
        withFiles(own, {
          "server/notes.ts": serverCode.replace(
            '.default("hello")',
            '.default("hi")'
          ),
        })
      );
      return { paged, other: sandbox.inspections() - first - paged };
    });
    expect(counted).toStrictEqual({ paged: 0, other: 1 });
  });

  it("loads the App's references and the React SDK into the page", async () => {
    const opened = await openedApp();
    const app = appIdSchema.parse(opened.app);
    const version = opened.release.manifest.resourceVersion;
    const sources = await versionFiles(env, app, version);
    const build = await buildPages(
      env,
      await withReferencesFrom(
        sources,
        async () => await versionManifest(env, app, version, sources)
      ),
      "app-test"
    );
    if (!build.ok) {
      throw new Error("The page didn't build");
    }
    const { closure } = build;
    // The references, the release's functions the client checks a form
    // and a grid by, and the pages: never a module of the App's server.
    expect(closure.modules).toStrictEqual([
      "app~.grasp~functions.js",
      "app~server~_generated~api.js",
      "app~src~routeTree.gen.js",
      "app~src~routes~__root.js",
      "app~src~routes~index.js",
    ]);
    expect(closure.kitModules).toContain("@grasp-os~sdk~app~react.js");
  });

  it("fails the type check on arguments a reference doesn't take, without a cast", async () => {
    await expect(
      diagnosticsOf(
        withFiles(files, {
          "src/routes/index.tsx":
            page(`  useQuery(api.notes.get, { noteId: "x" });
  const create = useMutation(api.notes.create);
  void create();`),
        })
      )
    ).resolves.toStrictEqual([
      expect.stringContaining("noteId"),
      expect.stringContaining("Expected 1-2 arguments, but got 0"),
    ]);
  });

  it("types a reference from its function's code, a query without returns by what its handler answers", async () => {
    const serverCode = `${files.files["server/notes.ts"] ?? ""}
export const titles = query({
  args: {},
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(20);
    return notes.map((note) => note.title);
  },
});
`;
    const typed = withFiles(files, { "server/notes.ts": serverCode });
    await expect(
      diagnosticsOf(
        withFiles(typed, {
          "src/routes/index.tsx":
            page(`  const titles: readonly string[] | undefined = useQuery(api.notes.titles, {});
  void titles;`),
        })
      )
    ).resolves.toStrictEqual([]);
    await expect(
      diagnosticsOf(
        withFiles(typed, {
          "src/routes/index.tsx":
            page(`  const titles: number | undefined = useQuery(api.notes.titles, {});
  void titles;`),
        })
      )
    ).resolves.toStrictEqual([expect.stringContaining("number")]);
  });

  it("refuses a page that makes its own client", async () => {
    await expect(
      diagnosticsOf(
        withFiles(files, {
          "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { GraspClient } from "@grasp-os/runtime/page";
function Notes() {
  return <p>{String(GraspClient)}</p>;
}
export const Route = createFileRoute("/")({ component: Notes });
`,
        })
      )
    ).resolves.toStrictEqual([
      expect.stringContaining(
        "is the platform's own, which App code never imports"
      ),
    ]);
  });

  it("gives an App of pages alone its references, generated from the definition its first version gets", async () => {
    await expect(
      diagnosticsOf({
        "src/routes/index.tsx": page("  void api;"),
      })
    ).resolves.toStrictEqual([]);
  });

  it("builds forms of the functions, a record's edit and a native schema, typed by what they bind", async () => {
    const formPage = `import { createFileRoute } from "@tanstack/react-router";
import { v } from "@grasp-os/sdk/app";
import type { FunctionReturn } from "@grasp-os/sdk/app";
import { useForm } from "@grasp-os/sdk/app/react";
import { Form, FormError, SubmitButton, TextareaField, TextField } from "@grasp-os/app-kit/form";
import { api } from "@server/_generated/api";

type Note = NonNullable<FunctionReturn<typeof api.notes.get>>;

const searchSchema = v.object({ search: v.string().trim().min(1) });

export function Editor({ note }: { note: Note }) {
  const create = useForm(api.notes.create, { defaultValues: { title: "", body: "" }, resetOnSuccess: true });
  const edit = useForm(api.notes.update, {
    defaultValues: { id: note._id, title: note.title, body: note.body },
  });
  const search = useForm(searchSchema, { defaultValues: { search: "" }, onSubmit: (values) => values.search });
  return (
    <>
      <Form form={create}>
        <TextField form={create} label="Title" name="title" />
        <TextareaField form={create} label="Body" name="body" />
        <FormError form={create} />
        <SubmitButton form={create}>Create note</SubmitButton>
      </Form>
      <Form form={edit}>
        <TextField form={edit} label="Title" name="title" />
        <SubmitButton form={edit}>Save changes</SubmitButton>
      </Form>
      <Form form={search}>
        <TextField form={search} label="Search" name="search" />
        <SubmitButton form={search}>Apply filter</SubmitButton>
      </Form>
    </>
  );
}

function Notes() {
  return null;
}
export const Route = createFileRoute("/")({ component: Notes });
`;
    await expect(
      diagnosticsOf(
        withFiles(files, {
          "src/routes/index.tsx": formPage,
        })
      )
    ).resolves.toStrictEqual([]);
    await expect(
      diagnosticsOf(
        withFiles(files, {
          "src/routes/index.tsx": formPage.replace(
            '<TextField form={create} label="Title" name="title" />',
            '<TextField form={create} label="Owner" name="owner" />'
          ),
        })
      )
    ).resolves.toStrictEqual([expect.stringContaining('"owner"')]);
  });

  it("builds a page of a data table and a field for every kind of value, typed by what each binds", async () => {
    const tasks = testApp(
      {
        tables: {
          tasks: {
            fields: {
              title: "v.string().trim().min(1).max(200)",
              status: 'v.enum(["open", "done"])',
              labels: 'v.array(v.enum(["red", "green"]))',
              estimate: "v.number().integer().min(1)",
              due: "v.timestamp()",
              urgent: "v.boolean()",
              owner: 'v.id("people").optional()',
              notes: "v.string().max(10_000)",
              brief: "v.file().optional()",
            },
            access: { read: "appMembers", write: "appMembers" },
          },
          people: {
            fields: { name: "v.string()" },
            access: { read: "appMembers", write: "appBuilders" },
          },
        },
        bindings: [
          'binding.files({ operations: ["upload", "read"] })',
          'binding.links({ origins: ["https://example.com"] })',
        ],
      },
      {
        "values.ts": `import { v } from "@grasp-os/sdk/app";

export const taskFields = {
  title: v.string().trim().min(1).max(200),
  status: v.enum(["open", "done"]),
  labels: v.array(v.enum(["red", "green"])),
  estimate: v.number().integer().min(1),
  due: v.timestamp(),
  urgent: v.boolean(),
  owner: v.id("people").optional(),
  notes: v.string().max(10_000),
  brief: v.file().optional(),
};
`,
        "server/tasks.ts": `import { paginationOptionsValidator, paginationResultValidator, v } from "@grasp-os/sdk/app";
import { doc, mutation, query } from "@server/_generated/server";
import { taskFields } from "../values.ts";

export const list = query({
  args: { pagination: paginationOptionsValidator, search: v.string(), status: v.enum(["open", "done"]).optional() },
  returns: paginationResultValidator(doc("tasks")),
  handler: async (ctx, args) => await ctx.db.query("tasks").paginate(args.pagination),
});

export const people = query({
  args: { search: v.string() },
  returns: v.array(doc("people")),
  handler: async (ctx) => await ctx.db.query("people").take(20),
});

export const person = query({
  args: { id: v.id("people") },
  returns: doc("people").nullable(),
  handler: async (ctx, args) => await ctx.db.get("people", args.id),
});

export const create = mutation({
  args: taskFields,
  returns: v.id("tasks"),
  handler: async (ctx, args) => await ctx.db.insert("tasks", args),
});

export const rename = mutation({
  args: { id: v.id("tasks"), title: taskFields.title },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("tasks", args.id, { title: args.title });
    return null;
  },
});
`,
      }
    );
    const tasksPage = `import { createFileRoute } from "@tanstack/react-router";
import { useForm, useMutation } from "@grasp-os/sdk/app/react";
import { DataTable } from "@grasp-os/app-kit/components/data-table";
import { CheckboxField, DateField, FileField, Form, FormError, MultiSelectField, NumberField, RelationField, SelectField, SubmitButton, TextareaField, TextField } from "@grasp-os/app-kit/form";
import { api, bindings } from "@server/_generated/api";

function Tasks() {
  const rename = useMutation(api.tasks.rename);
  const form = useForm(api.tasks.create, {
    defaultValues: { title: "", status: "open", labels: [], estimate: 1, due: Date.now(), urgent: false, notes: "" },
    resetOnSuccess: true,
  });
  return (
    <main className="flex flex-col gap-6 p-6">
      <DataTable
        label="Tasks"
        query={api.tasks.list}
        args={({ search, filters }) => ({ search, status: filters.status })}
        columns={[
          { field: "title", sortable: true, edit: async (task, title) => await rename({ id: task._id, title }) },
          { field: "status", filter: { open: "Open", done: "Done" } },
          { field: "due", day: true },
        ]}
        search="Search tasks"
        bulkActions={[{ label: "Archive", onSelect: (rows) => rows.length }]}
        rowActions={[{ label: "Open", onSelect: (task) => task._id }]}
      />
      <Form form={form}>
        <TextField form={form} label="Title" name="title" />
        <SelectField form={form} label="Status" name="status" options={{ open: "Open", done: "Done" }} />
        <MultiSelectField form={form} label="Labels" name="labels" />
        <NumberField form={form} label="Estimate" name="estimate" />
        <DateField form={form} label="Due" name="due" />
        <CheckboxField form={form} label="Urgent" name="urgent" />
        <RelationField form={form} label="Owner" name="owner" query={api.tasks.people} args={(search) => ({ search })} lookup={{ query: api.tasks.person, args: (id) => ({ id }) }} optionLabel={(person) => person.name} />
        <TextareaField form={form} label="Notes" name="notes" />
        <FileField form={form} label="Brief" name="brief" resource={bindings.files} />
        <FormError form={form} />
        <SubmitButton form={form}>Add task</SubmitButton>
      </Form>
    </main>
  );
}
export const Route = createFileRoute("/tasks")({ component: Tasks });
`;
    await expect(
      diagnosticsOf(
        withFiles(tasks, {
          "src/routes/tasks.tsx": tasksPage,
        })
      )
    ).resolves.toStrictEqual([]);
    // A field bound to a value of another kind is the page's type error.
    await expect(
      diagnosticsOf(
        withFiles(tasks, {
          "src/routes/tasks.tsx": tasksPage.replace(
            '<NumberField form={form} label="Estimate" name="estimate" />',
            '<NumberField form={form} label="Estimate" name="title" />'
          ),
        })
      )
    ).resolves.toStrictEqual([expect.stringContaining('"title"')]);
  });

  it("lets pages import only v as a value from the App SDK", async () => {
    await expect(
      diagnosticsOf(
        withFiles(files, {
          "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { defineApp } from "@grasp-os/sdk/app";
function Notes() {
  return <p>{typeof defineApp}</p>;
}
export const Route = createFileRoute("/")({ component: Notes });
`,
        })
      )
    ).resolves.toStrictEqual([
      expect.stringContaining("Pages import only { v } from @grasp-os/sdk/app"),
    ]);
  });
});
