import {
  authErrors,
  isExpectedError,
  requestErrors,
  toOpaqueError,
} from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageLimits } from "@grasp-os/shared/pages";
import type { CoreApi, Identity, SignInOption } from "@grasp-os/shared/rpc";
import { accountedTransport } from "@grasp-os/shared/rpc-accounting";
import type { RpcAccountingLimits } from "@grasp-os/shared/rpc-accounting";
import { RpcSession, WebSocketTransport } from "capnweb";

import { providerIds, signInConfig, signInProviders } from "./auth/config.ts";
import { memberOf, readSession, sessionNow } from "./auth/identity.ts";
import { checkedInCall } from "./call-context.ts";
import { workspace } from "./durable-objects.ts";
import { errorResponse } from "./errors.ts";
import { frontendBuild } from "./frontend.ts";
import { connectionSession } from "./guest-access.ts";
import { mailSends } from "./mail.ts";
import { linkOpenEnabled } from "./onboarding/interview-caller.ts";
import type { CallCount, InterviewRpc } from "./onboarding/interview-rpc.ts";
import { isOwnOrigin } from "./own-origin.ts";
import { recheckFrameSchema } from "./person-connections.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import {
  coreRpcAccounting,
  CoreRpcTarget,
  interviewRpcAccounting,
  isolateRpcHeld,
  signedOutRpcAccounting,
} from "./rpc-target.ts";
import {
  coalesced,
  recheckedEvery,
  sessionRecheckMs,
} from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import type { SessionRpc } from "./session-rpc.ts";
import { staffAccessOn } from "./staff-access.ts";
import { followObject } from "./upstream.ts";

/** What the frontend reaches over `/rpc`, signed in or not. */
export class CoreRpc extends CoreRpcTarget implements CoreApi {
  readonly #env: Env;
  readonly #headers: Headers;
  readonly #options: SignInOption[];
  readonly #session: SessionRpc | undefined;
  /** The connection's calls on interviews (onboarding/interview-rpc.ts). */
  readonly #interviewCalls: CallCount = { since: 0, made: 0 };

  /**
   * For the connection whose upgrade carried `headers` (only its cookie),
   * signed in as `session`'s member, if any.
   */
  constructor(
    env: Env,
    headers: Headers,
    options: SignInOption[],
    session?: SessionRpc
  ) {
    super();
    this.#env = env;
    this.#headers = headers;
    this.#options = options;
    this.#session = session;
  }

  // Cap'n Web exposes prototype methods only, so this can't be static.
  // oxlint-disable-next-line class-methods-use-this
  ping(): "pong" {
    return "pong";
  }

  signInOptions(): SignInOption[] {
    return this.#options;
  }

