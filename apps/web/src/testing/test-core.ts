import type { CoreApi } from "@grasp-os/shared/rpc";
import type { RpcStub } from "capnweb";

import { CoreConnection, onceMoreIfDropped } from "../core/core-connection.ts";
import type { Repeat } from "../core/core-connection.ts";
import { CoreDroppedError } from "../core/core-dropped-error.ts";

// One stand-in for core's API as the tab's connection reaches it
// (core/core-connection.ts), for every test that runs a `CoreConnection` on a
// fake core: it has each method the connection itself calls, so a test
// that only means to fake what a page reads never leaves one out, and a
// method the connection comes to call is added here, once, for them all.

/** What the tab's connection calls on core's API itself, never a page. */
interface CoreStandIn {
  /** Signs the connection in: what a test fakes a page's reads on. */
  authenticate: () => Promise<unknown>;
  /** Whether the socket still answers (`CoreConnection`'s probe and status). */
  ping: () => Promise<string>;
  /** How people sign in here (`askCoreStatus`). */
  signInOptions: () => Promise<unknown[]>;
  /** Whether a guest signs in here with a code sent by email (`askCoreStatus`). */
  guestSignIn: () => Promise<boolean>;
  /**
   * The frontend build core serves, asked as each connection opens
   * (core/newer-build.ts).
   */
  frontendBuild: () => Promise<string | null>;
  /**
   * Hears the socket break, with the error every call on it then fails
   * with, as Cap'n Web tells it.
   */
  onRpcBroken: (onBroken: (error: unknown) => void) => void;
  [Symbol.dispose]: () => void;
}

/** What `value` holds at `key`, if it holds anything. */
const memberOf = (value: unknown, key: PropertyKey): unknown => {
  if (
    (typeof value !== "object" && typeof value !== "function") ||
    value === null
  ) {
    return undefined;
  }
  const member: unknown = Reflect.get(value, key);
  return member;
};

/** Calls what `value` holds at `path` with `args`, on what holds it. */
const callAt = (
  value: unknown,
  path: readonly PropertyKey[],
  args: unknown[]
): unknown => {
  let owner = value;
  for (const key of path.slice(0, -1)) {
    owner = memberOf(owner, key);
  }
  const method = memberOf(owner, path.at(-1) ?? "");
  if (typeof method !== "function") {
    throw new TypeError(`No ${path.map(String).join(".")} here.`);
  }
  const result: unknown = Reflect.apply(method, owner, args);
  return result;
};

/**
 * `answer`, taking a call on what it will be at once, as Cap'n Web's
 * result does: the call is made once `answer` is there, on what it holds
 * at the call's path (such as `onboarding.behind`). One `answer` fails is
 * failed with that.
 */
// Not async: an async function hands back a promise of its own, which
// takes no call on what it will be.
// oxlint-disable-next-line typescript/promise-function-async -- see above
const pipelined = (answer: Promise<unknown>): Promise<unknown> => {
  const member = (path: readonly PropertyKey[]): unknown =>
    new Proxy(
      () => {
        // Only a call made on it counts.
      },
      {
        get: (_target, key) => member([...path, key]),
        apply: async (_target, _this, args: unknown[]) =>
          callAt(await answer, path, args),
      }
    );
  return new Proxy(answer, {
    get: (target, key) => {
      if (key === "then") {
        return target.then.bind(target);
      }
      if (key === "catch") {
        return target.catch.bind(target);
      }
      return member([key]);
    },
  });
};

/**
 * Core's API on a fake core: `authenticate` as the test has it, its result
 * taking a call at once as Cap'n Web's does (`pipelined`), and the rest as
 * a socket that answers and never breaks, unless `parts` says otherwise.
 * The stand-in itself is returned too, for a test that changes it as it
 * runs.
 */
export const coreStandIn = (
  parts: Pick<CoreStandIn, "authenticate"> & Partial<CoreStandIn>
): { api: RpcStub<CoreApi>; standIn: CoreStandIn } => {
  const standIn: CoreStandIn = {
    ping: async () => await Promise.resolve("pong"),
    signInOptions: async () => await Promise.resolve([]),
    guestSignIn: async () => await Promise.resolve(true),
    frontendBuild: async () => await Promise.resolve(null),
    onRpcBroken: () => {
      // This one never breaks.
    },
    [Symbol.dispose]: () => {
      // Nothing to let go of.
    },
    ...parts,
    // oxlint-disable-next-line typescript/promise-function-async -- `pipelined`'s own promise
    authenticate: () => pipelined(parts.authenticate()),
  };
  // SAFETY: the connection reaches only what `CoreStandIn` names, which
  // this has; a page reaches only what the test's `authenticate` gives.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  return { api: standIn as unknown as RpcStub<CoreApi>, standIn };
};

/**
 * `withSession` on a fake core's `session`, as the tab's connection keeps
 * it (core/core-connection.ts, tried there over real sockets): a call whose
 * connection dropped fails with `CoreDroppedError`, what a test scripts
 * for a drop (`droppedUnder`), and one safe twice is made once more.
 */
export const withSessionOn =
  <S>(session: S) =>
  async <T>(
    run: (session: S) => Promise<T>,
    _signal?: AbortSignal,
    repeat: Repeat = {}
  ): Promise<T> =>
    await onceMoreIfDropped(async () => await run(session), repeat);

/** What a fake core's call fails with as its connection drops under it. */
export const droppedUnder = (): CoreDroppedError =>
  new CoreDroppedError(new Error("Peer closed WebSocket: 1006"));

/**
 * The tab's connection (`CoreConnection`, as the page has it) to a fake
 * core whose signed-in API is `session`: whoever signs in is "one", the
 * socket never breaks and the tab stays in front.
 */
export const tabOn = (session: object): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve({
            whoami: async () => await Promise.resolve({ userId: "one" }),
            ...session,
          }),
      }).api,
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => 0, visible: () => true },
  });
