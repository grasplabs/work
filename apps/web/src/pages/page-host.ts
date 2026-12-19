import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { shownAt } from "@grasp-os/shared/chat";
import type { PreviewAt, PreviewBundle } from "@grasp-os/shared/chat";
import { decisionErrors } from "@grasp-os/shared/decisions";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import type { DraftTold } from "@grasp-os/shared/drafts";
import {
  authErrors,
  isExpectedCode,
  requestErrors,
} from "@grasp-os/shared/errors";
import { outOfForce } from "@grasp-os/shared/in-force";
import { pageErrors, pageFramePing, pageLimits } from "@grasp-os/shared/pages";
import type {
  PageBuild,
  PageBundle,
  PageDelivery,
  PreviewStart,
  PreviewStartReason,
} from "@grasp-os/shared/pages";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";

import type { CoreConnection } from "../core-connection.ts";
import { wait as pauseFor, reconnectDelay } from "../core.ts";
import { inWords } from "../error-words.ts";
import type { PendingConfirmation } from "../inbox/decision-confirmation.tsx";
import { loadAnewForFailedStart } from "../newer-build.ts";
import { CallHealth } from "./call-health.ts";
import type { CallTrouble } from "./call-health.ts";
import { frameActs } from "./frame-acts.ts";
import { inTime, isPong, stage, StageTimeoutError } from "./frame-stages.ts";
import { startFrame } from "./frame-start.ts";
import { gathered } from "./gathered.ts";
import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { linkOpener, openOutside, refuseLinks } from "./page-links.ts";
import type { LinkOpener } from "./page-links.ts";
import { fileSaves, madeFileSaves } from "./page-saves.ts";
import type { FileSaves } from "./page-saves.ts";
import { takeEarlyOpen } from "./preview-opens.ts";
import type { PreviewOpening } from "./preview-opens.ts";
import { PreviewUpdates } from "./preview-updates.ts";
import type { PreviewHealth, PreviewReset } from "./preview-updates.ts";
import { tabLink } from "./tab-link.ts";
import type { FrameLink } from "./tab-link.ts";

// The page's side of an App's page. The page runs in a sandboxed frame
// at its App's own address (core's page-frame.ts and app-hosts.ts), whose
// document core serves for the one build it handed the page, and which
// runs that build's modules and nothing else. The frame reaches its App
// itself, at that address, as the person its cookie names: its calls,
// live queries, streams, files and problems never pass through the page
// (runtime/src/app/frame-link.ts). The page hands it a Cap'n Web bridge
// over a `MessagePort` for what is the page's alone (page-bridge.ts): a
// decision the person confirms in the page's own dialog, a link the page
// opens, a key that renews the frame's cookie once the session it named
// ended, core's refusals in the person's words, and where the page's
// address is.
//
// A preview of an App's draft (`runPreview`) runs the same way, in the
// same frame, at the draft's own address: its calls run on the draft's
// preview in core, which has no side effects; what its page reports goes
// to the agent's next check of the draft, whoever's chat wrote it; and
// its calls on the App's workflow runs start nothing and find none.
//
// Nothing the frame sends or its App answers is ever read as the platform
// speaking: the page shows a session as ended only when its own
// connection says so.
//
// A page starts in two stages, ten seconds each (frame-stages.ts): the
// frame's document says it listens, then the page says it has rendered.
// The page shows it as running only after the second, and a frame that
// misses either, or that leaves for another address, is stopped: its
// port, its bridge and its timers all go, and the frame is emptied. Which
// App, version and page a frame runs is what the page opened, never what
// the frame says.
//
// Core hands an App's data to the build it served the frame, as the
// person viewing it, and to nothing once that build's release was revoked
// (core's page-delivery.ts), read on every call and push. So a page of a
// revoked release isn't started at all (`open` refuses it), and one whose
// release is revoked while it runs is stopped: when the App's version
// subscription says access may have dropped, the page asks core about the
// build it opened, and empties the frame once core says it no longer gets
// the data.
//
// A tab's frames share the shell's own connection for what the page asks
// (tab-link.ts, spec 11.2): opening a page, the App's version, decisions,
// links and renewals. What ends the connection for its person (signed
// out, or someone else's session) stops every frame on it before the page
// loads again; what stops one frame (its build's release revoked, a broken
// channel, a timeout, the page leaving) stops that frame alone.
//
// A frame keeps the version it opened (spec 11.5). When another is made
// current, the tab's one subscription to the App's version says so
// (app-versions.ts), and the frame shows it as `updated`: the page
// switches a page with nothing unsaved at once, and asks once first
// when it holds unsaved edits (page-frame.tsx). Until it switches, its
// calls name the version it opened, and core runs each only where its
// contract is the same in the version current now, never on another
// (core's app-functions.ts, `pinnedReference`).

/** How long a rendered frame has to answer whether it is still the document its start loaded. */
const stillThereMs = 2000;

/** What the page shows about a page besides the page itself. */
export type PageState =
  | { status: "loading" }
  | { status: "running" }
  /** The App's preview whose page runs and ran into a problem. */
  | { status: "problem" }
  /**
   * The App's preview showing the last version that worked: the draft's
   * newest doesn't build, or its page doesn't run.
   */
  | { status: "fallback" }
  /**
   * The App's preview showing an earlier build of its draft while the
   * newest change is on its way: it comes in place once built.
   */
  | { status: "behind" }
  /**
   * Another version to show, or the App's preview starting afresh, for
   * `why` (preview-updates.ts, or `"retried"` when the person clicked
   * Try again on an outdated preview): `full` once its frame took what
   * one frame takes.
   */
  | { status: "updated"; full?: true; why?: PreviewReset | "retried" }
  | { status: "signed-out" }
  /**
   * `detail`: what core or the browser said of it, for the technical
   * details a builder may open (`FrameFailure`), when there was more
   * than the reason; `code`: the code of core's refusal, if that was it.
   */
  | { status: "failed"; reason: FailureReason; detail?: string; code?: string };