  guestSignIn(): boolean {
    return mailSends(this.#env);
  }

  authenticate(): SessionRpc {
    if (!this.#session) {
      throw authErrors.create("auth.unauthenticated");
    }
    return this.#session;
  }

  /**
   * The signed-in person's own interview: a member's, or a session's for
   * their interview alone, which `authenticate` refuses, so it reaches
   * nothing else (onboarding/interview-rpc.ts). Each of its calls reads
   * the session again, counted against the connection's calls on
   * interviews; `link` counts only where a link's secret alone opens an
   * interview. What it reaches loads only for a connection that asks for
   * it.
   */
  async interview(link?: string): Promise<InterviewRpc> {
    const { InterviewRpc } = await import("./onboarding/interview-rpc.ts");
    return new InterviewRpc(
      this.#env,
      this.#headers,
      this.#interviewCalls,
      typeof link === "string" ? link : undefined
    );
  }

  async frontendBuild(): Promise<string | null> {
    return await frontendBuild(this.#env.ASSETS);
  }
}

/**
 * Decides what an error looks like to the frontend. Errors from a known
 * family go out as they are (Cap'n Web drops the stack); anything else is
 * replaced, so internals never reach the client.
 */
export const toClientError = (
  error: Error,
  requestId: string
): Error | undefined =>
  isExpectedError(error) ? undefined : toOpaqueError(error, { requestId });

/**
 * The close code a connection gets when its session ends before its time:
 * signed out, here or elsewhere, revoked, removed.
 */
export const sessionEndedCloseCode = 4401;

/**
 * The close code a connection gets when its session ran its fixed length
 * (auth/auth.ts `sessionLifetimeMs`): the page keeps what the person typed
 * and didn't send, for them to find once they sign in again (the web's
 * core-connection.ts). A session ended before then never gets it.
 */
export const sessionExpiredCloseCode = 4410;

/**
 * The close code a connection gets when its session couldn't be read as a
 * call answered (`verify`): the page connects again, and never makes the
 * call twice.
 */
const sessionUnverifiedCloseCode = 4503;

/** The close code that asks the page to connect again at once. */
export const reconnectCloseCode = 1012;

/**
 * Whether `error` is the platform's, or wraps it (a query's error names
 * what it failed on as its `cause`): the invocation made all the
 * subrequests it may.
 */
const outOfSubrequests = (error: unknown, depth = 0): boolean =>
  error instanceof Error &&
  depth < 5 &&
  (/too many subrequests/iu.test(error.message) ||
    outOfSubrequests(error.cause, depth + 1));

/** The most tellings a connection's socket holds for it: a few, each a few characters. */
const maxQueuedRechecks = 4096;

/**
 * The ways in the sign-in page offers: the configured providers, less
 * Grasp staff's while the organization keeps them out (staff-access.ts),
 * so staff's own page says so rather than offer a way that is refused.
 * The sign-in itself still checks (auth.ts).
 */
const signInOptions = async (env: Env): Promise<SignInOption[]> => {
  const config = signInConfig(env);
  if (!config) {
    return [];
  }
  const options = signInProviders(env, config).map(({ providerId, label }) => ({
    providerId,
    label,
    staff: providerId === providerIds.staff,
  }));
  return options.some(({ staff }) => staff) && !(await staffAccessOn(env))
    ? options.filter(({ staff }) => !staff)
    : options;
};

/** Who a connection signed in as, and how to read whether they still are. */
export interface ConnectionReading {
  env: Env;
  /**
   * Whose connection it is: a tab's own, or an App frame's, which the
   * person's object keeps apart (person-connections.ts).
   */
  kind: "connection" | "frame";
  connectedAs: Identity;
  /** When the session ends. */
  expiresAt: Date;
  /**
   * Who the session's person is now; `undefined` once it is no longer
   * signed in, or is someone else's.
   */
  read: () => Promise<Identity | undefined>;
}

/** What a connection may do (`connectionAuthority`), and its end. */
export interface ConnectionAuthority {
  /** The connection's check, which every call it carries checks again as it answers. */
  check: SessionCheck;
  /** Aborted as the connection ends: what it follows lets go. */
  closing: AbortSignal;
  /** Aborted as what it may do ends: its session ended or couldn't be read. */
  ending: AbortSignal;
  /** Ends the connection, at once (`serveRpc`). */
  endConnection: () => void;
}

/** Who a browser's connection signed in as, and how to tell they still are. */
interface ConnectionSession {
  env: Env;
  /** Only the cookie of the upgrade request. */
  headers: Headers;
  connectedAs: Identity;
  /** The session the cookie held: the same for as long as the connection is open. */
  sessionId: string;
  /** When that session ends. */
  expiresAt: Date;
}

/** The longest a timer waits in one go (2^31 - 1 ms, about 24.8 days). */
const longestTimerMs = 2_147_483_647;

/**
 * Calls `then` at `at`, however far off: a timer past the longest one
 * waits as long as it may, then again.
 */
const atTime = (at: number, then: () => void): { stop: () => void } => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    const left = at - Date.now();
    timer =
      left > longestTimerMs
        ? setTimeout(arm, longestTimerMs)
        : setTimeout(then, Math.max(0, left));
  };
  arm();
  return {
    stop: () => {
      clearTimeout(timer);
    },
  };
};

