// oxlint-disable max-classes-per-file -- two tests serve a stand-in target, a class each: Cap'n Web reads a target's prototype getters only
import type { AuditEvent } from "@grasp-os/shared/audit";
import { internalErrors } from "@grasp-os/shared/errors";
import { RpcPromise, newWebSocketRpcSession } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { coreRpcAccounting, CoreRpcTarget } from "../src/rpc-target.ts";
import {
  browserApi,
  reconnectCloseCode,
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
  untilConnected,
  whoami,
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

/**
 * How serveRpc ended its connection (`api`'s, after `send` from the page):
 * whether it ended it (rpc.ts `endConnection`), the socket's state the
 * first time (open means before it started to close), and the code the
 * page's side closed with.
 */
const endingOf = async (
  api: InstanceType<typeof CoreRpcTarget>,
  send: (page: WebSocket) => void
): Promise<{ ended: boolean; socketThen: number | null; code: number }> => {
  const { 0: page, 1: socket } = new WebSocketPair();
  socket.accept();
  page.accept();
  closeWhenTestEnds(page);
  const states: number[] = [];
  const closed = Promise.withResolvers<number>();
  page.addEventListener("close", ({ code }) => {
    closed.resolve(code);
  });
  serveRpc(socket, api, coreRpcAccounting, "ended", () => {
    states.push(socket.readyState);
  });
  send(page);
  const code = await closed.promise;
  return { ended: states.length > 0, socketThen: states[0] ?? null, code };
};

/** How `gated` answers: held until opened, a session's reading failing. */
interface Gate {
  held: boolean;
  failing: boolean;
  opened: Promise<true>;
}

/**
 * `db`, whose answers wait while `gate.held` until `gate.opened`, and that
 * fails a reading of a session (as the database away would) while
 * `gate.failing`.
 */
const gated = <T extends object>(db: T, gate: Gate): T =>
  new Proxy(db, {
    get: (inner, property) => {
      const value: unknown = Reflect.get(inner, property);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        if (
          gate.failing &&
          property === "prepare" &&
          /\bfrom\s+"sessions"/iu.test(String(args[0]))
        ) {
          throw new Error("the database is away");
        }
        const answer: unknown = Reflect.apply(value, inner, args);
        if (answer instanceof Promise) {
          return gate.held
            ? gate.opened.then(async (): Promise<unknown> => await answer)
            : answer;
        }
        return typeof answer === "object" && answer !== null
          ? gated(answer, gate)
          : answer;
      };
    },
  });

