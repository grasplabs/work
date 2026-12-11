import { isPlainObject } from "./json.ts";
import { platformLimits } from "./platform-limits.ts";
import { valueDepth } from "./value-depth.ts";

// The limits and the frame's start, as the page, core and the frame's own
// runtime all name them. Apart from the rest of what pages share
// (pages.ts), importing only constants (the depth a value may nest, the
// platform's limits): the runtime is loaded into every frame, and carries
// only what it uses.

/**
 * Where the frontend frames an App's pages from, on the App's own address
 * (core's app-hosts.ts): `?code=` its one-time code, `load` and `lang`.
 */
export const pageOpenPath = "/_grasp/open";

/**
 * Where a frame's document, handed its key by Grasp's page, enters its
 * App's address: core sets the frame's cookie there (core's app-hosts.ts).
 */
export const pageEnterPath = "/_grasp/enter";

/**
 * Where a frame's document, once it forgot what the address kept for
 * someone else, finishes entering its App's address: core sets the
 * frame's cookie only there (core's app-hosts.ts).
 */
export const pageEnteredPath = "/_grasp/entered";

/**
 * The WebRTC interfaces that open a peer connection: the one way out of a
 * page's frame its policy doesn't close (core's security-headers.ts).
 * The compiler refuses them in a page (no-peer-connections), and the
 * frame's bootstrap takes them away before the page's code runs (core's
 * frame/bootstrap.ts).
 */
export const pagePeerInterfaces: readonly string[] = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "mozRTCPeerConnection",
  "RTCDataChannel",
  "RTCIceTransport",
  "RTCDtlsTransport",
  "RTCSctpTransport",
];

/**
 * Elements that hold a document of their own, and with it a realm with
 * its own WebRTC and network: refused in a page, as
 * `pagePeerInterfaces` are, by their local names.
 */
export const pageNestedDocuments: readonly string[] = [
  "iframe",
  "frame",
  "object",
  "embed",
  "fencedframe",
  "portal",
];

/** The interfaces of `pageNestedDocuments`, as a browser names them. */
export const pageNestedInterfaces: readonly string[] = [
  "HTMLIFrameElement",
  "HTMLFrameElement",
  "HTMLObjectElement",
  "HTMLEmbedElement",
  "HTMLFencedFrameElement",
  "HTMLPortalElement",
];

/**
 * The sandbox an App's page runs in, as its frame (the frontend's
 * page-frame.tsx) and its document's policy (core's security-headers.ts)
 * both give it: scripts, its own origin (the App's address, apart from
 * Grasp's and every other App's), forms (their `submit` events; the
 * document's policy sends none), and `alert`, `confirm`, `prompt` and
 * printing. No popups and no navigating the top: a page's window opens
 * nothing and sends Grasp's page nowhere. No downloads: the browser
 * saves nothing the page's code starts, whatever it builds or follows;
 * Grasp's page saves for it, on the person's click: the App's files
 * (the frontend's page-saves.ts), and a file the page made itself, which
 * the frame's bootstrap hands it (core's frame/bootstrap.ts).
 */
export const pageSandbox =
  "allow-scripts allow-same-origin allow-forms allow-modals";

/**
 * Where an App's address forgets what it kept in this browser, its cookie
 * and storage, as the page signs the person out (core's app-hosts.ts).
 */
export const pageSignedOutPath = "/_grasp/signed-out";

/**
 * The languages a page's frame may be told the page speaks (its `lang`
 * query): the frontend's own. Its document says it, so the kit's helpers
 * (@grasp-os/app-kit) speak it too; anything else is English.
 */
export const pageLanguages = ["en", "de", "nl", "es", "fr"] as const;

/** One of `pageLanguages`. */
export type PageLanguage = (typeof pageLanguages)[number];

/** `value` as a language a frame speaks, or English. */
export const pageLanguageOf = (value: unknown): PageLanguage =>
  pageLanguages.find((language) => language === value) ?? "en";

/**
 * Where a frame's document, once a data request of its found the frame's
 * cookie gone with the session it named, takes a new one for the person's
 * session now, with a key Grasp's page hands it (core's app-hosts.ts):
 * for the same person only, so nothing the address kept is forgotten.
 */
export const pageRenewPath = "/_grasp/renew";

/**
 * Where a frame's runtime connects to its App's server, on the App's own
 * address (core's app-frame-rpc.ts): one socket per frame, which its
 * calls and live queries go over, with the build its document runs named
 * as it opens (`pageLiveProtocol`).
 */
