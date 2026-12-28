import type { LinkDecision } from "@grasp-os/shared/app-links";
import { decisionErrors } from "@grasp-os/shared/decisions";
import { authErrors } from "@grasp-os/shared/errors";
import { outOfForce } from "@grasp-os/shared/in-force";
import { pageFramePing, pageLimits } from "@grasp-os/shared/pages";
import type {
  PageBuild,
  PageBundle,
  PageDelivery,
  PreviewStart,
} from "@grasp-os/shared/pages";
import type { PreviewAt } from "@grasp-os/shared/previews";

import type { CoreConnection } from "../core/core-connection.ts";
import { reconnectDelay, wait as pauseFor } from "../core/core.ts";
import { loadAnewForFailedStart } from "../core/newer-build.ts";
import type { PendingConfirmation } from "../decisions/decision-confirmation.tsx";
import { inWords } from "../errors/error-words.ts";
import { CallHealth } from "./call-health.ts";
import type { CallTold } from "./call-health.ts";
import { frameActs } from "./frame-acts.ts";
import { StageTimeoutError, inTime, isPong, stage } from "./frame-stages.ts";
import { startFrame } from "./frame-start.ts";
import { gathered } from "./gathered.ts";
import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { linkOpener, openOutside } from "./page-links.ts";
import type { LinkOpener } from "./page-links.ts";
import { fileSaves, madeFileSaves } from "./page-saves.ts";
import type { FileSaves } from "./page-saves.ts";
import { endingReason, failedWith, refusalCode } from "./page-state.ts";
import type { FailureReason, PageState } from "./page-state.ts";
import { tabLink } from "./tab-link.ts";
import type { FrameLink } from "./tab-link.ts";

// The page's side of an App's page. The page runs in a sandboxed frame
// at its App's own address (core's apps/pages/frame/document.ts and
// apps/pages/address-route.ts), whose document core serves for the one build
// it handed the page, and which runs that build's modules and nothing else.
// The frame reaches its App itself, at that address, as the person its cookie
// names: its calls, live queries, streams, files and problems never pass
// through the page (runtime/src/app/page/frame-link.ts). The page hands it a
// Cap'n Web bridge over a `MessagePort` for what is the page's alone
// (page-bridge.ts): a decision the person confirms in the page's own dialog,
// a link the page opens, a key that renews the frame's cookie once the
// session it named ended, core's refusals in the person's words, and where
// the page's address is.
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
// (core's apps/pages/delivery.ts), read on every call and push. So a page of a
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
// calls run in the version current now, as that version's own validators
// accept them (core's apps/functions/functions.ts, `publicFunctionOf`).

/** How long a rendered frame has to answer whether it is still the document its start loaded. */
const stillThereMs = 2000;

/**
 * How many times the page asks core about a frame's build when the App's
 * version subscription says access may have dropped, while core can't
 * answer: each after a pause that grows (`reconnectDelay`).
 */
const recheckTries = 6;

/**
 * `value` as what core's call takes: the frame's input, passed on as it is
 * for core to check, as `call` passes its arguments.
 */
const forCore = (value: unknown): never =>
  // SAFETY: core checks every value a page sends (apps/pages/rpc.ts); the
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
export const renewalAt = async (
  link: FrameLink,
  address: string
): Promise<string> => {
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
  /** What fails of its calls now, and the last act a preview refused (call-health.ts). */
  trouble?: CallTold;
}

/**
 * Asks the person whether to open `link`, in the page's own dialog, which
 * shows its origin (ASCII) and the whole URL; rejects while another
 * question waits.
 */
export type ConfirmLink = (link: LinkDecision) => Promise<boolean>;

/**
 * Asks the person, in Grasp's own dialog outside the frame, to confirm an
 * answer a page asked to give (decisions/decision-confirmation.tsx): whether
 * they did.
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
export const callHealth = (
  tell: CallTold | undefined,
  cleanups: (() => void)[]
): CallHealth =>
  new CallHealth(
    gathered<Parameters<CallTold>>(
      pageLimits.requests,
      (trouble, refused) => {
        tell?.(trouble, refused);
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
  /** Takes the person's click in the frame for a save, if they made one. */
  take: () => boolean;
}

/** What a frame runs, and what its bridge reaches. */
export interface FrameSource<Bundle extends FrameCode> {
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
export const runFrame = <Bundle extends FrameCode>(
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
  // addresses, core's http/security-headers.ts), where nothing of ours runs,
  // whatever it says. A browser doesn't say which, so the page asks the
  // frame at each: only the document it started answers (core's
  // apps/pages/frame/document.ts), and a frame that doesn't in a stage's time
  // is stopped. A `load` before `ready` (an empty frame's own) is none of its
  // document's.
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
        // A save asked for by the person in this frame: their act there, which is the proof (frame-acts.ts).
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
        open: async (resource, url, signal) => {
          signal?.throwIfAborted();
          const { pages } = await link.session();
          return await pages.openConfirmedLink(app, build, resource, url);
        },
      },
      {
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
