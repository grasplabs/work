import type { SessionApi } from "@grasp-os/shared/rpc";
import type { RpcStub } from "capnweb";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { signedInSession } from "../src/auth/identity.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import {
  reconnectCloseCode,
  sessionEndedCloseCode,
  sessionExpiredCloseCode,
} from "../src/rpc.ts";
import {
  coalesced,
  recheckedEvery,
  sessionRecheckMs,
} from "../src/rpc/session-check.ts";
import { countingRequests } from "./database-requests.ts";
import { mockIdp } from "./idp.ts";
import { acmeTenant, clientOrigin } from "./sign-in-config.ts";
import {
  callAuth,
  coreOrigin,
  countingSessionReads,
  endOtherSessions,
  entraPerson,
  openRpc,
  outcome,
  routed,
  signedIn,
  untilConnected,
  whoami,
} from "./sign-in.ts";

const idp = mockIdp();

const hour = 60 * 60 * 1000;
/** Calls a page makes at once, as a busy one does. */
const callsPerBurst = 20;
const clientHost = new URL(clientOrigin).host;

/**
 * Holds `userId`'s own object busy (`blockConcurrencyWhile`), so nothing
 * reaches it until `release`: no connection's socket to it opens, and it
 * tells no connection anything. For a test whose connections have all
 * closed by its end. Let go of by the test through memory they
 * share (one isolate): the object waits on its own clock, as a promise of
 * the test's wouldn't wake it.
 */
const holdingObject = async (
  userId: string
): Promise<{ release: () => Promise<void> }> => {
  const held = { now: true, started: false };
  const holding = runInDurableObject(
    workspace(env, personalWorkspaceId(userId)),
    async (_instance, state) => {
      await state.blockConcurrencyWhile(async () => {
        held.started = true;
        while (held.now) {
          // oxlint-disable-next-line no-await-in-loop -- until let go of
          await scheduler.wait(10);
        }
      });
    }
  );
  // Settled: the socket the connection opens once let go of reaches the
  // object first, and closes with the connection, which has ended by then.
  onTestFinished(async () => {
    held.now = false;
    await holding;
    await untilConnected(userId, 0);
  });
  await vi.waitFor(() => {
    expect(held.started).toBeTruthy();
  });
  return {
    release: async () => {
      held.now = false;
      await holding;
    },
  };
};

const burst = async (api: RpcStub<SessionApi>) =>
  await Promise.all(
    Array.from({ length: callsPerBurst }, async () => await api.whoami())
  );