/** Whether the page runs: as it is, or with something to say of its preview. */
export const runs = ({ status }: PageState): boolean =>
  status === "running" ||
  status === "behind" ||
  status === "problem" ||
  status === "fallback";

export type FailureReason =
  | "forbidden"
  | "unreadable"
  | "not-found"
  | "not-running"
  | "broken"
  /** The frame wasn't ready, or its page hadn't rendered, in time. */
  | "timed-out"
  /** The frame went to another address, and was stopped. */
  | "left"
  /** The frame's channel to the page ended: over a limit, or closed. */
  | "disconnected"
  /** Core didn't confirm the frame's build: it served it none. */
  | "unreviewed"
  /** The release the page's build runs was revoked. */
  | "revoked"
  /** A code package the page's App uses was found harmful and blocked. */
  | "blocked"
  /** Someone else signed in on the browser since the frame was opened. */
  | "principal-changed"
  /** The version's sealed code no longer matches what was sealed. */
  | "corrupt"
  /** The version running has no sealed release to open the page from. */
  | "not-sealed"
  /** The version running was revoked, and no longer runs. */
  | "version-revoked"
  /**
   * The version running was sealed in a release format this platform no
   * longer reads, before a Grasp update: a new version replaces it.
   */
  | "outdated"
  /** The browser doesn't enforce what keeps a page in its frame. */
  | "unsupported"
  /** The browser keeps no cookie of the App's own address. */
  | "no-cookie"
  /** The deployment has no address for its Apps set up. */
  | "no-address"
  | "unknown";

/**
 * How many times the page asks core about a frame's build when the App's
 * version subscription says access may have dropped, while core can't
 * answer: each after a pause that grows (`reconnectDelay`).
 */
const recheckTries = 6;

const failures: Readonly<Record<string, FailureReason>> = {
  "role.forbidden": "forbidden",
  "app.unreadable": "unreadable",
  "permission.person_inactive": "forbidden",
  "app.not_found": "not-found",
  "page.not_found": "not-found",
  "page.invalid": "not-found",
  "app.not_running": "not-running",
  "page.build_failed": "broken",
  "page.build_slow": "timed-out",
  "page.unreviewed": "unreviewed",
  "page.revoked": "revoked",
  "dependency.revoked": "blocked",
  "page.no_address": "no-address",
  "auth.principal_changed": "principal-changed",
  // Refused at the App's own address: someone who may not use the App
  // (core's app-hosts.ts, a socket closed 4403).
  "request.forbidden": "forbidden",
  // A sealed version's page, refused as it is opened (`sealedPages`).
  "version.artifact_corrupt": "corrupt",
  "version.manifest_corrupt": "corrupt",
  "version.not_sealed": "not-sealed",
  "version.revoked": "version-revoked",
  "version.outdated": "outdated",
};

/** Why opening a page failed, as the page says it. */
export const failureOf = (error: unknown): FailureReason => {
  const code =
    roleErrors.codeOf(error) ??
    appErrors.codeOf(error) ??
    pageErrors.codeOf(error) ??
    versionErrors.codeOf(error) ??
    dependencyErrors.codeOf(error) ??
    authErrors.codeOf(error) ??
    permissionErrors.codeOf(error) ??
    requestErrors.codeOf(error);
  return (code === undefined ? undefined : failures[code]) ?? "unknown";
};

/**
 * The refusals that end a running page: the person lost the App (their
 * role, its share, the App itself, their being active, or core refused
 * them at its address), or is no longer who opened it, or signed out.
 * Anything else, a token not to hand now among it, may pass.
 */
const endingCodes: ReadonlySet<string> = new Set([
  "role.forbidden",
  "app.not_found",
  "app.unreadable",
  "permission.person_inactive",
  "request.forbidden",
  "auth.principal_changed",
  "auth.unauthenticated",
]);

/**
 * Why a refusal with `code` ends a frame (`endingCodes`), if it does: none
 * for a session that ended, which the tab's link stops every frame for
 * (`tabLink`).
 */
const endingReason = (code: string | undefined): FailureReason | undefined =>
  code !== undefined && endingCodes.has(code) ? failures[code] : undefined;

/** The code a refusal carries, whichever family it is of. */
const refusalCode = (error: unknown): string | undefined => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" ? code : undefined;
};

/** The failed state `error` leaves a frame in, with what it said. */
const failedWith = (
  error: unknown
): Extract<PageState, { status: "failed" }> => {
  const code = refusalCode(error);
  const message = error instanceof Error ? error.message : undefined;
  const detail = [code, message]
    .filter((part) => part !== undefined && part !== "")
    .join(": ");
  return {
    status: "failed",
    reason: failureOf(error),
    ...(detail === "" ? {} : { detail }),
    ...(isExpectedCode(code) ? { code } : {}),
  };
};

/**
 * `value` as what core's call takes: the frame's input, passed on as it is
 * for core to check, as `call` passes its arguments.
 */
const forCore = (value: unknown): never =>
  // SAFETY: core checks every value a page sends (pages-rpc.ts); the
  // page only binds the call to the page's own App and build.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** A signed-in session's API, as the page's link to core gives it. */
