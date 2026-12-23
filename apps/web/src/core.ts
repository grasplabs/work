import { internalErrors } from "@grasp-os/shared/errors";
import type { CoreApi } from "@grasp-os/shared/rpc";
import { accountPickerPrompt } from "@grasp-os/shared/sign-in";
import { t } from "@lingui/core/macro";
import { newWebSocketRpcSession } from "capnweb";
import type { RpcStub } from "capnweb";

/** The close code core ends a connection with once its session ended before its time (core's rpc.ts). */
export const sessionEndedCloseCode = 4401;

/** The close code core ends a connection with once its session ran its length (core's rpc.ts). */
export const sessionExpiredCloseCode = 4410;

/** How each connection closed, once it has: its close code. */
const closeCodes = new WeakMap<RpcStub<CoreApi>, { code?: number }>();

/**
 * How core ended `api`'s connection as its session ended, if it did:
 * `signed-out` before its time (signed out, revoked, removed), `expired`
 * once it ran its length. Never connected again: the page ends.
 */
export const sessionEndOf = (
  api: RpcStub<CoreApi>
): "signed-out" | "expired" | undefined => {
  const code = closeCodes.get(api)?.code;
  if (code === sessionEndedCloseCode) {
    return "signed-out";
  }
  return code === sessionExpiredCloseCode ? "expired" : undefined;
};

/**
 * The socket index.html's head opened to core (theme.js), once: while it
 * may still open or is open, and core said nothing on it yet, so nothing
 * it said goes unheard. Any other is closed and let go of. Taken, the
 * head's listener and its timer, which closes a socket nobody takes, stop.
 */
const takeEarlySocket = (): WebSocket | undefined => {
  const early: unknown = Reflect.get(globalThis, "__graspCoreSocket");
  Reflect.deleteProperty(globalThis, "__graspCoreSocket");
  if (
    typeof early !== "object" ||
    early === null ||
    !("socket" in early) ||
    !(early.socket instanceof WebSocket)
  ) {
    return undefined;
  }
  const { socket } = early;
  if ("taken" in early && early.taken instanceof AbortController) {
    early.taken.abort();
  }
  const usable =
    !("heard" in early && early.heard === true) &&
    (socket.readyState === WebSocket.CONNECTING ||
      socket.readyState === WebSocket.OPEN);
  if (!usable) {
    socket.close();
    return undefined;
  }
  return socket;
};

/**
 * Opens a Cap'n Web session with core, on the origin this page came from:
 * the first over the socket the page's head opened (`takeEarlySocket`),
 * so its round trip is behind it, any other over a socket of its own. The
 * browser sends the session cookie with it, which says who the connection
 * is for as long as it lasts. How it closes is kept (`sessionEndOf`).
 */
export const connectCore = (): RpcStub<CoreApi> => {
  const url = new URL("/rpc", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = takeEarlySocket() ?? new WebSocket(url.href);
  // Heard before Cap'n Web hears the close, so the code is known by the
  // time the connection says it broke.
  const closed: { code?: number } = {};
  socket.addEventListener("close", ({ code }) => {
    closed.code = code;
  });
  const api = newWebSocketRpcSession<CoreApi>(socket);
  closeCodes.set(api, closed);
  return api;
};

/** How long a read from core may take before the page gives up on it. */
export const timeoutMs = 5000;

/** What the page says when core can't be reached, in the page's language. */
const unreachable = (): string =>
  t`Grasp can't be reached right now. Try again in a moment.`;

/** What the page says when a call went out and no answer came in time. */
const slow = (): string =>
  t`Grasp is taking longer than usual. Try again in a moment.`;

/**
 * Core didn't answer in time: no connection to it came in time, out of
 * reach; or, `asked`, the call went out on a connection that looked open
 * and no answer came (core-connection.ts `readWithin` tells them apart),
 * which is said as core being slow: most likely, though a socket that died
 * without saying so looks the same until the heartbeat lets it go. Not a
 * refusal either way. Its message is what the person reads.
 */
export class CoreTimeoutError extends Error {
  readonly ms: number;
  readonly asked: boolean;

  constructor(ms: number, { asked = false }: { asked?: boolean } = {}) {
    super(asked ? slow() : unreachable());
    this.ms = ms;
    this.asked = asked;
    this.name = "CoreTimeoutError";
  }
}

/**
 * Rejects with a `CoreTimeoutError` when `promise` hasn't settled within
 * `ms`, a few seconds unless given.
 */
export const withTimeout = async <T>(
  promise: Promise<T>,
  ms = timeoutMs
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new CoreTimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * A signal that gives up after `ms` (a few seconds unless given), with a
 * `CoreTimeoutError`.
 */
export const deadline = (ms = timeoutMs): AbortSignal => {
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort(new CoreTimeoutError(ms));
  }, ms);
  return controller.signal;
};

/**
 * `promise`, unless `signal` gives up first: then rejects with the
 * signal's reason. What `promise` stands for goes on either way.
 */
