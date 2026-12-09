import { z } from "zod";

import type { LinkIntent } from "./app-link-limits.ts";
import type { LinkDecision } from "./app-links.ts";
import type {
  DecisionAnswerInput,
  DecisionConfirmation,
  DecisionReview,
  DecisionView,
} from "./decisions.ts";
import { defineErrorFamily, expectedMessageOf } from "./errors.ts";
import type { AppId } from "./ids.ts";
import { loweredLimit } from "./lowered-limit.ts";
import { pageFrameMounted, pageFrameReady, pageLimits } from "./page-limits.ts";

// An App's pages run in a sandboxed frame in the frontend (apps/web), at
// the App's own address (./app-addresses.ts): a document core serves for
// one build (core's page-frame.ts), which runs that build's modules and
// nothing else, and calls its App's server at that address itself
// (@grasp-os/runtime's frame-link.ts). Core checks the person's session
// and role on every call; the frame asks Grasp's page only for what is
// the page's alone (its bridge).

/**
 * The WebRTC interfaces that open a peer connection: the one way out of a
 * page's frame its policy doesn't close (core's security-headers.ts).
 * The compiler refuses them in a page (no-peer-connections), and the
 * frame's bootstrap takes them away before the page's code runs (core's
 * page-frame.ts).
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

/** A page's code as core built it: the SHA-256, in hex, of what a frame is handed. */
export const artifactSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * Whether code gets an App's data now: `open`; `revoked` once an admin
 * revoked the release it runs; `blocked` once a code package that release
 * uses was revoked as harmful; `unreviewed` for code Grasp didn't serve
 * (no mark of a build core made) while the App's data isn't `ordinary`
 * (@grasp-os/shared/data-policy). Core decides it again on every call and
 * every push.
 */
export type PageDelivery = "open" | "unreviewed" | "revoked" | "blocked";

export {
  appFunctionPath,
  jsonBytes,
  rpcArgumentDepth,
  pageFrameMessage,
  pictureMoment,
  pageFrameMounted,
  pageFrameNoCookie,
  pageFrameNotEntered,
  pageFrameNotLoaded,
  pageFrameForgotten,
  pageFramePing,
  pageFramePong,
  pageFrameReady,
  pageKitPath,
  pageLanguageOf,
  pageLanguages,
  pageLivePath,
  pageBuildHeader,
  pageLiveProtocol,
  pageLimits,
  pageModulePath,
  pageEnterPath,
  pageEnteredPath,
  pageOpenPath,
  pageProblemsPath,
  pageRenewPath,
  pageSandbox,
  pageSignedOutPath,
  streamCallActions,
} from "./page-limits.ts";

export type { PageLanguage, StreamCallAction } from "./page-limits.ts";

/** A value the page or core made up: never longer than a hash in hex. */
const stageValue = z.string().min(1).max(128);

/**
 * The frame's `ready`, as the page reads it: `supported` is false when the
 * browser doesn't enforce what keeps a page from making a document of
 * its own (core's page-frame.ts), and the frame then starts nothing.
 */
export const pageReadySchema = z.strictObject({
  type: z.literal(pageFrameReady),
  load: stageValue,
  supported: z.boolean(),
});
export type PageReady = z.output<typeof pageReadySchema>;

/** The runtime's `mounted`, as the page reads it. */
export const pageMountedSchema = z.strictObject({
  type: z.literal(pageFrameMounted),
  load: stageValue,
  artifact: stageValue,
  generation: stageValue,
});
export type PageMounted = z.output<typeof pageMountedSchema>;

/**
 * A `.` or `..` segment of a path, escaped or not, which a browser
 * resolves against the path before it: up and out of the App's routes.
 */