type Session = Awaited<ReturnType<FrameLink["session"]>>;

/** Why core's answer stops a frame: its build no longer gets the App's data. */
type Refused = Exclude<PageDelivery, "open">;

/** The build of the App a page's bundle opened, as core takes it back. */
const buildOf = ({ artifact, version }: PageBundle): PageBuild => ({
  artifact,
  version,
});

/**
 * Asks core whether `build`, which the frame runs, still gets its App's
 * data, and calls `refused` when it doesn't. Core's own answer on the
 * page's own connection: never an error a frame's call came back with,
 * which an App's server can word as it likes.
 */
const checkDelivery = async (
  link: FrameLink,
  app: string,
  build: PageBuild,
  refused: (reason: Refused) => void
): Promise<void> => {
  const { pages } = await link.session();
  const delivery = await pages.delivery(app, build);
  if (delivery !== "open") {
    refused(delivery);
  }
};

/**
 * Whether core refused a decision for the build the frame runs: its trust
 * taken back, or its release out of force, whatever the cause.
 */
const refusedForBuild = (error: unknown): boolean => {
  const code = refusalCode(error);
  return code !== undefined && (code === "page.unreviewed" || outOfForce(code));
};

/**
 * A key that renews the cookie of the frame at `address`, its App's own
 * address, for the person signed in on the page (core's `pages.renew`).
 */
const renewalAt = async (link: FrameLink, address: string): Promise<string> => {
  try {
    const { pages } = await link.session();
    return await pages.renew(address);
  } catch (error) {
    throw inWords(error);
  }
};

/**
 * Where in the App a frame is, kept in step with the page around it
 * (page-frame.tsx): the frame's router routes the App's pages, and
 * the page carries where it is in its own address, for the person's
 * Back, Forward, reload and links.
 */
export interface FrameLocation {
  /** Where the page says the App is now: its address's route, `/` for none. */
  current: () => string;
  /**
   * The frame's router went to `href`, a path of the App's own: a new
   * entry of the page's history for `push`, the current one otherwise.
   */
  moved: (href: string, push: boolean) => void;
  /**
   * Takes what tells the frame's router where the page's address went
   * without the frame asking (Back, Forward, a link of the page's).
   */
  follow: (toFrame: (href: string) => void) => void;
}

/**
 * How a running App's frame is placed in the page: where in the App it is
 * (`FrameLocation`), and whether its pages hold unsaved edits now, which
 * the page confirms once before leaving the App.
 */
export interface PageOpening {
  location: FrameLocation;
  leaveGuard: (guarded: boolean) => void;
  pages?: (pages: readonly string[]) => void;
  /** The build its frame shows, once its page runs: the version it opened. */
  shows?: (at: PreviewAt) => void;
  /** What fails of its calls now (call-health.ts); null once nothing does. */
  trouble?: (trouble: CallTrouble | null) => void;
}

/**
 * Asks the person whether to open a link to `link.origin` (ASCII; the
 * whole URL too, when core wants it confirmed), in the page's own
 * dialog; rejects while another question waits.
 */
export type ConfirmLink = (link: {
  readonly origin: string;
  readonly url?: string;
}) => Promise<boolean>;

/**
 * Asks the person, in Grasp's own dialog outside the frame, to confirm an
 * answer a page asked to give (decision-confirmation.tsx): whether they
 * did.
 */
export type ConfirmDecision = (
  pending: PendingConfirmation
) => Promise<boolean>;

/**
 * What asks the page's `pages` for the frame running `bundle`'s build on
 * the tab's `link`, its failure as the frame gets it: one core refuses
 * for the build has the page ask core about the build at once.
 */
const askingFor =
  (link: FrameLink, bundle: PageBundle, refused: (reason: Refused) => void) =>
  async <T>(ask: (pages: Session["pages"]) => Promise<T>): Promise<T> => {
    try {
      const { pages } = await link.session();
      return await ask(pages);
    } catch (error) {
      if (refusedForBuild(error)) {
        void (async () => {
          try {
            await checkDelivery(link, bundle.app, buildOf(bundle), refused);
          } catch {
            // Asked again at the page's next check.
          }
        })();
      }
      throw inWords(error);
    }
  };

/**
 * Follows a frame's calls (call-health.ts), and says what fails of them to
 * `tell` as often as the page heeds a frame: every call counts, and past
 * that the newest is told a moment later, so one that works again is
 * always heard of.
 */
const callHealth = (
  tell: ((trouble: CallTrouble | null) => void) | undefined,
  cleanups: (() => void)[]
): CallHealth =>
  new CallHealth(
    gathered<[CallTrouble | null]>(
      pageLimits.requests,
      (trouble) => {
        tell?.(trouble);
      },
      cleanups
    )
  );

/**
 * A running App's page: what is the page's alone for its frame, on the
 * tab's `link`, for the build `bundle` opened. Links open through
 * `links` (page-links.ts).
 *
 * A page's answer to a decision is the person's only once they
 * confirmed it in the page's own dialog (`confirm`): the page shows them
 * what core says is asked and what would be recorded, mints the one-use
 * confirmation on their click, and answers with it. The frame gets the
 * answered decision, never the confirmation; nothing the frame sends can
 * stand in for one. Cancelled, nothing is recorded, and the frame gets
 * `decision.cancelled`. One core refuses for the build has the page ask
 * core about the build at once.
 */