export const unlessAborted = async <T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> => {
  const aborted = Promise.withResolvers<never>();
  const abort = (): void => {
    aborted.reject(signal.reason);
  };
  if (signal.aborted) {
    abort();
  } else {
    signal.addEventListener("abort", abort, { once: true });
  }
  try {
    // Raced even when it gave up already: `promise` is under way by then,
    // and if it fails as well, that is heard here.
    return await Promise.race([aborted.promise, promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

/** Resolves after `ms`, or as soon as `signal` aborts. */
export const wait = async (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted === true) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<null>();
  const timer = setTimeout(() => {
    resolve(null);
  }, ms);
  const over = (): void => {
    clearTimeout(timer);
    resolve(null);
  };
  signal?.addEventListener("abort", over, { once: true });
  try {
    await promise;
  } finally {
    signal?.removeEventListener("abort", over);
  }
};

/** The ceiling of the pause before connecting again, at first and at most. */
const reconnectCeilingMs = { first: 1000, most: 30_000 } as const;

/**
 * How long to wait before reconnect attempt `attempt` (0 for the first
 * after a drop): anything up to a ceiling that doubles from 1 s to 30 s
 * (spec 11.4, full jitter), so tabs that lost core together, as when it
 * restarts, don't all come back at the same moment.
 */
export const reconnectDelay = (attempt: number): number =>
  Math.random() *
  Math.min(reconnectCeilingMs.most, reconnectCeilingMs.first * 2 ** attempt);

/**
 * Whether `error` is a connection to core that failed or broke, not an
 * answer from core: it has no string `code`. A socket that drops rejects
 * what was on its way with its own words ("Peer closed WebSocket: 0"),
 * which are nobody's to read; everything core says carries a code.
 */
export const isConnectionFailure = (error: unknown): boolean => {
  const coded =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string";
  return !coded;
};

/**
 * Whether `error` may pass when core is asked again: core out of reach or
 * failing, never a refusal it meant. Told by the error's shape alone, so a
 * code from a family this chunk hasn't loaded still counts as an answer.
 * A connection that failed or broke rejects with an error that has no
 * string `code` (a browser sees a refused upgrade, even a 500, only as a
 * closed socket), and anything core didn't plan for arrives as
 * `internal.unexpected`, such as a busy database. Any other coded error
 * (nobody signed in, not found, forbidden) is core's answer.
 */
export const isTransient = (error: unknown): boolean =>
  internalErrors.codeOf(error) !== undefined || isConnectionFailure(error);

/**
 * Runs `attempt`, and again after each of `delaysMs` for as long as it
 * fails in a way `retries` (`isTransient` unless given) says may pass.
 * Rejects with the last failure once there is no delay left.
 */
export const retrying = async <T>(
  attempt: () => Promise<T>,
  delaysMs: readonly number[],
  retries: (error: unknown) => boolean = isTransient
): Promise<T> => {
  for (const delay of delaysMs) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time
      return await attempt();
    } catch (error) {
      if (!retries(error)) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- backing off between attempts
    await wait(delay);
  }
  return await attempt();
};

/** The signed-in person's API, as a connection hands it out. */
export type Session = Awaited<ReturnType<RpcStub<CoreApi>["authenticate"]>>;

/** Where a sign-in comes back to, and what it asks the IdP for. */
export interface SignInStart {
  /** A path of this site the IdP sends the person back to, signed in. */
  returnTo?: string;
  /** Where a refused sign-in comes back to, with `error=<code>`: `returnTo` unless told. */
  errorTo?: string;
  /**
   * The IdP's account picker (`accountPickerPrompt`): for the attempt
   * after a refused one, so the person can choose another account rather
   * than be signed in again, at once, with the one the IdP's own session
   * holds. A first sign-in asks for nothing.
   */
  pickAccount?: boolean;
}

/**
 * Asks core to start signing in with the IdP `providerId`: core answers
 * with the IdP's address, and the IdP sends the person back to `returnTo`
 * (a path of this site), signed in or with `error=<code>` added to it.
 * Better Auth keeps `returnTo` with the sign-in state until the person is
 * back.
 */
export const signInAddress = async (
  providerId: string,
  { returnTo = "/", errorTo = returnTo, pickAccount = false }: SignInStart = {}
): Promise<string> => {
  const response = await fetch("/api/auth/sign-in/sso", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      providerId,
      callbackURL: returnTo,
      errorCallbackURL: errorTo,
      ...(pickAccount
        ? { additionalParams: { prompt: accountPickerPrompt } }
        : {}),
    }),
  });
  const body: unknown = await response.json();
  if (
    !response.ok ||
    typeof body !== "object" ||
    body === null ||
    !("url" in body) ||
    typeof body.url !== "string"
  ) {
    throw new Error(`Sign-in did not start (${response.status})`);
  }
  return body.url;
};

/** Leaves for the IdP at `address` (from {@link signInAddress}). */
export const leaveToSignIn = (address: string): void => {
  window.location.assign(address);
};