/** The pauses before trying to open a connection's socket to the person's object again. */
const personSocketRetryMs = [1000, 2000, 5000, 15_000, 30_000] as const;

/**
 * What one signed-in connection may do, and its end: a browser's
 * (`sessionApi`) or an App's frame's at the App's own address
 * (app-frame-rpc.ts), each reading its session its own way (`read`). Its
 * check is the one place that reads who is behind the connection, and it
 * reads only when asked: by a call, or by a push about to reach the page,
 * once the latest reading is older than `sessionRecheckMs`, shared by
 * every call and push meanwhile.
 * An idle connection reads nothing. Once the session no longer holds
 * (revoked, expired, removed from the organization, staff access off),
 * it refuses and closes the connection. What each call may do (its role,
 * its App) is still checked by the call, against the identity this hands
 * it.
 *
 * Whatever ends the session or changes who they are tells their object
 * (identity-changes.ts), which tells this connection over its socket to
 * the object (person-connections.ts): it reads at once, so a signed-out or
 * removed person's tab closes within about a second, idle or not, and a
 * new role or team holds from the next call. The session's own end needs
 * no telling: a timer closes the connection then. Threat model, and how
 * each is closed:
 *
 * - A telling lost on its way (the object out of reach, the writer gone
 *   after its commit): nothing more reaches the page, call or push,
 *   without a reading at most `sessionRecheckMs` old, as before tellings.
 * - A telling sent before the connection's socket to the object opened (a
 *   revocation just after the upgrade read the session), or while it was
 *   down: every reading taken before the socket opened (again) is dropped
 *   then, so the next call or push reads anew.
 * - The database away for a moment: the reading fails, which refuses the
 *   call or holds the push, and is read again at the next; it never
 *   counts as signed out, and never lets anything through unread.
 * - A telling forged, late or twice: it only makes the connection read;
 *   its own session decides.
 */