export const pageLivePath = "/_grasp/live";

/**
 * Where a frame's streaming actions go (core's page-calls.ts), a running
 * App's and a builder's preview of a draft alike, each a request of its
 * own on the App's own address: `POST <path>/<what>`. Every other call
 * of its functions goes over its socket (`pageLivePath`).
 */
export const appFunctionPath = "/_grasp/functions";

/**
 * What a running App's page does with one of its streaming actions
 * (spec 10.7.6), each `POST <appFunctionPath>/<what>` with the call as
 * the body: start it (or join it under the same key), attach to it again
 * after a lost connection without ever starting it, or cancel it. The
 * first two answer its frames, one JSON line each.
 */
export const streamCallActions = ["stream", "attach", "cancel"] as const;

/** One of `streamCallActions`. */
export type StreamCallAction = (typeof streamCallActions)[number];

/** Where a frame reports its page's problems, on the App's own address (core's app-frame-rpc.ts). */
export const pageProblemsPath = "/_grasp/problems";

/**
 * The header that names, on a frame's request of its App's address, the
 * build its document runs: core's mark of it (app-hosts.ts), which only
 * core makes and which names nobody.
 */
export const pageBuildHeader = "x-grasp-build";

/**
 * The subprotocol a frame's socket asks for (`pageLivePath`), which core
 * answers with. A browser sends no header of its own with a socket, so
 * the frame's runtime offers core's mark of its build as a second
 * subprotocol (@grasp-os/runtime's frame-link.ts), which core reads and
 * never answers with. The mark is no secret: it names a build, and
 * nobody (core's app-hosts.ts).
 */
export const pageLiveProtocol = "grasp-frame";

/**
 * The codes core closes a frame's socket with (`pageLivePath`) that its
 * runtime acts on: the session its cookie named ended, before its time or
 * at it (it renews its cookie, then connects again: core's rpc.ts
 * `sessionEndedCloseCode`, `sessionExpiredCloseCode`); its person may not
 * use the App here; at a draft's address, its build is no draft's (a
 * read-only preview, which calls nothing); its person asked the App's
 * pages more than they may (`pageLimits.requests`), each connection
 * counted as one request. The last three are refusals
 * (`frameSocketRefusals`); the first two of them are for good, and the
 * frame never connects again.
 */
export const frameSocketClosed = {
  sessionEnded: 4401,
  sessionExpired: 4410,
  refused: 4403,
  noBuild: 4409,
  rateLimited: 4429,
} as const;

/**
 * The refusal each close of a frame's socket for a refusal stands for
 * (`frameSocketClosed`), by its code: what the same refusal of one of the
 * frame's requests answers (core's app-hosts.ts). Its message is the
 * close's reason.
 */
export const frameSocketRefusals: Readonly<Record<number, string>> = {
  [frameSocketClosed.refused]: "request.forbidden",
  [frameSocketClosed.noBuild]: "app.preview_outdated",
  [frameSocketClosed.rateLimited]: "page.rate_limited",
};

/** Where core serves a page's modules to its frame on the App's address, each by its hash. */
export const pageModulePath = "/_app";

/** Where core serves the kit's files to a page's frame, each by the hash of its bytes. */
export const pageKitPath = "/_kit";

/**
 * The levels Cap'n Web counts around a value a page sends, through its
 * bridge to a page or over a browser's connection to core. Measured
 * with capnweb 0.12.0, which refuses a message once a level's depth
 * reaches `maxDepth`, counting from 0 at the message's expression:
 *
 * - the call's list of arguments is one level;
 * - a navigation's target (`PagesApi.navigate` and `open`'s
 *   `{ route, input }`) is another, so its input `valueDepth` levels deep
 *   ends at depth `valueDepth + 1`.
 *
 * A value passed straight as an argument (a run's input, a decision's
 * answer, a function call's request) has one level around it, and an
 * answer, the message's own expression, none. Arrays and objects count
 * alike. So a value passed straight may be one level deeper than values
 * nest, on purpose: refused where it is checked (no schema nests deeper
 * than `valueDepth`), as bounding each shape apart would take a limit of
 * each call's own. App code in an isolate sends deeper shapes (a write
 * around a record's field) and has a bound of its own:
 * `isolateArgumentDepth` (stores.ts).
 */
const rpcWrapperLevels = 2;