const dotSegment = /\/(?:\.|%2e){1,2}(?=[/?#]|$)/iu;

/**
 * Where an App's pages are, within the App: a path of its routes, with
 * its search and hash (`/tasks/12?tab=notes`), as the frame's router and
 * the host's address carry it. Never another origin (`//host`), nor a
 * backslash or whitespace a browser might read as one, nor a dot segment
 * that would climb out of the App's part of the host's address.
 */
export const pageHrefSchema = z
  .string()
  .max(pageLimits.hrefLength)
  .regex(/^\/(?!\/)[^\s\\]*$/u, "a path of the App's own, from /")
  .refine((href) => !dotSegment.test(href.split(/[?#]/u, 1)[0] ?? ""), {
    message: "a path without . or .. segments",
  });

/** An App someone may open, as `PagesApi.opensApps` lists it. */
export interface OpenableApp {
  app: string;
  name: string;
  description: string;
}

/**
 * Where a frame opens a build core handed someone, once: the App's own
 * address (its origin), a one-time code, which the frame's address there
 * carries (`pageOpenPath`) and opens the build's document with, and a
 * one-time key, which only the page hands the frame, by message, and the
 * frame enters the App's address with (`pageEnterPath`): core turns it
 * into the frame's own cookie, for that person and their session alone
 * (core's app-hosts.ts).
 */
export interface PageFrameOpen {
  address: string;
  code: string;
  key: string;
}

/**
 * An App's pages at its current version, ready for a frame: the frame
 * loads their code from the App's address (`frame`), and opens the route
 * the page asks for.
 */
export interface PageBundle {
  app: AppId;
  /** The App's name, which the page shows around the frame. */
  name: string;
  /** The App's current version, which the pages were built from. */
  version: number;
  /**
   * The SHA-256, in hex, of the code a frame runs (the pages' modules,
   * the kit's modules they load and their CSS), as core built it: what
   * the frame's document runs and nothing else. The frame says it back
   * once the pages have mounted (`pageFrameMounted`).
   */
  artifact: string;
  /** Where the frame opens that build, once (`PageFrameOpen`). */
  frame: PageFrameOpen;
}

/**
 * The build of an App's release a page runs, as its bundle named it
 * (`PageBundle`): what the page asks about it for its frame (its
 * delivery, a decision of its runs), never what the frame says.
 */
export interface PageBuild {
  artifact: string;
  version: number;
}

/** A `PageBuild`, as the page sends one. */
export const pageBuildSchema = z.strictObject({
  artifact: artifactSchema,
  version: z.int().min(1),
}) satisfies z.ZodType<PageBuild>;

const reportLimits = pageLimits.report;

/** A code a report keeps: a family's shape, held to size. */
const reportedCode = /^[a-z][a-z0-9_]{0,63}\.[a-z0-9_]{1,64}$/u;

/**
 * A stack's header, `Name: message` (Chrome's, Safari's): the line a
 * platform code's report says in English with its message. A stack that
 * starts with a frame (Firefox's `fn@url:1:2`) has none.
 */
const stackHeader = /^(?<name>[A-Za-z_$][\w$]*: ).*/u;

/**
 * A problem in a page, as the frame reports it: an uncaught error, an
 * unhandled rejection or a `console.error` call of the App's own code; or
 * a `warning`, a `console.error` call of the kit's (React's development
 * warnings in a preview), which shows but fails nothing. Written by App
 * code, so it is held to size and never counts as more than text; which
 * kind it is, the frame says, so it is never more than a diagnostic. The error's `code`,
 * when it has one: a platform code's report says the platform's English
 * for it, in its message and its stack's header, never the words the
 * frame was handed in its viewer's language, so the same failure is one
 * entry of the log whoever saw it.
 */
export const pageProblemSchema = z
  .strictObject({
    kind: z.enum(["error", "rejection", "console", "warning"]),
    message: z
      .string()
      .transform((text) => text.slice(0, reportLimits.message)),
    stack: z
      .string()
      .transform((text) => text.slice(0, reportLimits.stack))
      .optional(),
    code: z.string().optional(),
  })
  .transform(({ code, ...problem }): typeof problem & { code?: string } => {
    // An App's code may be anything: one not of a code's shape is left out.
    if (code === undefined || !reportedCode.test(code)) {
      return problem;
    }
    const english = expectedMessageOf(code);
    return english === undefined
      ? { ...problem, code }
      : {
          ...problem,
          code,
          message: english,
          stack: problem.stack?.replace(
            stackHeader,
            (_header, name: string) => `${name}${english}`
          ),
        };
  });
export type PageProblem = z.output<typeof pageProblemSchema>;

/** The longest a start's stage is said to have taken: past any limit of one. */
const startMsMax = 10 * 60 * 1000;
const startMs = z.int().min(0).max(startMsMax).optional();

/**
 * Why a preview's frame started: the preview opened (`opened`); the frame
 * it had couldn't take a build in place, as it was of another version of
 * the App (`version`), on a kit file its import map doesn't name (`kit`),
 * loading a file of the App's packages its import map names no integrity
 * for (`packages`), past what one frame takes (`full`), or the frame answered that it
 * can't go on (`frame`); the person started it again (`retried`) or
 * reset its test data (`reset`); the start before failed and a newer
 * write came (`failed`); or the frame before couldn't load a module of
 * its page, and started afresh by itself (`unloaded`).
 */
export const previewStartReasons = [
  "opened",
  "version",
  "kit",
  "packages",
  "full",
  "frame",
  "retried",
  "reset",
  "failed",
  "unloaded",
] as const;
export type PreviewStartReason = (typeof previewStartReasons)[number];

/**
 * How a preview's frame started, as the page measured it, for core's log
 * line (`apps.preview.started`): why it started (`why`); how long it took
 * to be opened, to say it listens, and to have rendered, from the start;
 * how many modules it loads; whether its open waited for a build, as none
 * was kept (`cold`); and how it ended, `running` or why it failed. Numbers
 * and words, nothing of the person's or the App's.
 */
export const previewStartSchema = z.strictObject({
  why: z.enum(previewStartReasons),
  outcome: z.string().regex(/^[a-z-]{1,32}$/u),
  openMs: startMs,
  readyMs: startMs,
  mountedMs: startMs,
  modules: z.int().min(0).max(100_000).optional(),
  cold: z.boolean().optional(),
});
export type PreviewStart = z.infer<typeof previewStartSchema>;

/** What an App's server code wrote with `console`, one line of one call. */
export interface ServerLog {
  /** When, ISO 8601. */
  at: string;
  level: "debug" | "info" | "log" | "warn" | "error";
  /** Its arguments as text, held to size. */
  message: string;
  /** The server method whose call wrote it, when the runtime says. */
  method: string | null;
}

/** What reaches an App's error log: a problem one of its pages reported. */
export type ReportedEntry = PageProblem & {
  /** When it was reported, ISO 8601. */
  at: string;
  version: number;
  /** Where in the App it happened: the route the frame showed. */
  path: string;
};

/**
 * One entry of an App's error log, and how often it was reported. The
 * same problem at the same route and version is one entry; `at` is the
 * last time.
 */
export type AppErrorEntry = ReportedEntry & {
  /** How many times it was reported. */
  count: number;
};

/** An App's error log, as its builders read it. */
export interface AppErrorLog {
  /** The newest different entries, newest first. */
  entries: AppErrorEntry[];
  /**
   * At least how many reports were dropped unread because the App's
   * pages reported more than they may: counted, never kept one by one.
   * The last minute's count is held in memory before it is written, so a
   * flood right before the App's host restarts is counted short.
   */
  suppressed: number;
}

/**
 * The bounds of live queries (spec 11.3, 11.4): what core holds one
 * page's connection (one browser tab) and one person to, and how it
 * delivers.
 */
export const querySubscriptionLimits = {
  /**
   * Live queries one connection follows at once, the pages of one
   * paginated list counting as one.
   */
  perConnection: 100,
  /**
   * Live queries one person follows of one App at once, across tabs, and
   * subscriptions one connection holds, every page of a list counted:
   * each holds a watch in the App's store.
   */
  perPerson: 500,
  /**
   * How long core waits before it reads a query again after writes tore
   * its read (`query.concurrent_change`), doubled with each torn read in a
   * row. Any other change is read at once; changes that come while a read
   * of the query runs or waits are gathered into the one read after it.
   */
  tornReadWaitMs: 100,
  /** Reads of live queries one connection runs at once; the rest wait. */
  concurrentReads: 4,
  /**
   * Reads core makes of one person's live queries of one App because a
   * write changed what they read (the reads a page asks for are counted
   * as its requests instead), held by the App's host across every tab.
   * Past it a read waits, gathering every change meanwhile, and is tried
   * again later: never dropped, only slower. The burst covers one write
   * waking two full tabs (2 x `perConnection`); the rate, 10 a second,
   * is five times what a person may ask directly
   * (`pageLimits.requests`), so a write rate the person's own requests
   * allow keeps a few pages current, while one person's commits can
   * cost core at most this many sandboxed reads of their queries, however
   * many they follow. Each other person pays for their own.
   */
  liveReads: { burst: 200, perMinute: 600 },
  /** How long core waits before reading again past `liveReads`, at most. */
  liveReadWaitMs: 10_000,
  /**
   * Snapshot bytes core holds for one connection that the page hasn't
   * taken yet: past it, the snapshots in between are dropped, and each
   * query sends its latest once the page catches up.
   */
  unsentBytes: 512 * 1024,
} as const;

/**
 * The live-read budget (`querySubscriptionLimits.liveReads`), or a lower
 * one a test sets as `burst/perMinute` (core's `LIVE_READ_LIMITS`), so it
 * spends the budget in dozens of sandboxed reads instead of hundreds;
 * never higher.
 */
export const liveReadLimitsOf = (
  value: string | undefined
): { burst: number; perMinute: number } => {
  const [burst, perMinute] = (value ?? "").split("/").map(Number);
  const { liveReads } = querySubscriptionLimits;
  return {
    burst: loweredLimit(burst, liveReads.burst),
    perMinute: loweredLimit(perMinute, liveReads.perMinute),
  };
};

/**
 * What core pushes to a page following a query (`watchQuery`): the
 * query's result (spec 32.6's `FunctionResult`, as a function call
 * answers it), numbered. Each push of one subscription has a greater
 * `revision` than the one before; a page drops any that doesn't.
 */
export interface QuerySnapshotPush {
  revision: number;
  result: unknown;
}

/**
 * What core pushes to a page following an App's current version
 * (`PagesApi.watchVersion`): the version current now (null while it
 * has none), read for the person; `recheck` when their access to the App,
 * or a build's delivery (its release revoked), may have dropped, so the page asks each frame's
 * build again (`PagesApi.delivery`). A refusal, the person having
 * lost the App or their session, is the last push.
 */
export type AppVersionPush =
  | { type: "current"; version: number | null; recheck: boolean }
  | { type: "refused"; error: { code: string; message: string } };

/**
 * A page's hold on updates it follows (a page's live query, its App's
 * version, a chat), until it releases it: then core calls its callback no
 * more.
 */
export interface SubscriptionApi {
  release: () => Promise<void>;
  /**
   * Why core let go of it, once it did by itself: `displaced` when the
   * person follows the same thing in more places than core keeps, which
   * the page follows again only on the person's next look (following
   * again at once would push out their next oldest). Null otherwise.
   */
  endedBy: () => Promise<"displaced" | null>;
}

/**
 * One frame's way to its App, over its own socket to the App's own
 * address (`pageLivePath`, core's app-frame-rpc.ts): bound to the App,
 * the build core marked the frame's document with and the person the
 * address's cookie names. Each call is decided on that build alone:
 * every call that reaches the App's data is refused with `page.revoked`
 * once the release that build runs was revoked, or with `page.unreviewed`
 * when it names no build core marked and the App's data isn't
 * `ordinary`, read before the call, before its answer and before each
 * push.
 */
export interface PageFrameApi {
  /**
   * Calls one of the App's public functions (spec 32.6): `request` is the
   * call as the page's client writes it (its reference, input and
   * idempotency key, as JSON text), run on what the frame runs, as the
   * person. Answers core's `{ result }` whatever the function
   * answered; rejects with core's refusal of the call itself. A
   * mutation's commit is answered only once every query this frame
   * follows that read a table it changed has had its result read again,
   * and pushed and taken if it changed (`watchQuery`): a page that awaits
   * the call shows the change by then.
   */
  call: (request: string) => Promise<unknown>;
  /**
   * Follows one of the App's public queries (spec 11): `request` is the
   * call as a function call sends it (its reference and input, as JSON
   * text). Core reads it as the person, pushes its result to `onSnapshot`
   * (`QuerySnapshotPush`), and pushes it again, read afresh, after every
   * commit that changed what it read, for as long as the person may use
   * the App and the build gets its data, until the page releases the
   * subscription. A refusal that ends the subscription (the person or the
   * build lost access, the App moved to another version) is pushed as the
   * last result; core then lets go of `onSnapshot`, as it does when it can
   * no longer keep the query fresh, which tells the page to follow
   * again. One connection follows at most 100 queries at once, and a
   * person 500 of one App (`page.too_many_queries`). Core takes a push as
   * shown once what `onSnapshot` returned settles: the page returns once
   * its frame holds it (@grasp-os/runtime's frame-link.ts).
   */
  watchQuery: (
    request: string,
    onSnapshot: (snapshot: QuerySnapshotPush) => unknown
  ) => Promise<SubscriptionApi>;
}

/**
 * A signed-in person's way to an App's pages: for anyone with a role in
 * the App (`AppsApi`); its error log for its builders only. What a page's
 * frame then asks of its App goes to the App's own address
 * (`PageFrameApi`).
 */
export interface PagesApi {
  /**
   * The App's pages, built from its current version: refused with
   * `page.revoked` once the release of that version was revoked.
   * Refusals are audited, the same one once in a while. Counted against
   * what one person's pages of the App may ask (`page.rate_limited`).
   * Which route they show is the frame's router's: core never reads it.
   */
  open: (app: string) => Promise<PageBundle>;
  /**
   * The live Apps the person may open now, by name: what a guest's home
   * lists (guests reach no other list of Apps).
   */
  opensApps: () => Promise<OpenableApp[]>;
  /** Whether `build` of the App, which a frame of the page runs, gets the App's data now. */
  delivery: (app: string, build: PageBuild) => Promise<PageDelivery>;
  /**
   * What the trusted host decision UI shows the person before they
   * confirm the page's answer to the decision `decision` of one of the
   * runs the App started (`DecisionsApi.review`), for the page's frame
   * running `build`.
   */
  reviewDecision: (
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    answer: DecisionAnswerInput
  ) => Promise<DecisionReview>;
  /**
   * Mints the person's one-use confirmation of the page's answer, as
   * reviewed at `revision` (`DecisionsApi.confirm`), once they confirmed it
   * in the page's own dialog: the page's alone, never reached from the
   * frame. Audited as confirmed for a page.
   */
  confirmDecision: (
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    revision: string,
    answer: DecisionAnswerInput
  ) => Promise<DecisionConfirmation>;
  /**
   * Answers the decision `decision` of one of the runs the App started,
   * as the person, by the decision's own rules: only
   * someone it is from, and never the run's starter unless it names
   * exactly them, with the one-use confirmation the page minted once the
   * person confirmed exactly this answer (`DecisionsApi.confirm`); the
   * page never has it. Audited as answered on a page (`via: "page"`).
   */
  decide: (
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    answer: DecisionAnswerInput,
    confirmation?: string
  ) => Promise<DecisionView>;
  /**
   * A key that gives a frame at `address`, one of the App's own addresses,
   * that entered for this person before, the cookie of their session now
   * (`pageRenewPath`, core's app-hosts.ts): once, within a minute.
   * Refused unless they may use the App at that address now; counted
   * against their requests of its pages.
   */
  renew: (address: string) => Promise<string>;
  /**
   * Whether `url` may open through the App's links resource `resource`
   * (spec 10.7.7), for the page's frame running `build`, before the page
   * asks the person (core's page-links.ts): the URL to open, its origin,
   * and whether the person must confirm it.
   */
  checkLink: (
    app: string,
    build: PageBuild,
    resource: string,
    url: string
  ) => Promise<LinkDecision>;
  /**
   * The same, as the person asked for it (`intent`: their click in the
   * frame, or the page's dialog), recorded in the audit log as opened:
   * what core answers is what the page opens.
   */
  openLink: (
    app: string,
    build: PageBuild,
    resource: string,
    url: string,
    intent: LinkIntent
  ) => Promise<LinkDecision>;
  /**
   * Where Grasp's page saves file `file` of the App's files resource
   * `resource` from, for the page's frame running `build`, once the
   * person clicked to save it there (core's app-hosts.ts): an address on
   * the App's own, signed for this person's session, this build and this
   * file, good for 30 s. Refused as a download of the file would be;
   * counted against their requests of the App's pages.
   */
  saveFile: (
    app: string,
    build: PageBuild,
    resource: string,
    file: string
  ) => Promise<string>;
  /**
   * Follows the App's current version for the page (spec 11.5): one
   * subscription per App a tab's frames run, shared by all of them.
   * Core pushes the version current now to `onVersion` at once, again
   * each time another version is made current, and whenever the person's
   * access to the App may have dropped (`recheck`), each push read as
   * the person behind the connection then. Once they lost the App, the
   * last push is the refusal, and core lets go of `onVersion`; it lets go
   * of it, too, when it can no longer follow the App, which tells the
   * page to follow again. One connection follows at most 20 Apps at once
   * (`page.too_many_subscriptions`).
   */
  watchVersion: (
    app: string,
    onVersion: (push: AppVersionPush) => void
  ) => Promise<SubscriptionApi>;
  /** The App's error log. */
  errors: (app: string) => Promise<AppErrorLog>;
}

/** Why a call to an App's pages was refused. */
export const pageErrors = defineErrorFamily({
  "page.not_found": "This page doesn't exist in the App.",
  "page.build_failed":
    "This App's pages have errors. Ask Grasp in the chat to fix them.",
  "page.build_slow":
    "The App's pages are still being prepared. Try again in a moment.",
  "page.invalid": "That isn't a valid request for a page.",
  "page.too_many_subscriptions":
    "Too many Apps are open in this tab. Close some, then try again.",
  "page.too_many_queries":
    "You have too many App pages open. Close some, then try again.",
  "page.rate_limited":
    "This page asks for too much at once. Try again in a moment.",
  "page.answer_too_large":
    "This App tried to show more data than fits on one page. Tell the person who built it.",
  "page.unreviewed":
    "An admin hasn't approved this version of the App to use its data yet.",
  "page.revoked": "An admin turned off this version of the App.",
  "page.review_outdated":
    "This App changed since you opened it. Reload the page.",
  "page.reload_required": "This page is out of date. Reload it to go on.",
  "page.access_changed":
    "Your access to this App changed, so what it shows is being updated.",
  "page.no_address":
    "Apps can't open yet because their address isn't set up. Ask whoever set up Grasp for your company.",
});

/**
 * How long a page refused as `page.rate_limited` should wait before it
 * asks again: the time its request budget takes to give back one request.
 */
export const rateLimitedRetryMs = Math.ceil(
  60_000 / pageLimits.requests.perMinute
);

/**
 * `page.rate_limited`, with how long to wait before asking again
 * (`retryAfterMs`), so a client waits for the budget rather than spending
 * its retries while it is empty.
 */
export const rateLimited = () =>
  pageErrors.create("page.rate_limited", {
    retryAfterMs: rateLimitedRetryMs,
  });
