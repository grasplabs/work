import type { AuditEvent } from "@grasp-os/shared/audit";
import { internalErrors } from "@grasp-os/shared/errors";
import { RpcPromise, newWebSocketRpcSession } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { coreRpcAccounting, CoreRpcTarget } from "../src/rpc-target.ts";
import {
  serveRpc,
  sessionEndedCloseCode,
  sessionExpiredCloseCode,
} from "../src/rpc.ts";
import { sessionAreas, SessionRpc } from "../src/session-rpc.ts";
import { mockIdp } from "./idp.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import {
  auditedDuring,
  letSessionRecheckPass,
  openRpc,
  outcome,
  refusal,
  refusalCode,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
} from "./sign-in.ts";

// A signed-in connection loads each area of its session (session-rpc.ts)
// at the first call into it, and a call made before then waits on Cap'n
// Web's promise of the area. The ways that could fail, each tried here
// through `/rpc` as a page makes its calls:
// - A call queued before its area loaded skips a check a later one gets:
//   the session read again, the person's role, a guest's refusal
//   (guest-role.test.ts), a staff member's entry in the audit log.
// - Two first calls at once each load the area, and one call's state on
//   the connection is not the other's.
// - An area whose code fails to load answers its waiting calls with what
//   failed inside core.
// - A getter hands out an area the one list of them doesn't hold, or an
//   area has no getter: the tests that walk what a browser reaches
//   (rpc-targets, call-checks, staff-audit) would not see it.

const idp = mockIdp();

const hour = 60 * 60 * 1000;

/** A check no call here gets to: nothing is called. */
const neverAsked = async (): Promise<never> =>
  await Promise.reject(new Error("never asked"));

/** The surface and the IDs each staff entry among `events` names. */
const staffViews = (events: readonly AuditEvent[]): unknown[] =>
  events
    .filter(({ action }) => action === "staff.accessed")
    .map(({ detail, provenance }) => [detail.surface, provenance]);