/**
 * How deep a call's argument may be once it arrives, the value it refers
 * to in place (@grasp-os/shared/rpc-target): as deep as one message lets
 * a direct argument be, the call's list of arguments apart, so a call
 * sent whole in one message is never refused for its depth.
 */
export const rpcArgumentDepth = valueDepth + rpcWrapperLevels - 1;

/**
 * Room in one of Cap'n Web's messages for what wraps a value: the message
 * kind, its IDs and the call's path, a few hundred code units at most.
 */
const rpcEnvelopeSize = 4 * 1024;

/**
 * The longest message a frame may send over its port, in UTF-16 code
 * units: a public function's output (the larger of its input and output)
 * and the envelope around it. The largest input fits even as Cap'n Web
 * writes it, each array bracketed twice, which at most doubles its text.
 */
const rpcMessageMaxSize = platformLimits.functionResultBytes + rpcEnvelopeSize;

/**
 * The limits of a page's start and traffic, in one place. They are the
 * product's defaults: nothing an App declares or a frame sends raises
 * them. Each is in the unit it names; a count of characters is never
 * applied as a count of bytes.
 */
export const pageLimits = {
  /** How long each stage of a page's start may take: ready, then mounted. */
  stageMs: platformLimits.pageStageMs,
  /**
   * How long the page waits for core to hand over a page's build before
   * the frame starts: past core's own wait for a build (15 s), so core
   * says why first when it can.
   */
  openMs: 20_000,
  /**
   * How long the page waits for core to open a preview of a chat's draft:
   * its first open may seal the draft's server code as well as build its
   * page, which on staging took about 10 s (November 2026), so one
   * server invocation's wall time and a moment more, for core to say why
   * first (`page.build_slow`). Each write after that comes into the
   * open frame without opening it again.
   */
  previewOpenMs: platformLimits.serverInvocationWallMs + 5000,
  /**
   * The limits on what a frame sends over its port. A message's size is
   * its text's, in UTF-16 code units, held by the accountant on the port
   * (the page's page-bridge.ts); its depth and digits by Cap'n Web. A
   * browser's connection to core takes the depth and the digits too (core's
   * rpc.ts).
   *
   * The depth bounds how far Cap'n Web recurses into each message from
   * an untrusted side, so it is no deeper than a value may nest plus the
   * levels a page's call wraps it in: a value as deep as values may be
   * arrives, one level deeper ends the session. Each level more lets
   * every message recurse once more; what a message holds in all stays
   * bounded by its size.
   *
   * It bounds one message, not the value a call ends up with: a message
   * can refer to what earlier ones sent (Cap'n Web's pipelining), so a
   * value built over several messages can be deeper and bigger. Each
   * target a side calls holds what its methods get to the same depth and
   * size (`rpcArgumentDepth`, @grasp-os/shared/rpc-target).
   */
  rpc: {
    maxDepth: valueDepth + rpcWrapperLevels,
    maxMessageSize: rpcMessageMaxSize,
    maxBigIntDigits: 32,
  },
  /** A server call's arguments, as UTF-8 JSON, in bytes. */
  inputBytes: platformLimits.functionArgsBytes,
  /** A server call's answer, as UTF-8 JSON, in bytes: more is paged. */
  answerBytes: platformLimits.functionResultBytes,
  /**
   * The most characters of where in an App its frame is
   * (`pageHrefSchema`): what the page carries in its own address, as a
   * browser's address bar comfortably holds it.
   */
  hrefLength: 2048,
  /**
   * How often a frame may change its leave guard (spec 10.7.7); changes
   * past it are gathered, the newest passed on once the bucket refills.
   */
  leaveGuards: { burst: 10, perMinute: 60 },
  /**
   * How often a frame's router may move the page's address: past it, the
   * page keeps the address it has until the next move it takes, so a
   * frame can't flood the page's history.
   */
  navigations: { burst: 20, perMinute: 120 },
  /**
   * A person's requests of one App's pages (subscriptions apart): each
   * call, each request of a frame's own at its App's address, and each
   * socket a frame opens there.
   */
  requests: {
    burst: platformLimits.browserRequestBurst,
    perMinute: platformLimits.browserRequestsPerMinute,
  },
  /** The problems kept of what one person's pages of an App report. */
  callerReports: { burst: 20, perMinute: 20 },
  /** The problems kept of what all of an App's pages report. */
  appReports: { burst: 200, perMinute: 200 },
  /** How many different problems an App's error log keeps. */
  keptReports: 100,
  /** The most one problem report may carry, in characters. */
  report: { message: 2000, stack: 8000 },
  /**
   * What a port holds of messages nobody has read yet, in number and in
   * characters together (four of the longest): they are read as they
   * come, so more than this is a side sending faster than it is heard.
   */
  portQueue: { messages: 256, characters: 4 * rpcMessageMaxSize },
  /**
   * What a frame's unreleased pushes and unanswered calls may hold at once,
   * in bytes of heap as the page's accountant estimates them
   * (@grasp-os/shared/rpc-accounting): room for a call with the largest
   * input a page may send (`inputBytes`, at most about 4 MB once parsed
   * into tiny values) and as much again, and no more.
   */
  rpcHeldBytes: 8 * 1024 * 1024,
} as const;