/** When App `app` was archived, if it was. */
const archivedAt = async (app: string): Promise<number | null | undefined> => {
  const row = await env.DB.prepare(
    "SELECT archived_at AS archivedAt FROM apps WHERE id = ?"
  )
    .bind(app)
    .first<{ archivedAt: number | null }>();
  return row?.archivedAt;
};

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

  it("is handed out to nobody once what its connection may do ended, also when its code was still loading; once only the connection ended, a call made goes on and a watch starts nothing", async () => {
    // A connection ends while an area a call is waiting on still loads: on
    // a new copy of core that takes its code's loading, here the turn the
    // getter starts it in, so the session is made here directly
    // (`SessionRpc`, with the two signals rpc.ts aborts: `closed` as the
    // connection ends, `ended` as what it may do ends) and called without a
    // socket.
    const { session: cookie } = await signedInWithRole(idp, "user");
    const person = await whoami(cookie);
    const check = async () => await Promise.resolve(person);
    const sessionOf = (closed: AbortController, ended: AbortController) =>
      new SessionRpc(
        env,
        check,
        crypto.randomUUID(),
        closed.signal,
        ended.signal
      );

    // Only the connection ended (the page went), its person still behind
    // it: the call it made goes on, its answer going nowhere; a watch
    // would follow for nobody.
    const pageWent = {
      closed: new AbortController(),
      ended: new AbortController(),
    };
    const leftBy = sessionOf(pageWent.closed, pageWent.ended);
    const listed = outcome(leftBy.chats.list());
    const watched = outcome(leftBy.chats.watchList(() => {}));
    pageWent.closed.abort();

    // What it may do ended (its session ended): nothing is handed out.
    const sessionEnded = {
      closed: new AbortController(),
      ended: new AbortController(),
    };
    const endedFor = sessionOf(sessionEnded.closed, sessionEnded.ended);
    const apps = outcome(endedFor.apps);
    const watch = outcome(endedFor.chats.watchList(() => {}));
    sessionEnded.ended.abort();
    sessionEnded.closed.abort();
    const after = outcome(endedFor.drafts);

    expect({
      connection: { listed: await listed, watched: await watched },
      authority: {
        apps: await apps,
        watch: await watch,
        after: await after,
      },
    }).toStrictEqual({
      connection: { listed: "ok", watched: "auth.unauthenticated" },
      authority: {
        apps: "auth.unauthenticated",
        watch: "auth.unauthenticated",
        after: "auth.unauthenticated",
      },
    });
  });

  it("reads the session afresh for every call once its connection closed: a session revoked or run out after the close is refused, also after another call's reading", async () => {
    // Nothing tells a closed connection of its session's end (its timer
    // and the person's socket stop with it), so a reading kept from before
    // the close, or made after it for another call, must not stand for a
    // call queued on an area still loading.
    const builder = await signedInApi(idp, "builder");
    const connect = async (connections: number) => {
      const { 0: page, 1: socket } = new WebSocketPair();
      socket.accept();
      page.accept();
      const closed = Promise.withResolvers<true>();
      socket.addEventListener("close", () => {
        closed.resolve(true);
      });
      const api = await browserApi(
        env,
        new Headers({ cookie: builder.session }),
        socket
      );
      const session = api.authenticate();
      // Its socket to the person's object open first: opening it forgets
      // the reading, which the one below must outlast.
      await untilConnected(builder.userId, connections);
      // A reading of the session, kept for a few seconds.
      await session.whoami();
      return {
        session,
        closeByPage: async () => {
          page.close(1000, "Gone");
          await closed.promise;
        },
      };
    };
    const removeSessions = async () => {
      await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
        .bind(builder.userId)
        .run();
    };

    // Revoked after the close: a call queued after it is refused.
    const { id: revokedApp } = await builder.api.apps.create({ name: "R" });
    const { id: otherApp } = await builder.api.apps.create({ name: "O" });
    // The builder's own connection is the first.
    const revokedConnection = await connect(2);
    // Another connection, whose call after the close reads before the
    // revocation.
    const secondConnection = await connect(3);
    await revokedConnection.closeByPage();
    await secondConnection.closeByPage();
    const before = await outcome(secondConnection.session.chats.list());
    await removeSessions();
    const revoked = await outcome(
      revokedConnection.session.apps.archive(revokedApp)
    );
    const afterAnother = await outcome(
      secondConnection.session.apps.archive(otherApp)
    );

    expect({
      revoked,
      before,
      afterAnother,
      kept: [await archivedAt(revokedApp), await archivedAt(otherApp)],
    }).toStrictEqual({
      revoked: "auth.unauthenticated",
      before: "ok",
      afterAnother: "auth.unauthenticated",
      kept: [null, null],
    });
  });

  it("reads the session afresh for a call once its connection closed: a session run out after the close is refused", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kept" });
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    let refused: string;
    try {
      const { 0: page, 1: socket } = new WebSocketPair();
      socket.accept();
      page.accept();
      const closed = Promise.withResolvers<true>();
      socket.addEventListener("close", () => {
        closed.resolve(true);
      });
      const api = await browserApi(
        env,
        new Headers({ cookie: builder.session }),
        socket
      );
      const session = api.authenticate();
      // Its socket to the person's object open first (opening it forgets
      // the reading), the builder's own connection beside it.
      await untilConnected(builder.userId, 2);
      // Two seconds before the session's time runs out, a reading of it.
      vi.setSystemTime(Date.now() + 12 * hour - 2000);
      await session.whoami();
      page.close(1000, "Gone");
      await closed.promise;
      // Its time runs out, which the closed connection's timer no longer
      // notices, within the reading's few seconds.
      vi.setSystemTime(Date.now() + 2001);
      refused = await outcome(session.apps.archive(app));
    } finally {
      vi.useRealTimers();
    }
    expect({ refused, archivedAt: await archivedAt(app) }).toStrictEqual({
      refused: "auth.unauthenticated",
      archivedAt: null,
    });
  });

  it("is handed out to nobody once its connection ended, whichever way it ended, the socket left closing or not", async () => {
    // A connection built as rpc.ts builds one for a browser (`browserApi`),
    // over a socket whose page never answers a close: once core starts to
    // close it, it stays closing, as with a page that withholds its reply.
    // Each way the connection can end, then a call into an area.
    const { session: cookie, userId } = await signedInWithRole(idp, "user");
    const connect = async () => {
      const { 0: page, 1: socket } = new WebSocketPair();
      socket.accept();
      onTestFinished(() => {
        page.accept();
        page.close();
      });
      const api = await browserApi(env, new Headers({ cookie }), socket);
      return { session: api.authenticate(), socket };
    };
    const refusedAfter = async (
      end: (opened: Awaited<ReturnType<typeof connect>>) => Promise<void>
    ): Promise<string> => {
      const opened = await connect();
      await end(opened);
      return await outcome(opened.session.chats);
    };

    // Left closing, then the session's own time runs out.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let expired: string;
    try {
      expired = await refusedAfter(async ({ socket }) => {
        socket.close(1000, "left closing");
        vi.advanceTimersByTime(12 * hour);
        await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }

    // Left closing, then a reading of the session finds it ended (last:
    // it ends the person's session for good).
    const revoked = await refusedAfter(async ({ session, socket }) => {
      socket.close(1000, "left closing");
      await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
        .bind(userId)
        .run();
      using _clock = letSessionRecheckPass();
      await outcome(session.whoami());
    });
    expect({ expired, revoked }).toStrictEqual({
      expired: "auth.unauthenticated",
      revoked: "auth.unauthenticated",
    });
  });

  it("ends its connection as Cap'n Web aborts it, or the invocation runs out of subrequests, before the socket starts to close", async () => {
    // serveRpc ends the connection (rpc.ts `endConnection`: what it
    // follows lets go, and it starts no more following) before the
    // transport closes the socket, for each abort. Each ends it before the
    // socket starts to close (a refusal also aborts the session after,
    // which ends nothing more).
    const aborted = await endingOf(new CoreRpcTarget(), (page) => {
      page.send(JSON.stringify(["abort", ["error", "Error", "gone"]]));
    });
    const tooLarge = await endingOf(new CoreRpcTarget(), (page) => {
      page.send("x".repeat(coreRpcAccounting.maxMessageBytes + 1));
    });
    // The invocation ran out of subrequests: the page is told to connect
    // again.
    // A target whose one getter runs out of the invocation's subrequests.
    class Spent extends CoreRpcTarget {
      // oxlint-disable-next-line class-methods-use-this -- Cap'n Web reads prototype getters only
      get spent(): string {
        throw new Error("Too many subrequests.");
      }
    }
    const spent = await endingOf(new Spent(), (page) => {
      const api = newWebSocketRpcSession<{ spent: string }>(page);
      void Promise.resolve(api.spent).catch(() => "refused");
    });

    expect({
      aborted: [aborted.ended, aborted.socketThen],
      tooLarge: [tooLarge.ended, tooLarge.socketThen],
      spent: [spent.ended, spent.socketThen, spent.code],
    }).toStrictEqual({
      aborted: [true, WebSocket.OPEN],
      tooLarge: [true, WebSocket.OPEN],
      spent: [true, WebSocket.OPEN, reconnectCloseCode],
    });
  });

  it("lets a call already on its way into a loaded area finish as the page closes the connection, its session still valid, and starts no watch for the closed connection", async () => {
    const { session: cookie } = await signedInWithRole(idp, "user");
    const opened = Promise.withResolvers<true>();
    const gate: Gate = { held: false, failing: false, opened: opened.promise };
    const { 0: page, 1: socket } = new WebSocketPair();
    socket.accept();
    page.accept();
    const ended = Promise.withResolvers<true>();
    socket.addEventListener("close", () => {
      ended.resolve(true);
    });
    const api = await browserApi(
      { ...env, DB: gated(env.DB, gate) },
      new Headers({ cookie }),
      socket
    );
    const session = api.authenticate();
    await session.chats.list();
    // The next call reads the session again; that reading waits.
    using _clock = letSessionRecheckPass();
    gate.held = true;
    const listed = outcome(session.chats.list());
    const watched = outcome(session.chats.watchList(() => {}));
    // The page goes meanwhile: the connection ends, its session still
    // valid. Then the reading comes back: the call it made goes on, as one
    // that dropped mid-call does (its answer going nowhere); the watch
    // would follow for a connection that's gone, and starts nothing.
    page.close(1000, "Gone");
    await ended.promise;
    gate.held = false;
    opened.resolve(true);

    expect({
      listed: await listed,
      watched: await watched,
    }).toStrictEqual({
      listed: "ok",
      watched: "auth.unauthenticated",
    });
  });

  it("ends what its connection may do when a call's last reading of the session can't be made, the socket left closing", async () => {
    const { session: cookie } = await signedInWithRole(idp, "user");
    const gate: Gate = {
      held: false,
      failing: false,
      opened: Promise.resolve(true),
    };
    const { 0: page, 1: socket } = new WebSocketPair();
    socket.accept();
    // The page never answers a close.
    onTestFinished(() => {
      page.accept();
      page.close();
    });
    const api = await browserApi(
      { ...env, DB: gated(env.DB, gate) },
      new Headers({ cookie }),
      socket
    );
    const session = api.authenticate();
    await session.chats.list();
    // Renaming forgets the reading, so the call reads the session again as
    // it answers: the database is away by then.
    gate.failing = true;
    await outcome(session.setName("Renamed"));
    gate.failing = false;

    expect({
      after: await outcome(session.chats.list()),
      socket: socket.readyState,
    }).toStrictEqual({
      after: "auth.unauthenticated",
      socket: WebSocket.CLOSING,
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
      (async () => {
        try {
          const summary = await api.chats.summary(id);
          return summary.title;
        } catch (error) {
          return refusalCode(error);
        }
      })(),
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