export const connectionAuthority = (
  { env, kind, connectedAs, expiresAt, read }: ConnectionReading,
  server: WebSocket
): ConnectionAuthority => {
  /**
   * Whether the socket is open and belongs to the request running now. A
   * timer runs in the request that set it, but a clock something else
   * drives (a faked one, moved on inside another Durable Object's request)
   * can run it in another's, where workerd refuses even a look at the
   * socket: that request leaves the socket alone. Only closing the socket
   * waits on it; ending the connection or what it may do never does
   * (`endConnection`, `endAuthority`).
   */
  const openHere = (): boolean => {
    try {
      return server.readyState === WebSocket.OPEN;
    } catch {
      return false;
    }
  };
  // The connection's end: what it follows lets go, and it starts following
  // nothing more (drafts-rpc.ts, chats-rpc.ts).
  const closing = new AbortController();
  // The end of what it may do: no area is handed out for it any more
  // (session-rpc.ts), and no check passes (`check` below).
  const ending = new AbortController();
  /**
   * Ends the connection, at once, however it ends: the page closing it
   * (its close and error), Cap'n Web aborting it (an abort the page sent,
   * a message too large), serveRpc ending it (the invocation out of
   * subrequests), whatever state the socket is in, so a socket left
   * closing never keeps a follow. What a call already made on it writes
   * commits, its answer going nowhere, as when it dropped mid-call: the
   * person behind it still is (`endAuthority` is for when they no longer
   * are).
   */
  const endConnection = (): void => {
    // `check` forgets its reading as this aborts (below).
    closing.abort();
  };
  /**
   * Ends what the connection may do, at once: its session ended (`close`,
   * a reading that finds it gone) or can't be read (`verify`), whatever
   * state the socket is in. Nothing more is handed out for it, no check
   * passes, a call still waiting is refused, and the connection ends.
   */
  const endAuthority = (): void => {
    ending.abort();
    endConnection();
  };
  /**
   * Closes the connection as its session ended: as run out once its time
   * has come, whichever way it was found (the timer below, or a reading
   * that finds it gone), and as ended before its time otherwise. Its time
   * is core's own clock against the session's own end, so no skew.
   */
  const close = (): void => {
    endAuthority();
    if (!openHere()) {
      return;
    }
    if (Date.now() >= expiresAt.getTime()) {
      server.close(sessionExpiredCloseCode, "Session expired");
    } else {
      server.close(sessionEndedCloseCode, "Session ended");
    }
  };
  /**
   * The last reading made after the connection ended, handed out again by
   * a later reading that finds the same: `check` answers the same object
   * for as long as one reading holds (query-subscriptions.ts `LiveReads`),
   * which a push's gate compares to see whether a newer reading changed
   * anything; a new object each time would have it pass the gate again
   * without end.
   */
  let afterEnd: Identity | undefined;
  const check = recheckedEvery(
    sessionRecheckMs,
    async (): Promise<Identity> => {
      // Nothing passes once what the connection may do ended
      // (`endAuthority`), nor is a reading kept for it: a call or a watch
      // already on its way reads here and is refused.
      if (ending.signal.aborted) {
        throw authErrors.create("auth.unauthenticated");
      }
      const identity = await read();
      if (ending.signal.aborted) {
        throw authErrors.create("auth.unauthenticated");
      }
      if (identity?.userId !== connectedAs.userId) {
        // Ended at once; the socket closed after the refusal is on its way
        // to the client.
        endAuthority();
        setTimeout(close, 0);
        throw authErrors.create("auth.unauthenticated");
      }
      // A reading made as or after the connection ended answers the call
      // that asked, and is kept for no other: nothing would tell this one
      // of the session's end.
      if (closing.signal.aborted) {
        check.forget();
        if (
          afterEnd !== undefined &&
          canonicalJson({ ...afterEnd }) === canonicalJson({ ...identity })
        ) {
          return afterEnd;
        }
        afterEnd = identity;
      }
      return identity;
    }
  );
  // With the connection gone, nothing tells it of its session's end any
  // more (its timer and the person's socket stop): every later reading is
  // made afresh (`check` keeps none from here on). An abort runs its
  // listeners at once, before `endConnection` returns.
  closing.signal.addEventListener("abort", () => {
    check.forget();
  });
  /**
   * Reads the session again, told to (person-connections.ts): closes the
   * connection if it ended. Tellings that come together share readings
   * (`coalesced`), so a person whose many sessions end at once costs each
   * of their connections two readings at most, not one per session ended.
   */
  const readNow = coalesced(async (): Promise<void> => {
    // Ended meanwhile (a reading queued behind the one that ended it):
    // nobody is left to read for.
    if (ending.signal.aborted) {
      return;
    }
    check.forget();
    try {
      await check();
    } catch {
      // An ended session has closed the connection; a reading that failed
      // is made again at the next call or push.
    }
  });
  /**
   * Checks the session again as a call answers (call-context.ts): a call
   * that ran past its reading's window never answers someone whose session
   * ended meanwhile. Only its answer is withheld: what it wrote has
   * committed. A reading that can't be made then (the database away
   * a moment) closes the connection as unverified, and the answer goes
   * nowhere: of the calls on their way when the connection dropped, the
   * page makes again only those safe twice, a read or a change keyed to be
   * taken once (core-connection.ts `repeatable`), so a write the call made
   * is never repeated by a retry, and the page, connected again, reads what
   * it wrote. Answering it an error instead would invite that retry.
   */
  const verify = async (): Promise<void> => {
    try {
      await check();
    } catch (error) {
      if (!isExpectedError(error)) {
        endAuthority();
        if (openHere()) {
          server.close(sessionUnverifiedCloseCode, "Session unverified");
        }
      }
      throw error;
    }
  };
  /** The connection's check, which every call it carries checks again as it answers. */
  const callCheck: SessionCheck = Object.assign(
    async (): Promise<Identity> => {
      checkedInCall(verify);
      return await check();
    },
    { forget: check.forget }
  );
  let closed = false;
  // The session's own end, which nothing tells.
  const expiry = atTime(expiresAt.getTime(), close);
  let following: Disposable | undefined;
  /**
   * Opens the socket to the person's object that tells this connection to
   * read its session again (person-connections.ts), trying again while it
   * can't, for as long as the connection is open.
   */
  const follow = async (): Promise<void> => {
    for (let attempt = 0; ; attempt += 1) {
      if (closed || ending.signal.aborted) {
        return;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        const followed = await followObject({
          open: async () =>
            await workspace(env, personalWorkspaceId(connectedAs.userId)).fetch(
              `https://person/${kind}`,
              {
                headers: { Upgrade: "websocket" },
              }
            ),
          parse: (frame) => recheckFrameSchema.parse(frame),
          deliver: () => {
            readNow();
          },
          maxQueued: maxQueuedRechecks,
          // A telling may have come before the socket was there: whatever
          // was read until now is read again when it is next needed.
          opened: () => {
            check.forget();
          },
          ended: (code) => {
            // Let go of for good: past the object's bound (the person has
            // more connections than it keeps), or a fault. The connection
            // goes on without the telling's speed, its calls and pushes
            // still gated on a fresh reading. Connecting again would only
            // push out the person's next oldest, which would do the same.
            log.warn("rpc.person_socket_ended", { code });
          },
          logged: { purpose: "connection" },
        });
        if (closed || ending.signal.aborted) {
          followed[Symbol.dispose]();
          return;
        }
        following = followed;
        return;
      } catch (error) {
        // Meanwhile its calls and pushes still read the session before
        // they go; only the telling's speed is missing.
        log.warn("rpc.person_unfollowed", { attempt, ...errorFields(error) });
      }
      // oxlint-disable-next-line no-await-in-loop -- waiting longer each time
      await scheduler.wait(
        personSocketRetryMs[
          Math.min(attempt, personSocketRetryMs.length - 1)
        ] ?? 0
      );
    }
  };
  void follow();
  const end = (): void => {
    closed = true;
    expiry.stop();
    following?.[Symbol.dispose]();
    endConnection();
  };
  server.addEventListener("close", end);
  server.addEventListener("error", end);
  return {
    check: callCheck,
    closing: closing.signal,
    ending: ending.signal,
    endConnection,
  };
};