describe("sessions end", () => {
  it("after twelve hours, and aren't extended by use", async () => {
    const person = entraPerson(acmeTenant);
    // The clock stands still while signing in: Better Auth stamps the
    // session's end and then its start with clock reads of their own
    // (`createSession`: `getDate(expiresIn)`, then `new Date()`), which a
    // millisecond's tick may fall between. Held, the sign-in's window is
    // one instant, so its end is exactly twelve hours after it: a second
    // longer or shorter, or a millisecond, is caught. (Better Auth is
    // left as it is; only the test's clock is held.)
    vi.useFakeTimers({ toFake: ["Date"] });
    let signedInAt: number;
    let first: Awaited<ReturnType<typeof whoami>>;
    let again: Awaited<ReturnType<typeof whoami>>;
    try {
      signedInAt = Date.now();
      const session = await signedIn(idp, "microsoft", person);
      // Used six hours on, twice: a session refreshed by use would end
      // later than twelve hours after signing in.
      vi.setSystemTime(signedInAt + 6 * hour);
      first = await whoami(session);
      again = await whoami(session);
    } finally {
      vi.useRealTimers();
    }
    const stored = async () =>
      await env.DB.prepare(
        "SELECT created_at AS createdAt, expires_at AS expiresAt FROM sessions WHERE user_id = (SELECT user_id FROM accounts WHERE account_id = ?)"
      )
        .bind(person.sub)
        .first<{ createdAt: number; expiresAt: number }>();

    expect({
      stored: await stored(),
      shown: Date.parse(first.expiresAt),
      afterUse: again.expiresAt,
    }).toStrictEqual({
      stored: { createdAt: signedInAt, expiresAt: signedInAt + 12 * hour },
      shown: signedInAt + 12 * hour,
      afterUse: first.expiresAt,
    });
  });

  it("when they expire", async () => {
    const person = entraPerson(acmeTenant);
    const session = await signedIn(idp, "microsoft", person);
    // Twelve hours pass.
    await env.DB.prepare(
      "UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT user_id FROM accounts WHERE account_id = ?)"
    )
      .bind(Date.now() - 1000, person.sub)
      .run();

    await expect(outcome(whoami(session))).resolves.toBe(
      "auth.unauthenticated"
    );
    const response = await callAuth("/get-session", session);
    await expect(response.json()).resolves.toBeNull();
  });

  it("when the person signs out", async () => {
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const signedOut = await callAuth("/sign-out", session, {});
    expect(signedOut.status).toBe(200);

    await expect(outcome(whoami(session))).resolves.toBe(
      "auth.unauthenticated"
    );
  });

  it("when the person ends them from another session", async () => {
    const person = entraPerson(acmeTenant);
    const laptop = await signedIn(idp, "microsoft", person);
    const phone = await signedIn(idp, "microsoft", person);

    await expect(endOtherSessions(laptop)).resolves.toStrictEqual(["ended"]);
    await expect(outcome(whoami(phone))).resolves.toBe("auth.unauthenticated");
    await expect(whoami(laptop)).resolves.toMatchObject({
      email: person.email,
    });
  });

  it.each([
    {
      how: "ended from another session",
      end: async (_phone: string, laptop: string) => {
        const ended = await endOtherSessions(laptop);
        return ended.every((each) => each === "ended");
      },
    },
    {
      how: "signed out in another tab",
      end: async (phone: string) => {
        const signedOut = await callAuth("/sign-out", phone, {});
        return signedOut.ok;
      },
    },
  ])(
    "on every open connection too, at once, when $how: each closes, its calls are refused, and it can't be opened again",
    async ({ end }) => {
      const person = entraPerson(acmeTenant);
      const laptop = await signedIn(idp, "microsoft", person);
      const phone = await signedIn(idp, "microsoft", person);
      const first = await openRpc(phone);
      const second = await openRpc(phone);
      using session = first.core.authenticate();
      const { userId } = await session.whoami();
      await untilConnected(userId, 2);

      await expect(end(phone, laptop)).resolves.toBeTruthy();

      // Told by the person's object: nothing else closes a connection that
      // nothing is asked of.
      await expect(
        Promise.all([first.closed, second.closed])
      ).resolves.toStrictEqual([sessionEndedCloseCode, sessionEndedCloseCode]);
      await expect(session.whoami()).rejects.toBeInstanceOf(Error);
      await expect(outcome(whoami(phone))).resolves.toBe(
        "auth.unauthenticated"
      );
    }
  );

  it("reach nothing more on a connection whose telling was lost, once its reading is a few seconds old", async () => {
    const person = entraPerson(acmeTenant);
    const phone = await signedIn(idp, "microsoft", person);
    const { userId } = await whoami(phone);
    await untilConnected(userId, 0);
    // Their object out of reach for the whole test, so nothing it would
    // tell reaches the connection. Its socket to the object can't open
    // meanwhile either: opening drops every reading taken before
    // (rpc.ts), and the test saw the object hold the socket before core's
    // side had opened it, so its reading went and the call within the
    // window read again.
    await holdingObject(userId);
    // The date held: the window runs out only when the test moves it.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await openRpc(phone);
    using session = connection.core.authenticate();
    await session.whoami();
    // Ended with nothing told, as a telling lost on its way.
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(userId)
      .run();
    // Within its reading's window it still answers from that reading.
    const within = await session.whoami();

    vi.setSystemTime(Date.now() + sessionRecheckMs);

    expect({
      within,
      after: await outcome(session.whoami()),
      closed: await connection.closed,
    }).toMatchObject({
      within: { userId },
      after: "auth.unauthenticated",
      closed: sessionEndedCloseCode,
    });
  });

  it("reach nothing more on a connection whose session ended before its socket to the person's object opened: what it read before is read again", async () => {
    const person = entraPerson(acmeTenant);
    const phone = await signedIn(idp, "microsoft", person);
    const { userId } = await whoami(phone);
    await untilConnected(userId, 0);
    // The person's object holds off the connection's socket while the
    // connection reads, its session ends, and the telling finds no socket.
    const holding = await holdingObject(userId);
    // The date held: no reading runs out, whatever the machine's speed.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await openRpc(phone);
    using session = connection.core.authenticate();
    const before = await session.whoami();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(userId)
      .run();
    await holding.release();
    await untilConnected(userId, 1);

    // Its reading came before the socket: read again, though it is young.
    expect({
      before,
      after: await outcome(session.whoami()),
      closed: await connection.closed,
    }).toMatchObject({
      before: { userId },
      after: "auth.unauthenticated",
      closed: sessionEndedCloseCode,
    });
  });

  it("refuse a connection's calls while the database can't be read, without closing it, and answer once it can", async () => {
    const person = entraPerson(acmeTenant);
    const phone = await signedIn(idp, "microsoft", person);
    const away = { now: false };
    const flaky = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, property) => {
          if (property === "prepare" && away.now) {
            return () => {
              throw new Error("D1 is away.");
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    const connection = await openRpc(phone, { coreEnv: flaky });
    using session = connection.core.authenticate();
    const { userId } = await session.whoami();
    await untilConnected(userId, 1);
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    try {
      away.now = true;
      vi.setSystemTime(Date.now() + sessionRecheckMs);
      const refused = await outcome(session.whoami());
      away.now = false;
      const open = await Promise.race([
        connection.closed.then(() => false),
        scheduler.wait(200).then(() => true),
      ]);

      expect({
        refused,
        open,
        after: await session.whoami(),
      }).toMatchObject({
        refused: "internal.unexpected",
        open: true,
        after: { userId },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("close a connection whose invocation made all the subrequests it may, for the page to connect again", async () => {
    const person = entraPerson(acmeTenant);
    const phone = await signedIn(idp, "microsoft", person);
    const spent = { now: false };
    const capped = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, property) => {
          if (property === "prepare" && spent.now) {
            return () => {
              throw new Error("Too many subrequests.");
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    const connection = await openRpc(phone, { coreEnv: capped });
    using session = connection.core.authenticate();
    await session.whoami();
    spent.now = true;

    // A call that reads the database, within its session reading's window.
    await outcome(session.sessions.list());

    await expect(connection.closed).resolves.toBe(reconnectCloseCode);
  });

  it("close an open connection as the session's own time runs out, with nothing told", async () => {
    const person = entraPerson(acmeTenant);
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      const phone = await signedIn(idp, "microsoft", person);
      const connection = await openRpc(phone);
      using session = connection.core.authenticate();
      await session.whoami();

      await vi.advanceTimersByTimeAsync(12 * hour);

      // As run out, not ended: the page keeps what they typed for them.
      await expect(connection.closed).resolves.toBe(sessionExpiredCloseCode);
    } finally {
      vi.useRealTimers();
    }
  });

  it("are not read for an idle connection, however long it stays open", async () => {
    const reads = { sessions: 0 };
    const counted = { ...env, DB: countingSessionReads(env.DB, reads) };
    const phone = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const { userId } = await whoami(phone);
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      const { closed } = await openRpc(phone, { coreEnv: counted });
      await untilConnected(userId, 1);
      const opened = reads.sessions;
      await vi.advanceTimersByTimeAsync(60 * sessionRecheckMs);
      const later = reads.sessions;
      const open = await Promise.race([
        closed.then(() => false),
        scheduler.wait(50).then(() => true),
      ]);

      expect({ opened, later, open }).toStrictEqual({
        opened: 1,
        later: 1,
        open: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("are no longer read for a connection once it has closed, whatever happens to them later", async () => {
    const reads = { sessions: 0 };
    const counted = { ...env, DB: countingSessionReads(env.DB, reads) };
    const person = entraPerson(acmeTenant);
    const laptop = await signedIn(idp, "microsoft", person);
    const phone = await signedIn(idp, "microsoft", person);
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      const { socket, closed } = await openRpc(phone, { coreEnv: counted });
      socket.close();
      await closed;
      const afterClose = reads.sessions;
      const { userId } = await whoami(laptop);
      await endOtherSessions(laptop);
      // Told as the ending tells it, and waited for: nobody is left to read.
      await workspace(env, personalWorkspaceId(userId)).identityChanged();
      await vi.advanceTimersByTimeAsync(3 * sessionRecheckMs);
      expect(reads.sessions).toBe(afterClose);
    } finally {
      vi.useRealTimers();
    }
  });

  it("are read once every few seconds on an open connection, however many calls it carries", async () => {
    const reads = { sessions: 0 };
    const counted = { ...env, DB: countingSessionReads(env.DB, reads) };
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const { userId } = await whoami(session);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { core } = await openRpc(session, { coreEnv: counted });
      // Its socket to the person's object open first: opening it drops
      // the reading (a telling may have come before it), which counted
      // mid-burst would be a read of its own.
      await untilConnected(userId, 1);
      // The upgrade reads the cookie to decide what the connection gets.
      const opening = reads.sessions;
      using api = core.authenticate();
      await burst(api);
      const first = reads.sessions - opening;
      vi.setSystemTime(Date.now() + sessionRecheckMs - 1);
      await burst(api);
      const stillFirst = reads.sessions - opening;
      vi.setSystemTime(Date.now() + 1);
      await burst(api);
      await burst(api);
      expect({
        opening,
        first,
        stillFirst,
        second: reads.sessions - opening,
      }).toStrictEqual({ opening: 1, first: 1, stillFirst: 1, second: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("are read again on an open connection with the person's membership beside the session, not after it", async () => {
    const { db, asked, order } = countingRequests();
    const phone = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    // The date held: the reading runs out only when the test moves it.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await openRpc(phone, { coreEnv: { ...env, DB: db } });
    using session = connection.core.authenticate();
    const { userId } = await session.whoami();
    // Its socket to the person's object open, so nothing drops the
    // reading but its age.
    await untilConnected(userId, 1);
    await session.whoami();
    vi.setSystemTime(Date.now() + sessionRecheckMs);
    asked.length = 0;
    order.length = 0;

    const after = await session.whoami();

    // The session, then its person (Better Auth's two), and the membership
    // in one batch, sent before the session was answered: not waiting for it.
    const at = (step: RegExp): number =>
      order.findIndex((entry) => step.test(entry));
    const membershipSent = at(/^sent a batch of 2$/u);
    const sessionAnswered = at(/^answered select .* from "sessions" /u);
    expect({
      after,
      asked: asked.length,
      membershipSent: membershipSent >= 0,
      beforeSessionAnswered: membershipSent < sessionAnswered,
    }).toMatchObject({
      after: { userId },
      asked: 3,
      membershipSent: true,
      beforeSessionAnswered: true,
    });
  });

  it("aren't anyone's when they belong to someone other than whose they were", async () => {
    const own = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const other = await whoami(
      await signedIn(idp, "microsoft", entraPerson(acmeTenant))
    );
    const headers = new Headers({ cookie: own });
    const { userId } = await whoami(own);

    expect({
      theirs: await signedInSession(env, headers, { of: userId }),
      someoneElses: await signedInSession(env, headers, { of: other.userId }),
    }).toMatchObject({
      theirs: { person: { userId } },
      someoneElses: undefined,
    });
  });

  it("reach nothing more on a connection whose session now belongs to someone else, once its reading is a few seconds old", async () => {
    const phone = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const other = await whoami(
      await signedIn(idp, "microsoft", entraPerson(acmeTenant))
    );
    // The date held: the reading runs out only when the test moves it.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await openRpc(phone);
    using session = connection.core.authenticate();
    const { userId } = await session.whoami();
    // The session's row moved to someone else, with nothing told.
    await env.DB.prepare("UPDATE sessions SET user_id = ? WHERE user_id = ?")
      .bind(other.userId, userId)
      .run();

    vi.setSystemTime(Date.now() + sessionRecheckMs);

    expect({
      after: await outcome(session.whoami()),
      closed: await connection.closed,
    }).toStrictEqual({
      after: "auth.unauthenticated",
      closed: sessionEndedCloseCode,
    });
  });
});

// How a connection keeps its reading (`recheckedEvery`), as pure logic: a
// reading that failed for a reason other than an ended session (a busy
// database) must never keep refusing once the database is back.
describe("a reading of the session", () => {
  it("that failed isn't kept: the next ask reads again, in the same moment", async () => {
    let reads = 0;
    const read = recheckedEvery(sessionRecheckMs, async () => {
      reads += 1;
      return reads === 1
        ? await Promise.reject(new Error("The database is busy"))
        : reads;
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await expect(read()).rejects.toThrow("The database is busy");
      await expect(read()).resolves.toBe(2);
      // And the reading that succeeded is kept for the window.
      await expect(read()).resolves.toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("that failed late doesn't drop a newer one made meanwhile", async () => {
    const older = Promise.withResolvers<string>();
    const answers = [older.promise, Promise.resolve("newer")];
    let reads = 0;
    const read = recheckedEvery(sessionRecheckMs, async () => {
      const answer = answers[reads] ?? Promise.resolve("read again");
      reads += 1;
      return await answer;
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const first = read();
      // The older reading runs past its window; the next ask reads anew.
      vi.setSystemTime(Date.now() + sessionRecheckMs);
      await expect(read()).resolves.toBe("newer");
      older.reject(new Error("The database is busy"));
      await expect(first).rejects.toThrow("The database is busy");
      expect({ kept: await read(), reads }).toStrictEqual({
        kept: "newer",
        reads: 2,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

// How a connection takes tellings to read its session again (`coalesced`),
// as pure logic: many at once, as ending a person's many sessions sends,
// share their readings.
describe("tellings to read the session again", () => {
  it("share two readings however many come while one runs, and start one each when apart", async () => {
    const runs: { done: () => void }[] = [];
    const tell = coalesced(async () => {
      const run = Promise.withResolvers<true>();
      runs.push({
        done: () => {
          run.resolve(true);
        },
      });
      await run.promise;
    });
    const finish = async (at: number): Promise<void> => {
      runs[at]?.done();
      for (let turn = 0; turn < 5; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- let the run end and the next begin
        await Promise.resolve();
      }
    };

    // Fifty at once: one reading now, and one after it for the rest.
    for (let told = 0; told < 50; told += 1) {
      tell();
    }
    const whileFirst = runs.length;
    await finish(0);
    const afterFirst = runs.length;
    // More while the second runs: one more after it, for them all.
    tell();
    tell();
    await finish(1);
    const afterSecond = runs.length;
    await finish(2);
    // Apart: one each.
    tell();
    await finish(3);
    tell();
    await finish(4);

    expect({
      whileFirst,
      afterFirst,
      afterSecond,
      all: runs.length,
    }).toStrictEqual({
      whileFirst: 1,
      afterFirst: 2,
      afterSecond: 3,
      all: 5,
    });
  });
});

describe("cross-site WebSocket upgrades", () => {
  it("are refused, even with a valid session", async () => {
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const origins = [
      "https://evil.example",
      `https://${clientHost}.evil.example`,
      `https://evil.${clientHost}`,
      `http://${clientHost}`,
      // Core's own address is not the client's hostname the router forwards.
      coreOrigin,
      "null",
    ];
    const responses = await Promise.all(
      origins.map(
        async (origin) =>
          await routed("/rpc", {
            headers: { Upgrade: "websocket", Origin: origin, cookie: session },
          })
      )
    );
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(response.webSocket).toBeNull();
    }
  });

  it("are refused without an Origin", async () => {
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const response = await routed("/rpc", {
      headers: { Upgrade: "websocket", cookie: session },
    });
    expect(response.status).toBe(403);
    expect(response.webSocket).toBeNull();
  });

  it("from the client's own page are accepted", async () => {
    const session = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const response = await routed("/rpc", {
      headers: { Upgrade: "websocket", Origin: clientOrigin, cookie: session },
    });
    expect(response.status).toBe(101);
    response.webSocket?.accept();
    response.webSocket?.close();
  });
});