describe("an area of a session, loaded at the first call into it", () => {
  it("is handed out by a getter of its own name, each a promise of it, and the session has no other getter", () => {
    const { signal } = new AbortController();
    const session = new SessionRpc(
      env,
      neverAsked,
      crypto.randomUUID(),
      signal
    );
    const { areas } = sessionAreas(
      env,
      neverAsked,
      crypto.randomUUID(),
      signal
    );
    const getters = Object.entries(
      Object.getOwnPropertyDescriptors(SessionRpc.prototype)
    ).flatMap(([name, property]) => (property.get === undefined ? [] : [name]));

    expect({
      getters: getters.toSorted(),
      promises: getters.filter(
        (name) => !(Reflect.get(session, name) instanceof RpcPromise)
      ),
    }).toStrictEqual({ getters: Object.keys(areas).toSorted(), promises: [] });
  });

  it("refuses a first call made before it loaded once the session ended, as it refuses one after", async () => {
    const { session: cookie, userId } = await signedInWithRole(idp, "user");
    const loaded = await openRpc(cookie);
    const unloaded = await openRpc(cookie);
    using loadedApi = loaded.core.authenticate();
    using unloadedApi = unloaded.core.authenticate();
    // One connection has its chats loaded, and a reading of the session.
    await loadedApi.chats.list();
    // Ended with nothing told, as a telling lost on its way.
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(userId)
      .run();
    using _clock = letSessionRecheckPass();

    expect({
      first: await outcome(unloadedApi.chats.list()),
      after: await outcome(loadedApi.chats.list()),
      closed: await Promise.all([unloaded.closed, loaded.closed]),
    }).toStrictEqual({
      first: "auth.unauthenticated",
      after: "auth.unauthenticated",
      closed: [sessionEndedCloseCode, sessionEndedCloseCode],
    });
  });

  it("is handed out to nobody once the connection closed, also when its code was still loading as it closed: what was waiting on it is refused and opens nothing", async () => {
    // A connection closes (its session ended, or the page went) while an
    // area a call is waiting on still loads: on a new copy of core that
    // takes its code's loading, here the turn the getter starts it in, so
    // the session is served here as rpc.ts serves it, without a socket.
    const ending = new AbortController();
    const session = new SessionRpc(
      env,
      neverAsked,
      crypto.randomUUID(),
      ending.signal
    );
    // Called for before the close, each starts loading its area.
    const { apps } = session;
    const watch = session.chats.watchList(() => {});
    ending.abort();
    // Called for after it.
    const after = session.drafts;

    expect({
      apps: await outcome(apps),
      watch: await outcome(watch),
      after: await outcome(after),
    }).toStrictEqual({
      apps: "auth.unauthenticated",
      watch: "auth.unauthenticated",
      after: "auth.unauthenticated",
    });
  });

  it("refuses a call queued on it as the session's own time runs out, and the call changes nothing and opens nothing", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kept" });
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    let answered: { removed: string; watched: string; closed: number };
    try {
      const { core, closed } = await openRpc(builder.session);
      using session = core.authenticate();
      // Two seconds before the session's time runs out, a reading of it,
      // which the calls below could use for a while yet.
      await vi.advanceTimersByTimeAsync(12 * hour - 2000);
      await session.whoami();
      // Its time runs out, which core's timer for it notices at once, as
      // it closes the connection: the calls below are made in the same
      // turn, before the page has heard of the close, into areas this
      // connection never loaded.
      vi.advanceTimersByTime(2000);
      const removed = outcome(session.apps.remove(app));
      const watched = outcome(session.chats.watchList(() => {}));
      answered = {
        removed: await removed,
        watched: await watched,
        closed: await closed,
      };
    } finally {
      vi.useRealTimers();
    }
    const kept = await env.DB.prepare(
      "SELECT removed_at AS removedAt FROM apps WHERE id = ?"
    )
      .bind(app)
      .first<{ removedAt: number | null }>();

    // Neither call is answered as done: refused, or never answered as the
    // connection closed under it.
    expect({
      removed: answered.removed === "ok",
      watched: answered.watched === "ok",
      closed: answered.closed,
      removedAt: kept?.removedAt,
    }).toStrictEqual({
      removed: false,
      watched: false,
      closed: sessionExpiredCloseCode,
      removedAt: null,
    });
  });

  it("refuses a first call made before it loaded by the person's role, as it refuses one after", async () => {
    const { api } = await signedInApi(idp, "user");

    expect({
      first: await outcome(api.audit.search()),
      after: await outcome(api.audit.search()),
    }).toStrictEqual({ first: "role.forbidden", after: "role.forbidden" });
  });

  it("writes a staff member's first call, made before it loaded, to the audit log, as it writes one after", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(session);
    using api = core.authenticate();
    const [first, after] = [crypto.randomUUID(), crypto.randomUUID()];

    const events = await auditedDuring(
      async () => {
        await outcome(api.brainSources.uploadOf(first));
        await outcome(api.brainSources.uploadOf(after));
      },
      { staffAccesses: true }
    );

    expect(staffViews(events)).toStrictEqual([
      ["brainSources.uploadOf", [first]],
      ["brainSources.uploadOf", [after]],
    ]);
  });

  it("loads once for two first calls at once: the chat one starts is there for the other", async () => {
    const { api } = await signedInApi(idp, "user");
    const id = crypto.randomUUID();
    const key = crypto.randomUUID();

    // Both sent before either is answered, the area not loaded yet: the
    // second waits for the chat the first starts only on the same object
    // (chats-rpc.ts `#starts`).
    const [started, title] = await Promise.all([
      outcome(
        api.chats.attachFile(
          id,
          { name: "start.txt", bytes: new TextEncoder().encode("Start.") },
          key,
          { key, title: "Both at once" }
        )
      ),
      api.chats.summary(id).then(
        (summary) => summary.title,
        (error: unknown) => refusalCode(error)
      ),
    ]);

    expect({ started, title }).toStrictEqual({
      started: "ok",
      title: "Both at once",
    });
  });

  it("answers every call waiting on an area whose code failed to load with what any failure inside core gets, naming nothing of it", async () => {
    const failed = vi.spyOn(console, "error");
    onTestFinished(() => {
      failed.mockRestore();
    });
    // No area of core's can be made to fail to load without changing its
    // code for the test: this one, served as rpc.ts serves a session,
    // fails as one would, with what the module system threw.
    class Broken extends CoreRpcTarget {
      // oxlint-disable-next-line class-methods-use-this -- Cap'n Web reads prototype getters only
      get area(): RpcPromise<Broken> {
        return new RpcPromise<Broken>(
          Promise.reject(new SyntaxError("chunk-area.js: Unexpected token"))
        );
      }
    }
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    client.accept();
    closeWhenTestEnds(client);
    serveRpc(server, new Broken(), coreRpcAccounting, "broken-area");
    using page = newWebSocketRpcSession<{
      area: { list: () => Promise<string[]>; read: () => Promise<string> };
    }>(client);

    const waited = await Promise.all([
      refusal(page.area.list()),
      refusal(page.area.read()),
    ]);
    // And one made once those were answered.
    const refused = [...waited, await refusal(page.area.list())];

    expect(
      refused.map((error) => ({
        code: internalErrors.codeOf(error),
        named: String(error).includes("chunk-area"),
      }))
    ).toStrictEqual([
      { code: "internal.unexpected", named: false },
      { code: "internal.unexpected", named: false },
      { code: "internal.unexpected", named: false },
    ]);
  });
});