/**
 * The signed-in API of a browser's connection (`/rpc`), as its session's
 * authority decides (`connectionAuthority`), its session read from the
 * upgrade's cookie each time.
 */
const sessionApi = async (
  { env, headers, connectedAs, sessionId, expiresAt }: ConnectionSession,
  server: WebSocket
): Promise<{ session: SessionRpc; endConnection: () => void }> => {
  // What a session reaches loads only for a connection signed in, not for
  // the sign-in page's; first, so that what follows sets up at once, before
  // the socket can close or the session end.
  const { SessionRpc } = await import("./session-rpc.ts");
  const { check, closing, ending, endConnection } = connectionAuthority(
    {
      env,
      kind: "connection",
      connectedAs,
      expiresAt,
      // A guest's too: each namespace answers them as nobody but for
      // what guest-access.ts opens to them (session-rpc.ts). Whose it
      // was is known, so their membership is read beside the session.
      read: async () => {
        const session = await connectionSession(
          env,
          headers,
          connectedAs.userId
        );
        return session?.person;
      },
    },
    server
  );
  return {
    session: new SessionRpc(env, check, sessionId, closing, ending),
    endConnection,
  };
};

/**
 * What a browser's connection over `server` reaches, and what it may hold:
 * signed in as the session `headers` carry (only the upgrade request's
 * cookie), if it holds one, which is read once. Every target the browser
 * can reach from here extends `CoreRpcTarget` (test/rpc-targets.test.ts
 * walks them all).
 */