const appTarget = (
  bundle: PageBundle,
  link: FrameLink,
  refused: (reason: Refused) => void,
  confirm: ConfirmDecision,
  links: LinkOpener,
  opening: PageOpening,
  acted: () => boolean,
  saves: FileSaves,
  calls: CallHealth
): FrameTarget => {
  const { app } = bundle;
  const build = buildOf(bundle);
  const asking = askingFor(link, bundle, refused);
  return {
    called: (call) => {
      calls.called(call);
    },
    decide: async (run, decision, answer) => {
      const review = await asking(
        async (pages) =>
          await pages.reviewDecision(app, build, run, decision, forCore(answer))
      );
      if (review.state === "recorded") {
        return review.decision;
      }
      if (!(await confirm(review))) {
        throw inWords(decisionErrors.create("decision.cancelled"));
      }
      const { confirmation } = await asking(
        async (pages) =>
          await pages.confirmDecision(
            app,
            build,
            run,
            decision,
            review.decision.revision,
            review.response
          )
      );
      return await asking(
        async (pages) =>
          await pages.decide(
            app,
            build,
            run,
            decision,
            review.response,
            confirmation
          )
      );
    },
    openLink: links.open,
    save: saves.save,
    renew: async () => await renewalAt(link, bundle.frame.address),
    keepAlive: link.keepAlive,
    location: opening.location.current,
    // A new entry of the page's history only for the person's own act in
    // the frame (frame-acts.ts), one act one entry: an App that moves on
    // its own, as it mounts or on a timer, replaces the entry it is at,
    // so it can't fill the history or send the person forward again each
    // time they go Back.
    navigated: (href, push) => {
      opening.location.moved(href, push && acted());
    },
    follow: opening.location.follow,
    leaveGuard: opening.leaveGuard,
  };
};

/**
 * What a preview refuses: answering a workflow run's decision, here in the
 * page before core is asked (`app.preview_side_effect`): the refusal
 * itself fails no check.
 */
const refusedInPreview = async (): Promise<never> => {
  await Promise.resolve();
  throw inWords(appErrors.create("app.preview_side_effect"));
};

/**
 * What a preview's frame is told beyond its calls while it takes its
 * draft's writes (`runPreview`): the frame reported a problem; and the
 * frame's receiver of the draft's updates, once it hands it over. A call
 * that failed is no such problem: `CallHealth` says it, until it works.
 */
export interface PreviewFollow {
  problem: () => void;
  /**
   * A call of the frame was answered, which may have written the preview's
   * test data, or refused: never a query's answer, which writes nothing.
   */
  called: () => void;
  followUpdates: NonNullable<FrameTarget["followUpdates"]>;
  /** Opens a fresh preview frame once the person clicked Try again on an outdated build. */
  reopen?: () => void;
  /** The build of the page code the frame runs now (preview-updates.ts). */
  runningAt: () => PreviewAt;
}

/**
 * A preview of the App's draft: it opens no link and answers no run's
 * decision. Its calls, streams, live queries, files and reports go to the
 * draft's own address, from the frame; the frame tells the page only how
 * a call went (`called`, which `calls` follows), and asks which build a
 * problem it reports is of (`reported`): what it runs now (`moved`). A
 * call core refused because the person lost the App stops the frame
 * (`refused`): the frame can only stop itself this way. Its address moves
 * a new entry of the page's history only for the person's own act in the
 * frame (`acted`), as a running App's page does (`appTarget`).
 */
export const previewTarget = (
  link: FrameLink,
  bundle: PreviewBundle,
  location: FrameLocation,
  refused: (reason: FailureReason) => void,
  acted: () => boolean,
  follow?: PreviewFollow,
  calls?: CallHealth
): FrameTarget & { moved: (at: PreviewAt) => void } => {
  // What its reports name: what its refresh shows, or the revision of a
  // version of the draft opened read-only.
  let shows: PreviewAt =
    bundle.refresh === undefined ? bundle.revision : shownAt(bundle.refresh);
  return {
    moved: (next) => {
      shows = next;
    },
    called: (call) => {
      const { code, kind, outcome } = call;
      // Not a session's refusal (`auth.*`): the frame renews its own and
      // asks again, and a session that ends or changes is the tab's
      // (`tabLink`).
      const ending =
        code === null || code.startsWith("auth.")
          ? undefined
          : endingReason(code);
      if (ending !== undefined) {
        refused(ending);
        return;
      }
      calls?.called(call, follow?.runningAt() ?? shows);
      if (
        outcome === "failed" ||
        (outcome === "succeeded" && kind !== "query")
      ) {
        follow?.called();
      }
    },
    // The build of the page code running now, read as each report
    // arrives: while the frame tries an update, its first render and
    // mount effects run that update's code, and what they report is that
    // build's; otherwise the build it shows. What the page let through is
    // a problem; what it logged (`console.error`, a library's warnings) it
    // handled itself, which only the agent's check reads.
    reported: (kind) => {
      if (kind === "error" || kind === "rejection") {
        follow?.problem();
      }
      return follow?.runningAt() ?? shows;
    },
    ...(follow === undefined
      ? {}
      : {
          followUpdates: follow.followUpdates,
          ...(follow.reopen === undefined ? {} : { reopen: follow.reopen }),
        }),
    decide: refusedInPreview,
    openLink: refuseLinks,
    save: refusedInPreview,
    renew: async () => await renewalAt(link, bundle.frame.address),
    keepAlive: link.keepAlive,
    location: location.current,
    navigated: (href, push) => {
      location.moved(href, push && acted());
    },
    follow: location.follow,
    leaveGuard: () => {
      // Nothing to leave: a preview's forms change nothing.
    },
  };
};

/**
 * Which build a frame runs, of which App, the App's name to show around
 * it, and where it opens it.
 */
