import { pageLimits } from "@grasp-os/shared/page-limits";
import { rpcArgumentDepth } from "@grasp-os/shared/pages";
import type { RpcAccountingLimits } from "@grasp-os/shared/rpc-accounting";
import { heldPool, rpcCopyNodeBounds } from "@grasp-os/shared/rpc-accounting";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";

import { noteCall } from "../platform/call-context.ts";
import { rpcParamNames } from "./param-names.gen.ts";

/**
 * The longest message a browser's connection to core takes, in UTF-16 code
 * units. The product's own calls share the connection, and a document, an
 * App's files or an upload are long: this fits the largest a browser sends
 * (a 10 MB upload travels as about 13.3 MiB of base64) with headroom. Lower
 * than Cap'n Web's 32 MiB default on purpose: a core isolate has 128 MB, so
 * even one message of nothing but tiny nodes must survive a single
 * JSON.parse (about 59 MB at this size, measured). The references a message
 * pulls in from earlier ones, and its node count, are bounded on top of
 * this (@grasp-os/shared/rpc-accounting, rpc.ts).
 */
export const browserMessageSize = 14 * 1024 * 1024;

/**
 * What a browser's connection to core may spend: the shared node bounds,
 * with core's message size and what its live exports may hold (rpc.ts).
 *
 * `maxSessionBytes` is what the browser's unreleased pushes and unanswered
 * calls may hold at once, as the accountant estimates their heap: room for
 * two or three 10 MB uploads in flight (each about 10.5 MB held, its bytes
 * decoded), and no more. With one message of the largest kind still being
 * parsed on top (its text plus what it parses into, about 50 MB at worst),
 * one connection stays near 90 MB of a 128 MB isolate at the very most.
 */
export const coreRpcAccounting: RpcAccountingLimits = {
  ...rpcCopyNodeBounds,
  maxMessageBytes: browserMessageSize,
  maxSessionBytes: 32 * 1024 * 1024,
};

/**
 * What a connection that isn't signed in may hold: its API is `ping`,
 * `signInOptions`, `guestSignIn`, `frontendBuild`, `authenticate`, which
 * refuses it, and `interview`, whose every call does, so nothing it may
 * legitimately send holds more than a few bytes. Kept small so many such
 * connections, which anyone can open, hold little between them.
 */
export const signedOutRpcAccounting: RpcAccountingLimits = {
  ...rpcCopyNodeBounds,
  maxMessageBytes: 64 * 1024,
  maxSessionBytes: 1024 * 1024,
};

/**
 * What a connection that may open an interview, and no more, may hold: one
 * signed in for an interview alone or by an account no member's
 * (onboarding/interview-rpc.ts). Its largest call is a save of the whole interview:
 * tens of KB for a long one, as a string twice that in the heap. One such
 * save on its way, and no session more than a signed-out one holds.
 */
export const interviewRpcAccounting: RpcAccountingLimits = {
  ...rpcCopyNodeBounds,
  maxMessageBytes: 384 * 1024,
  maxSessionBytes: 1024 * 1024,
};

/**
 * What an App frame's connection (apps/pages/frame-rpc.ts) may spend: what the
 * frame's port to its page may (`pageLimits.rpc`, `pageLimits.rpcHeldBytes`),
 * since a frame's calls are the same calls, now on its own socket. Nothing
 * a frame sends is an upload or a document of Grasp's own.
 */
export const frameRpcAccounting: RpcAccountingLimits = {
  ...rpcCopyNodeBounds,
  maxMessageBytes: pageLimits.rpc.maxMessageSize,
  maxSessionBytes: pageLimits.rpcHeldBytes,
};

/**
 * What every browser connection served by this isolate may hold together.
 * A Worker isolate has 128 MB and may serve many connections at once, which
 * anyone can open, so each connection's own budget isn't enough: four
 * signed-in connections at 32 MiB each would already be past it. The
 * connection whose message takes the total past this one ends; the others
 * go on. 56 MiB leaves room for one message of the largest kind being
 * parsed (about 50 MB at worst) and the isolate's own work.
 */
export const isolateRpcHeld = heldPool(56 * 1024 * 1024);

/**
 * What every target a browser reaches over core's connection (rpc.ts)
 * extends: each call's arguments arrive as deep and as big as one message
 * of the connection may make them, or are refused (`request.too_deep`,
 * `request.too_large`), however many messages built them; and each call
 * runs with itself noted (platform/call-context.ts).
 */
export const CoreRpcTarget = boundedRpcTarget(
  { depth: rpcArgumentDepth, size: browserMessageSize },
  // Each call noted, for what its method asks on its way
  // (audit/staff-audit.ts), with the names its method gives its parameters,
  // generated from their source (generate-rpc-params.ts): the bundle's own are
  // minified.
  { hook: noteCall, params: rpcParamNames }
);