const browserConnection = async (
  env: Env,
  headers: Headers,
  server: WebSocket
): Promise<{
  api: CoreRpc;
  accounting: RpcAccountingLimits;
  endConnection: (() => void) | undefined;
}> => {
  // No cookie, no session to read: the sign-in page's connection reads
  // none, nor loads what reading one takes (auth/auth.ts, its SSO plugin).
  const found = headers.has("cookie")
    ? await readSession(env, headers)
    : undefined;
  const signedIn =
    found === undefined
      ? undefined
      : await sessionNow(env, found, {
          guests: true,
          member: await memberOf(env, found.read.userId),
        });
  const opened = signedIn
    ? await sessionApi(
        {
          env,
          headers,
          connectedAs: signedIn.person,
          sessionId: signedIn.sessionId,
          expiresAt: signedIn.expiresAt,
        },
        server
      )
    : undefined;
  // No member's: as much as an interview takes for a session of anyone
  // but staff (for their interview alone, or an account no member's), or
  // anyone where a link's secret alone opens one; otherwise little.
  let accounting = signedOutRpcAccounting;
  if (opened !== undefined) {
    accounting = coreRpcAccounting;
  } else if (
    (found !== undefined && !found.read.staff) ||
    linkOpenEnabled(env)
  ) {
    accounting = interviewRpcAccounting;
  }
  return {
    api: new CoreRpc(env, headers, await signInOptions(env), opened?.session),
    accounting,
    // A connection signed out follows nothing, and reads no session.
    endConnection: opened?.endConnection,
  };
};

export const browserApi = async (
  env: Env,
  headers: Headers,
  server: WebSocket
): Promise<CoreRpc> => {
  const { api } = await browserConnection(env, headers, server);
  return api;
};

/**
 * Serves `api` over the accepted socket `server` with Cap'n Web, for a
 * browser's connection (`/rpc`). What a browser sends is untrusted, a page's calls
 * among it, and it may be reachable before anyone signed in: bound it
 * before Cap'n Web expands it. The accountant wraps the transport: it
 * refuses a message longer than `browserMessageSize` or of too many nodes
 * before parsing it, parses it once and hands the value to Cap'n Web
 * (which then checks no size of its own, only depth and digits), and ends
 * the connection once what the messages copy or hold would outgrow one
 * message's budget or the connection's (`accounting`). What a value held
 * by a target gets is bounded again where it lands (rpc-target.ts), and a
 * page's call to its bytes (pages-rpc.ts). Every connection of the
 * isolate together holds no more than `isolateRpcHeld`.
 */