type FrameCode = Pick<PageBundle, "app" | "name" | "artifact" | "frame">;

/** What a frame's bridge reaches, and what runs once its page does. */
interface Connected {
  target: FrameTarget;
  /** Called once the page runs, if given: `onState` says what the page shows. */
  running?: (onState: (state: PageState) => void) => void;
}

/** What the page needs to open a frame's links and save its files (`appPage`). */
export interface FrameLinks {
  /** Spends the person's latest act in the frame, if one is unspent. */
  acted: () => boolean;
  /** Takes the person's click in the frame for a link or a save, if they made one. */
  take: () => boolean;
}

/** What a frame runs, and what its bridge reaches. */
interface FrameSource<Bundle extends FrameCode> {
  open: (session: Session) => Promise<Bundle>;
  /** How long `open` may take before the start gives up (`timed-out`). */
  openMs: number;
  /** The tab's connection, which the page asks over (`tabLink`). */
  core: CoreConnection;
  /**
   * What the frame's bridge reaches on the tab's `link`: `refused` stops
   * the frame for `reason` (the person lost the App, or core no longer
   * hands its build the data), from the moment its bridge is connected,
   * `cleanups` stop what it starts, and `frame` is the person's acts and
   * clicks in it.
   */
  connect: (
    link: FrameLink,
    bundle: Bundle,
    refused: (reason: FailureReason) => void,
    cleanups: (() => void)[],
    frame: FrameLinks
  ) => Connected;
  /**
   * Told once how the start went (`FrameStart`), with the bundle core
   * opened, if it did: running, or why it failed.
   */
  started?: (start: FrameStart, bundle: Bundle | undefined) => void;
}

/** How a frame's start went, as the page measured it (`PreviewStart`). */
export type FrameStart = Omit<PreviewStart, "modules" | "cold" | "why">;

/**
 * Runs what `source` opens in `frame`: loads the frame's document for the
 * build core opened, and hands the frame its bridge. Tells the page what to show with `onState`, and the
 * App's name with `onOpened`. Returns a function that stops it all.
 */
