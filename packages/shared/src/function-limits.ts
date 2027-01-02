// The bounds and rules of an App's server functions (queries, mutations and
// actions) that both sides check: the SDK where they are declared and
// thrown from, and core's function host, which trusts nothing App code
// sends. Free of dependencies, like store-limits.ts, because the SDK's
// root module can't bring Zod along.

import { platformErrorNamespaces } from "./error-namespaces.ts";
import { platformLimits } from "./platform-limits.ts";

/**
 * The most bytes of one function's arguments, as UTF-8 JSON: the public
 * function input limit of spec 18.1, checked on the input as sent, before
 * it is validated, for a call from a page, an agent, a workflow or
 * another of the App's functions alike. A store's own bound on one
 * transaction (`commitMaxInputBytes`) is larger and separate.
 */
export const functionArgsMaxBytes = platformLimits.functionArgsBytes;

/**
 * The most bytes of one call's request as a page or agent sends it, as
 * UTF-8 JSON: the input's own bound and room for the reference and options
 * around it. Every transport reads no more than this before parsing.
 */
export const functionRequestMaxBytes = functionArgsMaxBytes + 4 * 1024;

/**
 * The most bytes of what one function returns, as UTF-8 JSON: the public
 * function output limit of spec 18.1, for a query, a mutation or an
 * action, whoever called it, and an App's export answering another App.
 * Larger data is paginated. It fits a workflow step's result, and leaves
 * a mutation's commit room for its writes (`stagedMaxBytes`).
 */
export const functionResultMaxBytes = platformLimits.functionResultBytes;

/**
 * The most times one caller's call reads the store, the function it named
 * and every function nested in it together: reads past it are refused
 * (`function.read_limit`). One invocation alone reaches its host calls
 * first (`platformLimits.invocationHostCalls`, 100); this bounds what its
 * nested calls read with it. Longer work pages, or is a workflow's.
 */
export const invocationMaxReads = 256;

/**
 * The most bytes of staged writes one mutation's reads may send the store
 * in all, as UTF-8 JSON: each read of a mutation that staged writes sends
 * them, and the store applies them, so this bounds what one call can make
 * the store do (`function.read_limit` past it).
 */
export const stagedReadMaxBytes = 16 * 1024 * 1024;

/**
 * The most bytes of a `KnownError`'s details, as UTF-8 JSON (spec 32.6):
 * an error reaches a page, which is held to what it may receive.
 */
export const knownErrorDetailsMaxBytes = 16 * 1024;

/** The most code units of a `KnownError`'s message, which people read. */
export const knownErrorMessageMaxLength = 500;

/** The most code units of a `KnownError`'s code. */
export const knownErrorCodeMaxLength = 100;

/**
 * A `KnownError`'s code: two or more dot-separated lower-case segments,
 * each a letter then letters, digits or underscores, e.g. `note.not_found`.
 */
export const knownErrorCodePattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u;

/**
 * The first segments a domain error code can't have: the platform's
 * error namespaces (error-namespaces.ts, held to the real families by its
 * test). An App that throws `data.conflict` would otherwise pass its own
 * failure off as the store's, and a caller that branches on the code would
 * act on a conflict that never happened.
 */
export const reservedErrorNamespaces: ReadonlySet<string> =
  platformErrorNamespaces;

/**
 * Whether `code` may be a domain error code: the pattern, the length,
 * and none of the platform's namespaces.
 */
export const isKnownErrorCode = (code: unknown): code is string =>
  typeof code === "string" &&
  code.length <= knownErrorCodeMaxLength &&
  knownErrorCodePattern.test(code) &&
  !reservedErrorNamespaces.has(code.slice(0, code.indexOf(".")));

/**
 * A registered path's segment: a letter, then letters, digits or
 * underscores, as a module export is named.
 */
export const functionSegmentPattern = /^[A-Za-z][A-Za-z0-9_]*$/u;

/** The most segments of one registered path, e.g. `notes.create` has 2. */
export const functionPathMaxSegments = 4;

/** The most code units of one registered path, dots included. */
export const functionPathMaxLength = 200;

/** The most functions one App registers, public and internal together. */
export const appMaxFunctions = 256;