export const serveRpc = (
  server: WebSocket,
  api: InstanceType<typeof CoreRpcTarget>,
  accounting: RpcAccountingLimits,
  requestId: string,
  /**
   * Ends the connection (`sessionApi`), called before it ends here; none
   * for a connection signed out, which follows nothing.
   */
  endConnection?: () => void
): void => {
  // Cap'n Web also passes the reason a session ended through onSendError.
  // A connection's end is how sessions normally end, so that isn't logged
  // there: here, once, with how it ended and how long it was open, which
  // say who ended it. Not a close's reason, which is the closer's own text.
  // A socket that drops (the tab killed, its network gone) fires `error`,
  // and maybe never `close`: whichever comes first ends the connection.
  // Cap'n Web then ends the session with "WebSocket connection failed.",
  // and a call that answers after that fails to go out with "owned
  // payload shouldn't contain raw RpcTargets" once its answer holds a
  // target or a function, as the session let go of it. Neither is a
  // failure of the call, and nobody is left to answer. Both reach
  // onSendError after the event, never during it: Cap'n Web's own `error`
  // listener only rejects the read it is waiting on, and the session ends
  // in that rejection's callback, by when the connection has ended here.
  let open = true;
  const openedAt = Date.now();
  const ended = (how: Record<string, string | number>): void => {
    if (!open) {
      return;
    }
    open = false;
    log.info("rpc.closed", {
      connectionRequestId: requestId,
      ...how,
      ageMs: Date.now() - openedAt,
    });
  };
  server.addEventListener("error", () => {
    ended({ ended: "failed" });
  });
  server.addEventListener("close", ({ code, wasClean }) => {
    ended({ ended: "closed", code, wasClean: String(wasClean) });
  });
  // Cap'n Web aborts the session through the transport, for an abort the
  // page sent or a message the accountant refused either way: the
  // connection ends first (what it follows), before the socket starts to
  // close.
  const socket = new WebSocketTransport(server);
  const transport = accountedTransport(
    {
      send: (message) => {
        try {
          socket.send(message);
        } catch (error) {
          endConnection?.();
          throw error;
        }
      },
      receive: async () => await socket.receive(),
      abort: (reason) => {
        endConnection?.();
        socket.abort(reason);
      },
    },
    accounting,
    () => requestErrors.create("request.too_expensive"),
    isolateRpcHeld
  );
  // The session runs itself from its read loop; the socket and the
  // transport keep it reachable for as long as the connection is open.
  const _connection = new RpcSession(transport, api, {
    limits: {
      maxDepth: pageLimits.rpc.maxDepth,
      maxBigIntDigits: pageLimits.rpc.maxBigIntDigits,
    },
    onSendError: (error) => {
      // A long-lived connection is one invocation, whose subrequests run
      // out at last (core's limit, admin's upload.ts `workerLimits`):
      // every call after would fail. The connection closes for the page
      // to connect again, a new invocation with its own.
      if (outOfSubrequests(error) && open) {
        endConnection?.();
        server.close(reconnectCloseCode, "Connect again");
      }
      // Every call of the tab goes over this one connection, so each
      // failure gets a request ID of its own for the person to quote, and
      // its log line names the connection's too.
      const failureId = crypto.randomUUID();
      const sent = toClientError(error, failureId);
      if (sent && open) {
        log.error("rpc.failed", {
          requestId: failureId,
          connectionRequestId: requestId,
          ...errorFields(error),
        });
      }
      return sent;
    },
  });
};

/**
 * Opens a Cap'n Web session over WebSocket. The session lives in this
 * stateless Worker invocation for as long as the socket is open, where
 * Cap'n Web means it to end: it keeps its state in memory and has no
 * hibernation (capnweb issue #36), and the objects behind it are reached
 * over Workers RPC and hibernate on their own (socket-watchers.ts). The
 * platform may end such a long invocation at any moment (`loadShed`), so
 * the page connects again and makes again what is safe twice
 * (apps/web core-connection.ts).
 *
 * The session cookie is checked when the connection opens, and again
 * before a call or a push once that reading is a few seconds old, or at
 * once when the person's object says it may have ended (`sessionApi`).
 */
export const rpcResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    const response = errorResponse(
      426,
      requestErrors.create("request.upgrade_required"),
      requestId
    );
    response.headers.set("Upgrade", "websocket");
    return response;
  }
  if (!isOwnOrigin(request, env)) {
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }

  // Only the upgrade's cookie, and none if it is blank: a connection with
  // no cookie reads no session (`browserConnection`).
  const cookie = request.headers.get("Cookie");
  const headers = new Headers(
    cookie === null || cookie.trim() === "" ? {} : { cookie }
  );
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  // A connection that isn't signed in holds little; every connection of the
  // isolate together holds no more than `isolateRpcHeld`.
  const { api, accounting, endConnection } = await browserConnection(
    env,
    headers,
    server
  );
  serveRpc(server, api, accounting, requestId, endConnection);
  return new Response(null, { status: 101, webSocket: client });
};