const runFrame = <Bundle extends FrameCode>(
  frame: HTMLIFrameElement,
  source: FrameSource<Bundle>,
  onState: (state: PageState) => void,
  onOpened: (appName: string) => void
): (() => void) => {
  const stopped = new AbortController();
  const cleanups: (() => void)[] = [];
  // How long each stage of the start took, from its start, told once
  // with how it ended (`FrameSource.started`).
  const begun = performance.now();
  const since = (): number => Math.round(performance.now() - begun);
  const took: Omit<FrameStart, "outcome"> = {};
  let opened: Bundle | undefined;
  let told = false;
  const tell = (outcome: FrameStart["outcome"]): void => {
    if (!told) {
      told = true;
      source.started?.({ outcome, ...took }, opened);
    }
  };

  /**
   * Stops it all, once: what waits for the frame stops waiting, the
   * frame leaves the tab's link (the first cleanup), its socket and
   * requests to its App end with its document, and the bridge and its
   * port close and timers end. The link stays, for the tab's other
   * frames.
   */
  const stop = (): void => {
    if (stopped.signal.aborted) {
      return;
    }
    stopped.abort();
    for (const cleanup of cleanups) {
      cleanup();
    }
  };

  /**
   * Stops a start that went wrong, and says so. The frame is emptied, so
   * no code of the page runs on behind the message; trying again is a
   * new frame (page-frame.tsx). `unheard`: the frame's document never
   * said it listens, before any of the App's code ran.
   */
  const fail = (state: PageState, unheard = false): void => {
    if (stopped.signal.aborted) {
      return;
    }
    tell(state.status === "failed" ? state.reason : state.status);
    stop();
    // Unloaded, not only left without an address: a document whose
    // frame merely lost its `src` runs on.
    frame.contentWindow?.location.replace("about:blank");
    frame.removeAttribute("src");
    // Shown first, so a load the person stays from leaves the failure.
    onState(state);
    // A frame whose document never answered, where another build of
    // Grasp's page is live: this page may no longer speak to the frame
    // core served, so it loads anew, once for that build. Never for a
    // failure of the App's own code, which could load Grasp's page again
    // at will.
    if (unheard) {
      loadAnewForFailedStart();
    }
  };

  // The session ending stops the frame, signed out or not, as it stops
  // every frame of the tab: nothing of the person's stays on the page, in a
  // frame or its bridge, for whoever uses the browser next.
  const joined = tabLink(source.core, (why) => {
    fail(
      why === "principal-changed"
        ? { status: "failed", reason: "principal-changed" }
        : { status: "signed-out" }
    );
  });
  const { link } = joined;
  cleanups.push(() => {
    joined.leave();
  });

  /**
   * Stops this frame alone: the person lost the App, or core no longer
   * hands its build the data.
   */
  const refused = (reason: FailureReason): void => {
    fail({ status: "failed", reason });
  };

  // The frame loads one document: its own, which `ready` answers for. A
  // `load` once it said so is its document's own (WebKit may fire that
  // before the page hears `ready`, or after), a link to a part of it
  // (WebKit fires one), or the page sending its frame to another address,
  // which the sandbox allows (Grasp's policy keeps it to the Apps'
  // addresses, core's security-headers.ts), where nothing of ours runs,
  // whatever it says. A browser doesn't say which, so the page asks the
  // frame at each: only the document it started answers (core's
  // page-frame.ts), and a frame that doesn't in a stage's time is
  // stopped. A `load` before `ready` (an empty frame's own) is none of
  // its document's.
  let listening: { origin: string; load: string } | undefined;
  // Once the page rendered, the frame answers at once: one that doesn't
  // in `stillThereMs` left, and is stopped and offered again promptly.
  // Until then the start's own time holds, as its first render may keep
  // it busy.
  let rendered = false;
  /** Asks the frame whether it is still the document `load` started, and stops it unless it answers. */
  const stillThere = async ({
    origin,
    load,
  }: {
    origin: string;
    load: string;
  }): Promise<void> => {
    const answered = stage(
      "mounted",
      (message) => isPong(message, () => frame.contentWindow, origin, load),
      window,
      stopped.signal,
      rendered ? stillThereMs : undefined
    );
    frame.contentWindow?.postMessage({ type: pageFramePing, load }, origin);
    try {
      await answered;
    } catch {
      fail({ status: "failed", reason: "left" });
    }
  };
  frame.addEventListener(
    "load",
    () => {
      if (listening !== undefined) {
        void stillThere(listening);
      }
    },
    { signal: stopped.signal }
  );

  const start = async (): Promise<void> => {
    // The frame's document holds the build core opened, so it loads once
    // core said which.
    const bundle = await inTime(
      "opened",
      link.retrying(source.open),
      source.openMs
    );
    took.openMs = since();
    opened = bundle;
    // Stopped meanwhile: nothing more is started, as nothing would stop it.
    if (stopped.signal.aborted) {
      return;
    }
    let running: Connected["running"];
    const framed = await startFrame(frame, bundle, stopped.signal, {
      ready: (load) => {
        took.readyMs = since();
        listening = { origin: bundle.frame.address, load };
      },
      ports: () => {
        // The person's acts in the frame, which the frame's bootstrap
        // reports on the bridge's own port, each before what the frame
        // asked after it (frame-acts.ts): read before the bridge is.
        const { port1, port2 } = new MessageChannel();
        const acts = frameActs(port1, window);
        // A file the App's page made itself, which the bootstrap hands
        // on the same port for a click on its download link: saved for
        // the person's act there, as the App's files are (page-saves.ts).
        cleanups.push(acts.close, madeFileSaves(port1, acts.gesture));
        // A save or a link asked for by the person in this frame: their
        // act there, which is the proof (frame-acts.ts).
        const connected = source.connect(link, bundle, refused, cleanups, {
          acted: acts.entry,
          take: acts.gesture,
        });
        ({ running } = connected);
        cleanups.push(
          openBridge(port1, connected.target, () => {
            fail({ status: "failed", reason: "disconnected" });
          })
        );
        return [port2];
      },
      posted: () => {
        onOpened(bundle.name);
      },
    });
    if (framed === "unsupported" || framed === "no-cookie") {
      fail({ status: "failed", reason: framed });
      return;
    }
    // Not let in (a key past its minute, an open refused): stopped at
    // once, for the person to try again, which opens anew.
    if (framed === "not-entered") {
      fail({ status: "failed", reason: "unknown" });
      return;
    }
    if (framed === "stopped") {
      return;
    }
    took.mountedMs = since();
    rendered = true;
    tell("running");
    onState({ status: "running" });
    // A check that ends the page stops its frame too, as any failure
    // does: no code of the page runs on behind the message.
    running?.((state) => {
      if (state.status === "failed" || state.status === "signed-out") {
        fail(state);
      } else {
        onState(state);
      }
    });
  };

  const run = async (): Promise<void> => {
    try {
      await start();
    } catch (error) {
      if (error instanceof StageTimeoutError) {
        fail(
          { status: "failed", reason: "timed-out" },
          error.stage === "ready"
        );
        return;
      }
      fail(
        authErrors.codeOf(error) === "auth.unauthenticated"
          ? { status: "signed-out" }
          : failedWith(error)
      );
    }
  };
  void run();

  return stop;
};

/**
 * What the page runs for the pages of `app`, for one frame: its bridge
 * reaches what is the page's alone (`appTarget`), and the page checks on
 * it while it runs.
 */