// A page starts in two stages, each bound to this load of the frame and
// each within `pageLimits.stageMs`:
//
// 1. The frame's own document (core's page-frame.ts) says it listens
//    (`pageFrameReady`), with the `load` its address carried.
// 2. The page hands it the page (`pageFrameMessage`); once that has
//    loaded and rendered for the first time, the runtime says so
//    (`pageFrameMounted`), with the same `load`, the hash of the code it
//    was handed and the page's name for this start of the frame.
//
// The page reads either only from its own frame's window, whose origin is
// opaque, and only with the values it made up for this start. That tells
// a page that started from one that didn't, or from another frame's or
// an earlier load's; it says nothing about the page's code, which could
// send `mounted` itself. Nothing is trusted because a frame said so.

/**
 * What the frame posts to the page once it listens for its page:
 * `{ type, load, supported }`, with the `load` its address carried, so the
 * page can tell this load of the frame from an earlier one, and whether
 * the browser can run a page at all.
 */
export const pageFrameReady = "grasp:page-ready";

/**
 * What the page posts the frame to start the page: `{ type, load,
 * artifact, generation, key }`, with two ports (its bridge to the page,
 * the person's acts), or, for a preview's build started for an App's
 * card picture, three (the third that picture's: the web app's
 * page-picture.ts), whose clock then stands at {@link pictureMoment}.
 * The frame's document holds the page's code already (core's
 * page-frame.ts), for the build its address named; it starts only if
 * `artifact` is that build.
 */
export const pageFrameMessage = "grasp:page";

/**
 * Where a card picture's frame stands its clock, so every picture shows
 * the same moment (core's frame/bootstrap.ts).
 */
export const pictureMoment = Date.UTC(2026, 2, 16, 9, 30);

/**
 * What the runtime posts to the page once the page has rendered for the
 * first time: `{ type, load, artifact, generation }`, as it was handed
 * them.
 */
export const pageFrameMounted = "grasp:page-mounted";

/**
 * What the page asks a frame after a `load` of it (a link to a part of the
 * document fires one in WebKit): `{ type, load }`. Only the frame's own
 * document, still the one the page started, answers, with
 * `pageFramePong` and the same `load` (core's page-frame.ts); a frame sent
 * to another document doesn't, and the page stops it.
 */
export const pageFramePing = "grasp:page-ping";

/** The frame's answer to `pageFramePing`: `{ type, load }`. */
export const pageFramePong = "grasp:page-pong";

/**
 * What a frame's runtime tells the page, `{ type, load }`, when its own
 * App's address refused its page's module for want of its cookie: the
 * browser kept none, as one set to block every cookie from other sites
 * does (@grasp-os/runtime's page-runtime.ts). The page then says so.
 */
export const pageFrameNoCookie = "grasp:page-no-cookie";

/**
 * What a frame's document tells the page, `{ type, load }`, when its App's
 * address didn't let it in with the key the page handed it (core's
 * app-hosts.ts): a key past its minute, as in a tab long in the
 * background, a person who may no longer open the App, or a failure. The
 * page stops the frame at once, and the person may try again.
 */
export const pageFrameNotEntered = "grasp:page-not-entered";

/**
 * What an App's address's page that forgets tells the page, once it
 * forgot what the address kept, or held nothing to forget (core's
 * app-hosts.ts).
 */
export const pageFrameForgotten = "grasp:app-forgotten";

/** Past any limit: what a value that can't be measured counts as. */
const unmeasured = Number.POSITIVE_INFINITY;