/**
 * A permission's alias, as `ctx.connections.<alias>` names it: a letter, then
 * letters, digits or underscores, at most 64 code units. Its source, for a
 * pattern that names an alias within more (`workflows.<alias>`).
 */
export const resourceAliasSource = "[A-Za-z][A-Za-z0-9_]{0,63}";

/** A permission's alias alone (`resourceAliasSource`). */
export const resourceAliasPattern = new RegExp(`^${resourceAliasSource}$`, "u");

// Foreground streaming actions (spec 10.7.6): an action that declares
// `stream` emits bounded progress snapshots while it runs, each complete,
// so a slow reader only ever needs the latest. These bound what one
// invocation holds and sends.

/**
 * The most bytes of one progress snapshot, as UTF-8 JSON: what an
 * function may return (`functionResultMaxBytes`), since a snapshot is
 * delivered to a page as an answer is.
 */
export const streamProgressMaxBytes = functionResultMaxBytes;

/**
 * The most snapshots one invocation emits: past it, `ctx.emit` is refused
 * (`function.emit_limit`). The host keeps only the latest, so this bounds
 * the work of validating them, never what is held.
 */
export const streamMaxEmits = 1000;

/**
 * How long a running stream waits, once no page follows it, before the
 * host asks it to stop: long enough to reconnect, never long enough to
 * turn it into background work.
 */
export const streamIdleCancelMs = 10_000;

/**
 * How long a finished stream's terminal receipt (its result, and the last
 * progress) is kept for a page that lost its connection to read again.
 */
export const streamRetentionMs = 15 * 60_000;

/**
 * How long a stream's tombstone is kept after its receipt: a key reused
 * within it is refused as expired (`submission.expired`). Past it nothing
 * of the invocation is left, so the same key starts a fresh run, external
 * effects included. That is what 10.7.1 promises of every key: it
 * deduplicates only while evidence of it is kept. The session client
 * makes a fresh random key for every call and reuses one only to
 * recover a call still within its receipt; a caller that passes its own
 * key for long-lived business intent needs a durable business record
 * instead.
 */
export const streamTombstoneMs = 24 * 60 * 60_000;

/**
 * The most streaming actions one person runs at once in one App, beyond
 * which a start is refused (`function.stream_limit`). A page follows
 * one or two at a time (a draft, an export); each holds a sandbox run for
 * up to a server invocation's wall time (60 s) and an object with its
 * receipt, so four leaves room for a page and a second tab while a
 * page that starts them in a loop can't hold more of the deployment's
 * sandbox than that. The request rate limit alone would let it hold
 * dozens.
 */
export const streamMaxRunning = 4;

/**
 * The most plain (non-streaming) actions one person runs at once in one
 * App through its invocation objects, beyond which a start is refused
 * (`function.action_limit`). Such a run outlives the request that
 * started it, so its caller can come back for its receipt, and no idle
 * cancel ends it: this, with its deadline, is its only bound. A page
 * and a second tab firing actions from a form, a list's row buttons or a
 * bulk edit stay well within sixteen; a page that fires them in a loop
 * can't hold more of the App's sandbox than that, leaving its other
 * members room (the on-prem sandbox caps sessions per App).
 */
export const actionMaxRunning = 16;

/**
 * How long a call may run that a page or a chat waits on without seeing
 * its progress: a query, a mutation or a plain action. Never the 60 s
 * (`platformLimits.serverInvocationWallMs`) a streaming action, which
 * someone follows, or a workflow's step gets.
 */
export const waitedCallWallMs = 30_000;

/**
 * The most lines kept of what one call of an App's server code writes
 * with `console`, each held to {@link serverLogMaxMessage} characters: the
 * isolate's call runtime keeps no more (the runtime's call-runtime.ts),
 * and core reads no more of what it hands back
 * (apps/functions/release-runner.ts).
 */
export const serverLogMaxLines = 20;

/** The most characters of one line of an App's server code's `console`. */
export const serverLogMaxMessage = 2000;

/** The levels of a line an App's server code writes with `console`. */
export const serverLogLevels = [
  "debug",
  "info",
  "log",
  "warn",
  "error",
] as const;