export const appPage = (
  app: string,
  confirm: ConfirmDecision,
  confirmLink: ConfirmLink,
  opening: PageOpening
): Omit<FrameSource<PageBundle>, "core"> => ({
  openMs: pageLimits.openMs,
  open: async (session) => await session.pages.open(app),
  connect: (link, bundle, refused, cleanups, { acted, take }) => {
    const build = buildOf(bundle);
    opening.pages?.(bundle.pages ?? []);
    // Core decides each link over the tab's own connection, for the build
    // the page opened and the person it was opened for; the person
    // confirms in the page's own dialog (page-links.ts).
    const links = linkOpener(
      {
        check: async (resource, url, signal) => {
          signal?.throwIfAborted();
          const { pages } = await link.session();
          return await pages.checkLink(app, build, resource, url);
        },
        open: async (resource, url, intent, signal) => {
          signal?.throwIfAborted();
          const { pages } = await link.session();
          return await pages.openLink(app, build, resource, url, intent);
        },
      },
      {
        take,
        active: () => navigator.userActivation.isActive,
        confirm: confirmLink,
        open: openOutside,
      }
    );
    // Saved by the page, on the person's click in the frame, from where
    // core says for the build the page opened (page-saves.ts).
    const saves = fileSaves({
      take,
      address: async (resource, file) =>
        await askingFor(
          link,
          bundle,
          refused
        )(async (pages) => await pages.saveFile(app, build, resource, file)),
    });
    cleanups.push(links.close, saves.close);
    return {
      target: appTarget(
        bundle,
        link,
        refused,
        confirm,
        links,
        opening,
        acted,
        saves,
        callHealth(opening.trouble, cleanups)
      ),
      // The App's version, as the tab's one subscription of it pushes it
      // (app-versions.ts, spec 11.5): no frame asks on a timer.
      running: (setState) => {
        const { version } = bundle;
        opening.shows?.({ appVersion: version });
        let updated = false;
        const frame = { open: true };
        // Asked again, after a pause that grows, while core can't answer
        // and the frame runs: no timer asks later in its place. Once the
        // connection is back, the App's version is followed again, and
        // its first push asks again (app-versions.ts).
        const recheck = async (): Promise<void> => {
          for (
            let attempt = 0;
            frame.open && attempt < recheckTries;
            attempt += 1
          ) {
            try {
              // oxlint-disable-next-line no-await-in-loop -- one ask at a time
              await checkDelivery(link, app, build, refused);
              return;
            } catch {
              // oxlint-disable-next-line no-await-in-loop -- one ask at a time
              await pauseFor(reconnectDelay(attempt));
            }
          }
        };
        const stop = link.followVersion(app, (push) => {
          if (push.type === "refused") {
            const error = Object.assign(new Error(push.error.message), {
              code: push.error.code,
            });
            // The person lost the App (it was unshared, or is gone): the
            // page stops, its frame emptied, as its calls would be
            // refused from now on. No new version is offered then.
            const code = refusalCode(error);
            if (code === "auth.unauthenticated") {
              setState({ status: "signed-out" });
            } else if (endingReason(code) !== undefined) {
              setState(failedWith(error));
            }
            return;
          }
          // Someone's access, or a build's release, may have dropped: a
          // page that asks for nothing more still holds what it was
          // handed, so this is when the page asks about its build.
          if (push.recheck) {
            void recheck();
          }
          // Once: the frame keeps the version it opened until it switches.
          if (!updated && push.version !== version) {
            updated = true;
            setState({ status: "updated" });
          }
        });
        cleanups.push(() => {
          frame.open = false;
          stop();
        });
      },
    };
  },
});

/**
 * Runs the pages of `app` in `frame`, and follows its App's current
 * version, and whether its build still gets the App's data (`runFrame`).
 */
export const runPage = (
  frame: HTMLIFrameElement,
  core: CoreConnection,
  app: string,
  onState: (state: PageState) => void,
  onOpened: (appName: string) => void,
  confirm: ConfirmDecision,
  confirmLink: ConfirmLink,
  opening: PageOpening
): (() => void) =>
  runFrame(
    frame,
    { ...appPage(app, confirm, confirmLink, opening), core },
    onState,
    onOpened
  );

/**
 * What the page hears of an App's draft (`DraftTold`), for the preview
 * open now to take (`runPreview`): the newest revision (`latest`), the
 * newest build of its preview core pushed (`built`), and who hears of
 * each newer one while a preview takes them.
 */
export interface DraftTellings {
  latest: number | undefined;
  /** The newest telling that carried a build (`DraftTold.preview`). */
  built: DraftTold | undefined;
  listener: ((told: DraftTold) => void) | undefined;
}

/** What the page around a preview hears of its frame, besides its state. */
export interface PreviewListeners {
  /** Each of the frame's calls answered, which may have written its test data. */
  called?: () => void;
  /**
   * The pages of the build the frame shows (`PreviewRefresh.pages`): the
   * one it opened on, a checkpoint's or a version's read-only, then each
   * build of the draft it takes; and whether its calls read sample data
   * (`PreviewRefresh.sampleData`), never of one read-only, which makes none.
   */
  pages?: (pages: readonly string[], sampleData?: boolean) => void;
  /**
   * The build the frame shows, once its page runs: the one it opened on,
   * then each it took. None for a start that failed, which showed nothing.
   */
  shows?: (at: PreviewAt) => void;
  /** What fails of its calls now (call-health.ts); null once nothing does. */
  trouble?: (trouble: CallTrouble | null) => void;
  /** The frame runs a newer build of the draft now. */
  moved?: () => void;
}

/**
 * What the page runs for a preview of the draft of `app`, for one frame
 * (`runPreview`), and `stateOf`, which says the frame's state to
 * `onState` with how the preview is over it (`PreviewHealth`), and what
 * `listeners` hear of it.
 */