/** The bytes of `text` as a JSON string, in UTF-8. */
const textBytes = (text: string): number =>
  new TextEncoder().encode(JSON.stringify(text)).byteLength;

/** Whether `value` may hold others: an object, but a date or bytes. */
const isHolder = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !(value instanceof Date) &&
  !(value instanceof Uint8Array);

/** The bytes of a value that holds no other. */
const leafBytes = (value: unknown): number => {
  if (typeof value === "string") {
    return textBytes(value);
  }
  if (typeof value === "bigint") {
    // As its digits, in a string.
    return value.toString().length + 2;
  }
  if (typeof value === "boolean") {
    return String(value).length;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value).length : "null".length;
  }
  if (value === null || value === undefined) {
    return "null".length;
  }
  if (value instanceof Date) {
    return textBytes(new Date(0).toISOString());
  }
  if (value instanceof Uint8Array) {
    // As the base64 it travels as.
    return Math.ceil(value.byteLength / 3) * 4 + 2;
  }
  // A function or a symbol has no measure.
  return unmeasured;
};

/**
 * An error's or a plain object's keys and values, as they travel; for
 * anything else, `undefined`.
 */
const entriesOf = (value: object): [string, unknown][] | undefined => {
  if (value instanceof Error) {
    // An error travels with its name, message and stack, which JSON
    // itself would leave out, and with whatever else was put on it.
    return [
      ["name", value.name],
      ["message", value.message],
      ["stack", value.stack],
      ...Object.entries(value),
    ];
  }
  return isPlainObject(value) ? Object.entries(value) : undefined;
};

/**
 * What an array, an error or a plain object holds, as its members are
 * written: an array's elements, or an object's keys and values; for
 * anything else, `undefined`.
 */
const membersOf = (
  value: object
): { keys: string[] | undefined; held: unknown[] } | undefined => {
  if (Array.isArray(value)) {
    return { keys: undefined, held: value };
  }
  const entries = entriesOf(value);
  if (entries === undefined) {
    return undefined;
  }
  // As JSON, a member with no value isn't written.
  const written = entries.filter(([, held]) => held !== undefined);
  return {
    keys: written.map(([key]) => key),
    held: written.map(([, held]) => held),
  };
};

/**
 * The bytes a holder adds around its members: brackets, commas, and an
 * object's keys with their colons.
 */
const holderBytes = (members: {
  keys: string[] | undefined;
  held: unknown[];
}): number => {
  const commas = Math.max(0, members.held.length - 1);
  const keys =
    members.keys?.reduce((sum, key) => sum + textBytes(key) + 1, 0) ?? 0;
  return 2 + commas + keys;
};

/** A step of the walk: measure a value, or leave a holder. */
type Step = { value: unknown } | { left: object };

/**
 * How many bytes `value` takes as UTF-8 JSON, or past any limit once that
 * is more than `limit`: the limit a call's arguments and answer are held
 * to, so it must never come out smaller than what travels. It reads the
 * value itself, calling nothing on it but the getters of a plain object.
 * Bytes count as their base64, a big integer as its digits, an error as
 * its name, message and stack. Anything it has no measure for is past any
 * limit: a map, a set, a buffer, an instance of a class, a function, or a
 * value that holds itself.
 *
 * It walks with a stack of its own, so a value nested however deep can't
 * exhaust the call stack, and stops once past `limit`, so a value held
 * many times over (as each is written out) costs no more than the limit.
 */
export const jsonBytes = (value: unknown, limit: number): number => {
  const steps: Step[] = [{ value }];
  // The holders the walk is inside of: one it meets again has no end.
  const holders = new Set<object>();
  let bytes = 0;
  while (steps.length > 0) {
    const step = steps.pop();
    if (step === undefined) {
      break;
    }
    if ("left" in step) {
      holders.delete(step.left);
      continue;
    }
    const { value: next } = step;
    if (isHolder(next)) {
      const members = membersOf(next);
      if (members === undefined || holders.has(next)) {
        return unmeasured;
      }
      bytes += holderBytes(members);
      // Before its members are queued: it counts a byte at least for each.
      if (bytes > limit) {
        return unmeasured;
      }
      holders.add(next);
      steps.push({ left: next });
      // One at a time, not spread: a long array would pass too many
      // arguments at once.
      for (const inner of members.held) {
        steps.push({ value: inner });
      }
    } else {
      bytes += leafBytes(next);
    }
    if (bytes > limit) {
      return unmeasured;
    }
  }
  return bytes;
};
