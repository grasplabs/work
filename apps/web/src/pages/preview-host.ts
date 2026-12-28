import { appErrors } from "@grasp-os/shared/apps";
import type { DraftTold } from "@grasp-os/shared/drafts";
import { pageLimits } from "@grasp-os/shared/pages";
import type { PreviewStartReason } from "@grasp-os/shared/pages";
import { shownAt } from "@grasp-os/shared/previews";
import type { PreviewAt, PreviewBundle } from "@grasp-os/shared/previews";

import type { CoreConnection } from "../core/core-connection.ts";
import { inWords } from "../errors/error-words.ts";
import type { CallHealth, CallTold } from "./call-health.ts";
import { gathered } from "./gathered.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { callHealth, renewalAt, runFrame } from "./page-host.ts";
import type { FrameLocation, FrameSource, FrameStart } from "./page-host.ts";
import { refuseLinks } from "./page-links.ts";
import { endingReason, runs } from "./page-state.ts";
import type { FailureReason, PageState } from "./page-state.ts";
import { takeEarlyOpen } from "./preview-opens.ts";
import type { PreviewOpening } from "./preview-opens.ts";
import { PreviewUpdates } from "./preview-updates.ts";
import type { PreviewHealth } from "./preview-updates.ts";
import type { FrameLink } from "./tab-link.ts";

// A preview of an App's draft runs as an App's page does (page-host.ts),
// in the same frame, at the draft's own address: its calls run on the
// draft's preview in core, which has no side effects; what its page
// reports goes to the agent's next check of the draft, whoever's chat
// wrote it; and its calls on the App's workflow runs start nothing and
// find none.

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
   * build of the draft it takes.
   */
  pages?: (pages: readonly string[]) => void;
  /**
   * The build the frame shows, once its page runs: the one it opened on,
   * then each it took. None for a start that failed, which showed nothing.
   */
  shows?: (at: PreviewAt) => void;
  /** What fails of its calls now, and the last act a preview refused (call-health.ts). */
  trouble?: CallTold;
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
            : bundle.refresh.pages) ?? []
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
            pages: (pages) => {
              listeners.pages?.(pages);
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