export const previewPage = (
  { app, point, version }: PreviewOpening,
  location: FrameLocation,
  onState: (state: PageState) => void,
  tellings?: DraftTellings,
  listeners: PreviewListeners = {}
): {
  source: Omit<FrameSource<PreviewBundle>, "core">;
  stateOf: (state: PageState) => void;
} => {
  // Shown over `running` while it lasts: the frame shows the last version
  // that worked, or an earlier one while the newest is on its way.
  let health: PreviewHealth = "healthy";
  let running = false;
  const healthOf = (): PageState =>
    health === "healthy" ? { status: "running" } : { status: health };
  const stateOf = (state: PageState): void => {
    running = runs(state);
    onState(state.status === "running" ? healthOf() : state);
  };
  return {
    stateOf,
    source: {
      open: async (session) =>
        await session.apps.preview.open(app, point, version),
      openMs: pageLimits.previewOpenMs,
      // A preview reads no real data, but shows the draft's code and test
      // data to its builder alone: once they lose the App (removed from
      // it, or it unshared from them), the tab's one subscription of the
      // App's version says so, and the frame stops, emptied, as a running
      // page does. Read-only too, of a checkpoint or a version.
      connect: (link, bundle, refused, cleanups, { acted, take: clicked }) => {
        cleanups.push(
          link.followVersion(app, (push) => {
            const ending =
              push.type === "refused"
                ? endingReason(push.error.code)
                : undefined;
            if (ending !== undefined) {
              refused(ending);
            }
          })
        );
        listeners.pages?.(
          (bundle.refresh === undefined
            ? bundle.pages
            : bundle.refresh.pages) ?? [],
          bundle.refresh?.sampleData === true
        );
        let shown: PreviewAt =
          bundle.refresh === undefined
            ? bundle.revision
            : shownAt(bundle.refresh);
        let mounted = false;
        const shows = (): void => {
          mounted = true;
          listeners.shows?.(shown);
        };
        const calls = callHealth(listeners.trouble, cleanups);
        if (bundle.refresh === undefined || tellings === undefined) {
          return {
            target: previewTarget(
              link,
              bundle,
              location,
              refused,
              acted,
              undefined,
              calls
            ),
            running: shows,
          };
        }
        const moves: { to?: (at: PreviewAt) => void } = {};
        const updates = new PreviewUpdates(
          bundle.refresh,
          {
            health: (next) => {
              health = next;
              if (running) {
                onState(healthOf());
              }
            },
            reset: (why) => {
              onState(
                why === "full"
                  ? { status: "updated", full: true, why }
                  : { status: "updated", why }
              );
            },
            moved: (next) => {
              moves.to?.(next);
              calls.renewed(next);
              shown = next;
              if (mounted) {
                shows();
              }
              listeners.moved?.();
            },
            pages: (pages, sampleData) => {
              listeners.pages?.(pages, sampleData);
            },
          },
          {
            fallback: bundle.fallback === true,
            behind: bundle.behind === true,
          }
        );
        ({ health } = updates);
        let reopened = false;
        const target = previewTarget(
          link,
          bundle,
          location,
          refused,
          acted,
          {
            problem: () => {
              updates.problem();
            },
            called: gathered(
              pageLimits.requests,
              () => {
                listeners.called?.();
              },
              cleanups
            ),
            reopen: () => {
              if (reopened || !clicked()) {
                return;
              }
              reopened = true;
              updates.close();
              onState({ status: "updated", why: "retried" });
            },
            followUpdates: (toFrame) => {
              updates.follow(toFrame);
            },
            runningAt: () => updates.runningAt(),
          },
          calls
        );
        moves.to = target.moved;
        // What the draft's watch tells from now on, after what it told
        // while the frame opened: a build pushed then is taken now.
        const take = ({ revision, preview }: DraftTold): void => {
          if (preview === undefined) {
            updates.revise(revision);
          } else {
            updates.built(revision, preview);
          }
        };
        tellings.listener = take;
        updates.revise(tellings.latest ?? bundle.refresh.revision);
        if (tellings.built !== undefined) {
          take(tellings.built);
        }
        cleanups.push(() => {
          tellings.listener = undefined;
          updates.close();
        });
        return { target, running: shows };
      },
    },
  };
};

/**
 * Tells core how a preview's start went (`apps.preview.started`), for its
 * log: why it started, how many modules its frame loads, and whether core
 * staged its build for it.
 */
const reportStart = async (
  core: CoreConnection,
  app: string,
  start: FrameStart & { why: PreviewStartReason },
  bundle: PreviewBundle | undefined
): Promise<void> => {
  const { refresh, cold } = bundle ?? {};
  try {
    const { apps } = await core.session();
    await apps.preview.started(app, {
      ...start,
      ...(refresh === undefined
        ? {}
        : {
            modules: Object.keys(refresh.modules).length + refresh.kitOpened,
          }),
      ...(cold === true ? { cold } : {}),
    });
  } catch {
    // A report lost is a log line lost: nothing the person needs to hear.
  }
};

/**
 * Runs the pages of the draft of `app` in `frame`, as a preview
 * (`runFrame`), over the tab's connection `core`, at `location`: of the
 * draft's checkpoint `point`, or of the App's version `version`,
 * read-only. The draft as it is now takes each build of a newer revision
 * `tellings` pushes in the frame it has open (preview-updates.ts); one
 * that can't come in that way starts the frame afresh, as a new version
 * of an App does (`updated`). It starts on the open its route began as
 * the App became known (preview-opens.ts), if one is there for it, and
 * opens it itself otherwise. `listeners` hear each of the frame's calls
 * answered, and the pages of the build it shows (`previewPage`).
 */
export const runPreview = (
  frame: HTMLIFrameElement,
  core: CoreConnection,
  opening: PreviewOpening,
  location: FrameLocation,
  onState: (state: PageState) => void,
  onOpened: (appName: string) => void,
  why: PreviewStartReason,
  tellings?: DraftTellings,
  listeners?: PreviewListeners
): (() => void) => {
  const { source, stateOf } = previewPage(
    opening,
    location,
    onState,
    tellings,
    listeners
  );
  // Taken by the frame's first open, never by a frame stopped before it
  // opened (as React's first mount of it in development is): its open
  // opens afresh when there was none, or it failed, and so does each try
  // after.
  let tried = false;
  return runFrame(
    frame,
    {
      ...source,
      core,
      open: async (session) => {
        const early = tried ? undefined : takeEarlyOpen(core, opening);
        tried = true;
        return (await early) ?? (await source.open(session));
      },
      // Told on the tab's connection, not the frame's way to it, which a
      // start that failed has let go of already.
      started: (start, bundle) => {
        void reportStart(core, opening.app, { ...start, why }, bundle);
      },
    },
    stateOf,
    onOpened
  );
};
