import { linkErrors } from "@grasp-os/shared/app-links";
import { decisionErrors } from "@grasp-os/shared/decisions";
import { pageSandbox } from "@grasp-os/shared/pages";
import type { PreviewStartReason } from "@grasp-os/shared/pages";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Heading } from "@grasp-os/ui/components/heading";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useBlocker } from "@tanstack/react-router";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, Ref } from "react";

import type { CoreConnection } from "../core-connection.ts";
import type { DraftHeard } from "../drafts/use-draft.ts";
import { inWords } from "../error-words.ts";
import { DecisionConfirmDialog } from "../inbox/decision-confirmation.tsx";
import type { PendingConfirmation } from "../inbox/decision-confirmation.tsx";
import { LinkConfirmDialog } from "../link-confirmation.tsx";
import type { PendingLink } from "../link-confirmation.tsx";
import { useCore } from "../use-core.ts";
import { FrameCover, FrameLoading } from "./frame-cover.tsx";
import { FrameFailure } from "./frame-failure.tsx";
import { frameQuestions } from "./frame-questions.ts";
import type { Asked } from "./frame-questions.ts";
import { afterStart } from "./frame-restart.ts";
import { LeaveConfirmDialog } from "./leave-confirm-dialog.tsx";
import { frameLocation, locationHold, pageAt } from "./location-hold.ts";
import type { LocationHold } from "./location-hold.ts";
import { runPreview, runPage } from "./page-host.ts";
import type { DraftTellings, FrameLocation, PageState } from "./page-host.ts";

/**
 * What a frame's page asks the person to confirm: a decision's answer,
 * or a link to open. One gate for both (frame-questions.ts): one dialog at
 * a time.
 */
type FrameQuestion =
  | { readonly kind: "decision"; readonly review: PendingConfirmation }
  | { readonly kind: "link"; readonly link: PendingLink };

/** Printed, the page is the page alone: the bar over it stays off the paper. */
const PRINT = "@media print";

/**
 * A narrow workspace bar, where the preview's controls give way too
 * (preview-controls.tsx); never a frame's own bar, which is no container.
 */
const NARROW_BAR = "@container bar (width < 42rem)";

const styles = stylex.create({
  // The room the bar has free and no more: none of its own to start
  // from (`flexBasis`), so it takes nothing from what stands beside it
  // as it comes and goes; up against the bar's end, its words cut short
  // where the room runs out.
  status: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space[2],
    minWidth: 0,
  },
  // Its mark's own room, which the name gives up before the two overlap.
  marked: { minWidth: size.iconSm },
  mark: { display: "flex", flexShrink: 0, [iconVars.size]: size.iconSm },
  // Where the workspace's bar is narrow (item-shell.tsx), the status's
  // words give way to its mark, said to a screen reader still.
  words: {
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    position: { default: "static", [NARROW_BAR]: "absolute" },
    width: { default: "auto", [NARROW_BAR]: size.hairline },
    height: { default: "auto", [NARROW_BAR]: size.hairline },
    clipPath: { default: "none", [NARROW_BAR]: "inset(50%)" },
  },
  // The bar over a frame: a hairline under it, never on paper.
  bar: {
    display: { default: "flex", [PRINT]: "none" },
    alignItems: "center",
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  chrome: { gap: space[2], padding: space[3] },
  barEnd: { display: "flex", flexGrow: 1, justifyContent: "flex-end" },
  page: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // What failed takes the whole canvas, its backdrop edge to edge, as a
  // page that failed takes the card (frame/page-states.tsx).
  failure: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  frame: { flexGrow: 1, width: "100%", borderWidth: 0 },
  hidden: { display: "none" },
});

/**
 * The refusal of a question asked while it may not be, by its kind, in
 * the page's words for its code.
 */
const pausedFor = (question: FrameQuestion): Error =>
  inWords(
    question.kind === "decision"
      ? decisionErrors.create("decision.asking_paused")
      : linkErrors.create("link.asking_paused")
  );

/**
 * What a frame is doing with a page that runs, besides showing it: its
 * preview fixing a problem, or showing an earlier build while the newest
 * comes (`behind`), or a new version waiting for its unsaved edits
 * (`updated`), or what its preview just did by itself: started afresh,
 * having taken what one frame takes (`started-again`).
 */
export type FrameStatus = "fixing" | "behind" | "updated" | "started-again";

/** What a frame in `state` is doing besides showing its page, if anything. */
const statusOf = (state: PageState): FrameStatus | undefined =>
  state.status === "fixing" ||
  state.status === "behind" ||
  state.status === "updated"
    ? state.status
    : undefined;

/**
 * Whether a frame still says its preview started afresh by itself
 * (`started-again`), once its page is in `next`: from a start of its
 * own until the page does anything else.
 */
const saysStartedAgain = (said: boolean, next: PageState): boolean =>
  next.status === "updated"
    ? next.full === true
    : said && (next.status === "running" || next.status === "loading");

/** What a frame in `state` is doing besides showing its page, saying what its preview did by itself too. */
const frameStatusOf = (
  state: PageState,
  startedAgain: boolean
): FrameStatus | undefined =>
  statusOf(state) ?? (startedAgain ? "started-again" : undefined);

/** What a frame says of `status`; nothing while it does none of them. */
const useStatusWords = (
  status: FrameStatus | undefined
): string | undefined => {
  const { t } = useLingui();
  if (status === "fixing") {
    // Calm, and never what went wrong: the agent hears that.
    return t`Fixing a problem…`;
  }
  if (status === "behind") {
    // The page shown is the last that built: the newest comes in place.
    return t`Your changes are coming…`;
  }
  if (status === "updated") {
    // Only a page holding unsaved edits shows this: one with nothing
    // to lose switches at once.
    return t`A new version is ready: it opens once your changes are saved.`;
  }
  if (status === "started-again") {
    // Why the preview reloaded by itself, until the next change comes.
    return t`The preview started again to stay fast after many changes.`;
  }
  return undefined;
};

/** Whether the page runs: as it is, or while its preview works on it. */
const runs = (state: PageState): boolean =>
  state.status === "running" ||
  state.status === "fixing" ||
  state.status === "behind";

/**
 * What a frame is doing (`status`), in a bar beside the page, never over
 * it: a mark (a spinner while its preview works on what it shows) and a
 * few words. Always there, empty while it does nothing, so a screen reader
 * hears each change; it takes only room the bar has free, so nothing
 * moves as it comes and goes.
 */
export const FrameStatusLine = ({
  status,
}: {
  status: FrameStatus | undefined;
}) => {
  const words = useStatusWords(status);
  return (
    <output
      {...stylex.props(styles.status, status !== undefined && styles.marked)}
    >
      {status === undefined ? null : (
        <span {...stylex.props(styles.mark)}>
          {status === "updated" || status === "started-again" ? (
            <Icon icon={InfoIcon} />
          ) : (
            <Spinner />
          )}
        </span>
      )}
      {words === undefined ? null : (
        <span {...stylex.props(styles.words)}>
          <Text as="span" size="xs" color="muted">
            {words}
          </Text>
        </span>
      )}
    </output>
  );
};

/**
 * What a frame runs: the pages of App `app`, or, with `preview`, a
 * preview of the App's draft. Plain values, so the frame starts again only
 * when one of them changes, never because the page drew itself again.
 */
interface FrameSource {
  app: string;
  preview?: true;
  /** With `preview`: the draft's checkpoint to preview, read-only. */
  point?: number;
  /** With `preview`: the App's version to preview, read-only. */
  version?: number;
}

/**
 * Starts what `source` names in `frame`, a page over the tab's
 * connection `core`; returns what stops it.
 */
const start = (
  frame: HTMLIFrameElement,
  core: CoreConnection,
  { app, preview, point, version }: FrameSource,
  onState: (state: PageState) => void,
  onOpened: (appName: string) => void,
  confirm: (review: PendingConfirmation) => Promise<boolean>,
  confirmLink: (link: PendingLink) => Promise<boolean>,
  location: FrameLocation,
  leaveGuard: (guarded: boolean) => void,
  tellings: DraftTellings,
  why: PreviewStartReason,
  called: () => void
): (() => void) =>
  preview === undefined
    ? runPage(frame, core, app, onState, onOpened, confirm, confirmLink, {
        location,
        leaveGuard,
        afresh: why === "unloaded",
      })
    : runPreview(
        frame,
        core,
        {
          app,
          ...(point === undefined ? {} : { point }),
          ...(version === undefined ? {} : { version }),
        },
        location,
        onState,
        onOpened,
        why,
        tellings,
        called
      );

/**
 * Starts what `source` names in `frame`, as `start` does, with the
 * questions its page asks shown through `onAsk` (frame-questions.ts);
 * returns what stops it. Once the frame stops (taken down, failed,
 * signed out), its question waiting ends unconfirmed, so no decision of a
 * page that is gone, or of someone else, stays on the page.
 */
const startAsking = (
  frame: HTMLIFrameElement,
  core: CoreConnection,
  source: FrameSource,
  onState: (state: PageState) => void,
  onOpened: (appName: string) => void,
  onAsk: (asked: Asked<FrameQuestion> | null) => void,
  location: LocationHold,
  leaveGuard: (guarded: boolean) => void,
  tellings: DraftTellings,
  why: PreviewStartReason,
  called: () => void
): (() => void) => {
  const questions = frameQuestions<FrameQuestion>(onAsk, Date.now, pausedFor);
  const stop = start(
    frame,
    core,
    source,
    (state) => {
      if (state.status === "failed" || state.status === "signed-out") {
        questions.end();
      }
      onState(state);
    },
    onOpened,
    async (review) => await questions.confirm({ kind: "decision", review }),
    async (link) => await questions.confirm({ kind: "link", link }),
    frameLocation(location),
    leaveGuard,
    tellings,
    why,
    called
  );
  return () => {
    questions.end();
    stop();
    location.toFrame = undefined;
    // A start that stopped (reloaded, or its App changed) holds no
    // edits; the next one says when its own forms do.
    leaveGuard(false);
  };
};

interface FrameProps extends FrameSource {
  /**
   * With `preview`: what the page heard of the App's draft, its newest
   * revision and its preview's newest build (`DraftHeard`), which the
   * preview open in the frame takes as it changes, without starting
   * again (page-host.ts `runPreview`).
   */
  told?: DraftHeard | undefined;
  /** Why it starts (`PreviewStartReason`): what a preview's start logs. */
  why: PreviewStartReason;
  /** With `preview`: told of each call of its page answered, which may have written its test data. */
  onCalled?: (() => void) | undefined;
  title: string;
  onState: (state: PageState) => void;
  onOpened: (appName: string) => void;
  /** Shows the question waiting in its dialog, or takes it away. */
  onAsk: (asked: Asked<FrameQuestion> | null) => void;
  /** Where in the App the frame is (`LocationHold`). */
  location: { readonly current: LocationHold };
  /** Whether the pages hold unsaved edits now. */
  onGuard: (guarded: boolean) => void;
  /** Out of sight: its page failed, and what failed shows in its place. */
  hidden: boolean;
  /** Which start of the page's frame it is. */
  ofStart: number;
  /**
   * Whether start `which` is still the page's own: what a start before
   * says once a fresh one began, or once the page is gone (a message
   * queued for it, its timers, its teardown), is said to nobody.
   */
  counts: (which: number) => boolean;
}

/**
 * The sandboxed frame itself, at its App's own address. Its document is
 * set once the page listens for it (page-host.ts); a new element is a
 * fresh start.
 */
const Frame = ({
  app,
  preview,
  point,
  version,
  told,
  why,
  onCalled,
  title,
  onState,
  onOpened,
  onAsk,
  location,
  onGuard,
  hidden,
  ofStart: own,
  counts,
}: FrameProps) => {
  const core = useCore();
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  // Read as each call is answered, not a reason to start again.
  const calledTo = useRef(onCalled);
  useEffect(() => {
    calledTo.current = onCalled;
  }, [onCalled]);
  // Read by the start, not a reason to start again: one object for the
  // frame's whole life, which each newer telling is passed on through.
  const tellings = useRef<DraftTellings>({
    latest: told?.revision,
    built: told?.built,
    listener: undefined,
  });
  useEffect(() => {
    if (told === undefined) {
      return;
    }
    const heard = tellings.current;
    heard.latest = told.revision;
    heard.listener?.({ revision: told.revision });
    if (told.built !== undefined && told.built !== heard.built) {
      heard.built = told.built;
      heard.listener?.(told.built);
    }
  }, [told]);
  useEffect(
    () =>
      frame
        ? startAsking(
            frame,
            core,
            {
              app,
              ...(preview === undefined ? {} : { preview }),
              ...(point === undefined ? {} : { point }),
              ...(version === undefined ? {} : { version }),
            },
            (state) => {
              if (counts(own)) {
                onState(state);
              }
            },
            (appName) => {
              if (counts(own)) {
                onOpened(appName);
              }
            },
            (asked) => {
              if (counts(own)) {
                onAsk(asked);
              }
            },
            location.current,
            (guarded) => {
              if (counts(own)) {
                onGuard(guarded);
              }
            },
            tellings.current,
            why,
            () => {
              calledTo.current?.();
            }
          )
        : undefined,
    [
      why,
      frame,
      core,
      app,
      preview,
      point,
      version,
      onState,
      onOpened,
      onAsk,
      location,
      onGuard,
      own,
      counts,
    ]
  );
  return (
    <iframe
      {...stylex.props(hidden ? styles.hidden : styles.frame)}
      ref={setFrame}
      referrerPolicy="no-referrer"
      sandbox={pageSandbox}
      title={title}
    />
  );
};

/**
 * Asks once, when another version of the App went live while its
 * page holds unsaved edits or a change it hasn't heard back about,
 * whether to save first, the page switching once nothing is left
 * unsaved, or to switch now (spec 11.5, 10.7.7): in Grasp's own dialog,
 * which the page can't draw over or answer.
 */
const UpdateConfirmDialog = ({
  open,
  onSaveFirst,
  onSwitch,
}: {
  open: boolean;
  onSaveFirst: () => void;
  onSwitch: () => void;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (!next) {
          onSaveFirst();
        }
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`A new version of this App is ready`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`It has changes that aren't saved, or a change it hasn't heard back about. Save them first and it switches once they are, or switch now and lose what isn't saved.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Save first`}</AlertDialogCancel>
          {/* Switching loses what isn't saved: the danger answer. */}
          <AlertDialogAction onClick={onSwitch} variant="destructive">
            {t`Switch now`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * Where a page stands on a new version of its App: none offered, the
 * person asked (`UpdateConfirmDialog`), or saving first.
 */
type Update = "none" | "asking" | "saving";

/**
 * The bar over a frame: the page's own chrome, `label` and the App's
 * name, which say an App drew what's below (`chrome`); or none, in the
 * App's workspace, whose own bar names the App already and says what the
 * page is doing (`bare`, `onStatus`).
 */
type FrameBar = { kind: "chrome"; label?: string } | { kind: "bare" };

/**
 * What a page around a frame does that would drop it, as Reload does by
 * starting it afresh: `drop` runs `go` at once, or, while the frame's page
 * holds unsaved edits or a change it hasn't heard back about, once the
 * person confirms in the dialog leaving the page asks with
 * (`LeaveConfirmDialog`). Staying keeps the frame as it is.
 */
export interface FrameGuard {
  drop: (go: () => void) => void;
}

/** Runs `go`, which drops the frame `guard` holds, as its guard lets it (`FrameGuard`); at once with no frame. */
export const dropFrame = (guard: FrameGuard | null, go: () => void): void => {
  if (guard === null) {
    go();
    return;
  }
  guard.drop(go);
};

/**
 * The one dialog that asks before a frame holding edits goes: leaving the
 * page (`leaving`, the router's blocker), or the page around it dropping
 * the frame (`ref`'s `drop`, its Reload), which runs what it was given
 * once the person leaves, and nothing if they stay.
 */
const useLeaveDialog = (
  ref: Ref<FrameGuard> | undefined,
  holdsEdits: boolean,
  leaving: {
    status: string;
    proceed?: (() => void) | undefined;
    reset?: (() => void) | undefined;
  }
): { open: boolean; onLeave: () => void; onStay: () => void } => {
  const [dropping, setDropping] = useState<() => void>();
  useImperativeHandle(ref, () => ({
    drop: (go) => {
      if (holdsEdits) {
        setDropping(() => go);
        return;
      }
      go();
    },
  }));
  return {
    open: leaving.status === "blocked" || dropping !== undefined,
    onLeave: () => {
      if (dropping === undefined) {
        leaving.proceed?.();
        return;
      }
      setDropping(undefined);
      dropping();
    },
    onStay: () => {
      setDropping(undefined);
      leaving.reset?.();
    },
  };
};

/** Fix with Grasp for the frame `ended` at `path`, when it is offered. */
const fixOf = (
  onFix: FrameFix | undefined,
  ended: Extract<PageState, { status: "failed" | "signed-out" }>,
  path: string
): (() => void) | undefined =>
  onFix === undefined
    ? undefined
    : () => {
        onFix(ended, path);
      };

/** The bar over a frame (`FrameBar`), with what it says of its page. */
const FrameTop = ({
  bar,
  embedded,
  appName,
  status,
}: {
  bar: FrameBar;
  embedded: boolean;
  appName: string;
  status: FrameStatus | undefined;
}) => {
  if (bar.kind === "bare") {
    return null;
  }
  return (
    <header {...stylex.props(styles.bar, styles.chrome)}>
      {bar.label === undefined ? null : <Badge>{bar.label}</Badge>}
      <Heading level={embedded ? 2 : 1} size="2xs">
        {appName}
      </Heading>
      <span {...stylex.props(styles.barEnd)}>
        <FrameStatusLine status={status} />
      </span>
    </header>
  );
};

/** What covers a frame while it starts: a preview, or an App's page. */
const FrameStarting = ({ preview }: { preview: boolean }) => {
  const { t } = useLingui();
  return (
    <FrameLoading
      label={preview ? t`Preparing the preview` : t`Loading the app`}
    />
  );
};

/** What covers a frame in `state`: while it starts, `FrameStarting`. */
const startingCover = (state: PageState, preview: boolean): ReactNode =>
  state.status === "loading" ? <FrameStarting preview={preview} /> : null;

/**
 * What `source` names, running in a sandboxed frame, under its `bar`.
 * A page can draw anything in its frame, a fake sign-in prompt too; the
 * chrome is how a person tells the App's part from Grasp's. It doesn't
 * print: printed, the page is the page alone, filling the paper, and the
 * page's own print styles decide what's on it. Once the page failed, or
 * its person signed out, what happened shows where the page was
 * (`FrameFailure`), with Fix with Grasp (`onFix`, given the path the
 * page was at) where the preview's draft broke it.
 */
const FramedPage = ({
  source,
  told,
  startWhy = "opened",
  onCalled,
  title,
  bar,
  embedded,
  at,
  onMoved,
  ownPath,
  onReload,
  onEnded,
  onRunning,
  onFix,
  onStatus,
  name,
  ref,
}: {
  source: FrameSource;
  /** The App's name where the page knows it already (`PageFrameProps`). */
  name?: string;
  /** The App's preview's: what the page heard of its draft (`FrameProps`). */
  told?: DraftHeard | undefined;
  /** Why its first start starts (`PreviewStartReason`): opened, unless the person started it again. */
  startWhy?: PreviewStartReason;
  /** The App's preview's: told of each call of its page answered (`FrameProps`). */
  onCalled?: (() => void) | undefined;
  title: string;
  bar: FrameBar;
  embedded: boolean;
  /**
   * Where the page's address says the App is: `/` for its first route,
   * and `/` without one; undefined while the page is on its way elsewhere,
   * which the frame doesn't follow.
   */
  at?: string | undefined;
  /** Told where the App's router went, for the page to carry in its address. */
  onMoved?: (href: string, push: boolean) => void;
  /**
   * Whether the page going to `pathname` stays on this App's own page:
   * its router's moves, which unsaved edits never block.
   */
  ownPath?: (pathname: string) => boolean;
  onReload?: () => void;
  onEnded?: PageEnded;
  /** Told each time the page started and runs. */
  onRunning?: () => void;
  onFix?: FrameFix;
  /** Told what the page is doing besides showing itself, and of none once the frame goes. */
  onStatus?: (status?: FrameStatus) => void;
  /** What a page around it does that would drop the frame (`FrameGuard`). */
  ref?: Ref<FrameGuard> | undefined;
}) => {
  const revision = told?.revision;
  const [state, setState] = useState<PageState>({ status: "loading" });
  // That the preview started afresh by itself, having taken what one
  // frame takes: said until the page does anything else.
  const [startedAgain, setStartedAgain] = useState(false);
  const status = frameStatusOf(state, startedAgain);
  useEffect(() => {
    onStatus?.(status);
    return () => {
      onStatus?.();
    };
  }, [onStatus, status]);
  // Told once the page failed or its person signed out: the frame is
  // emptied then, and whatever holds it may let it go.
  const endedTo = useRef(onEnded);
  useEffect(() => {
    endedTo.current = onEnded;
  }, [onEnded]);
  const runningTo = useRef(onRunning);
  useEffect(() => {
    runningTo.current = onRunning;
  }, [onRunning]);
  useEffect(() => {
    if (state.status === "failed" || state.status === "signed-out") {
      endedTo.current?.(state);
    }
    // Fixing a problem, or behind its newest, its page runs all the same.
    if (runs(state)) {
      runningTo.current?.();
    }
  }, [state]);
  const [appName, setAppName] = useState(() => name ?? "");
  // Each start of the frame, and why it starts (`PreviewStartReason`):
  // a new start is a new frame element.
  const [attempt, setAttempt] = useState<{
    count: number;
    why: PreviewStartReason;
  }>({ count: 0, why: startWhy });
  const [asked, setAsked] = useState<Asked<FrameQuestion> | null>(null);
  const question = asked?.review;
  // Whether a form of the page holds unsaved edits or an unknown
  // outcome: leaving the page then, however the page leaves it, is
  // confirmed once, in Grasp's own dialog (spec 10.7.7).
  const [guarded, setGuarded] = useState(false);
  // The same, and where the page stands on a new version, as the
  // frame's callbacks read them when they come, between renders.
  const guardedNow = useRef(false);
  const [update, setUpdate] = useState<Update>("none");
  const updateNow = useRef<Update>("none");
  // Why the start waiting for its page's edits starts (`PreviewStartReason`).
  const updateWhy = useRef<PreviewStartReason>("version");
  // A failed or signed-out page is emptied: nothing of it is left to lose.
  const holdsEdits = guarded && (runs(state) || state.status === "updated");
  const leaveDialog = useLeaveDialog(
    ref,
    holdsEdits,
    useBlocker({
      shouldBlockFn: ({ next }) =>
        holdsEdits && ownPath?.(next.pathname) !== true,
      enableBeforeUnload: () => holdsEdits,
      withResolver: true,
    })
  );
  // Where in the App the frame is: kept for the frame's whole life, so
  // drawing the page again restarts nothing, and a fresh start opens
  // where the last one was.
  const location = useRef<LocationHold>(locationHold(at ?? "/"));
  // Where the App's router is, as the bar shows it.
  const [path, setPath] = useState(at ?? "/");
  useEffect(() => {
    location.current.moved = (href, push) => {
      setPath(href);
      onMoved?.(href, push);
    };
  }, [onMoved]);
  // The page's address moved on its own (Back, Forward, a link of the
  // page's): the frame's router follows, never its own move coming back
  // (location-hold.ts).
  useEffect(() => {
    if (at !== undefined) {
      pageAt(location.current, at);
      setPath(location.current.href);
    }
  }, [at]);

  const reloadTo = useRef(onReload);
  useEffect(() => {
    reloadTo.current = onReload;
  }, [onReload]);
  // The App's preview's: the draft's revision as the frame's start began
  // (`afterStart`).
  const startedAt = useRef(revision);
  // The newest revision, as `reload` reads it when it comes: never a
  // reason to start the frame again by itself.
  const revisionNow = useRef(revision);
  useEffect(() => {
    revisionNow.current = revision;
  }, [revision]);

  const showUpdate = (next: Update) => {
    updateNow.current = next;
    setUpdate(next);
  };
  // The start whose frame is the page's own (`attempt`), raised as a fresh
  // one begins, and whether the page is still there: what a start before
  // says once a fresh one began (a message queued for it, its timers, its
  // teardown), or once the page went, is said to nobody (`Frame`). Set as
  // the page commits, before any frame of it starts.
  const starts = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const counts = (which: number) => mounted.current && starts.current === which;
  // A fresh start of the frame, for `why`: nothing of the start before is
  // the page's any more, not its question (which its teardown refuses),
  // its unsaved edits, or what it would still say.
  const startAfresh = (why: PreviewStartReason) => {
    starts.current += 1;
    setState({ status: "loading" });
    setAttempt({ count: starts.current, why });
    setAsked(null);
    guardedNow.current = false;
    setGuarded(false);
    reloadTo.current?.();
  };
  // A fresh start of the frame, on the version current now, for `why`:
  // nothing is offered any more.
  const reload = (why: PreviewStartReason) => {
    showUpdate("none");
    startedAt.current = revisionNow.current;
    startAfresh(why);
  };
  // The App's preview that failed (its first build didn't build, its
  // page wasn't there, it didn't start in time) takes no updates: only a
  // running frame follows the draft's revisions. So a newer revision
  // starts it afresh (`afterStart`), as a draft that fixes it should
  // show; one that runs takes it in place.
  useEffect(() => {
    const next = afterStart(state, revision, startedAt.current);
    startedAt.current = next.startedAt;
    if (next.afresh) {
      // As `startAfresh`, from here: nothing was offered to a failed
      // start, which holds no question or edits.
      starts.current += 1;
      setState({ status: "loading" });
      setAttempt({ count: starts.current, why: "failed" });
      reloadTo.current?.();
    }
  }, [state, revision]);
  // Another version went live: a page with nothing unsaved switches
  // at once; one holding edits asks once first (spec 11.5). A frame that
  // couldn't load a module of its page (`unloaded`) starts afresh as one
  // does, once a start: a start that is that fresh one fails instead
  // (page-host.ts `runFrame`). With nothing unsaved, at once; while the
  // page holds edits, once they are saved, never losing them, as a new
  // version waits for them once the person chose to save first; while a
  // new version waits already, its start is the fresh one.
  const changeState = (next: PageState) => {
    if (next.status === "unloaded") {
      if (updateNow.current !== "none") {
        return;
      }
      if (guardedNow.current) {
        updateWhy.current = "unloaded";
        showUpdate("saving");
        return;
      }
      reload("unloaded");
      return;
    }
    setStartedAgain((said) => saysStartedAgain(said, next));
    if (next.status === "updated") {
      updateWhy.current = next.why ?? "version";
    }
    if (next.status === "updated" && !guardedNow.current) {
      reload(updateWhy.current);
      return;
    }
    if (next.status === "updated") {
      showUpdate("asking");
    }
    // Stopped (its person lost the App, its release was revoked, or the
    // session ended): nothing is offered any more, and nothing reloads.
    if (next.status === "failed" || next.status === "signed-out") {
      showUpdate("none");
    }
    setState(next);
  };
  // Nothing left unsaved while a new version waits: it switches now.
  const changeGuard = (next: boolean) => {
    guardedNow.current = next;
    setGuarded(next);
    if (!next && updateNow.current !== "none") {
      reload(updateWhy.current);
    }
  };
  const ended =
    state.status === "failed" || state.status === "signed-out"
      ? state
      : undefined;
  return (
    <div {...stylex.props(styles.page)}>
      <FrameTop
        appName={appName}
        bar={bar}
        embedded={embedded}
        status={status}
      />
      <DecisionConfirmDialog
        onCancel={(review) => {
          if (question?.kind === "decision" && question.review === review) {
            asked?.settle(false);
          }
        }}
        onConfirm={(review) => {
          if (question?.kind === "decision" && question.review === review) {
            asked?.settle(true);
          }
        }}
        pending={question?.kind === "decision" ? question.review : undefined}
        source="page"
      />
      <LinkConfirmDialog
        onCancel={(review) => {
          if (question?.kind === "link" && question.link === review) {
            asked?.settle(false);
          }
        }}
        onConfirm={(review) => {
          if (question?.kind === "link" && question.link === review) {
            asked?.settle(true);
          }
        }}
        pending={question?.kind === "link" ? question.link : undefined}
      />
      <UpdateConfirmDialog
        onSaveFirst={() => {
          showUpdate("saving");
        }}
        onSwitch={() => {
          reload(updateWhy.current);
        }}
        open={update === "asking" && state.status === "updated"}
      />
      <LeaveConfirmDialog {...leaveDialog} />
      {/* Never the blank frame: covered from the first moment until its
          page runs, or what failed shows in its place. */}
      <FrameCover cover={startingCover(state, source.preview === true)}>
        {ended === undefined ? null : (
          <div {...stylex.props(styles.failure)}>
            <FrameFailure
              onFix={fixOf(onFix, ended, path)}
              onRetry={() => {
                reload("retried");
              }}
              preview={source.preview === true}
              state={ended}
            />
          </div>
        )}
        <Frame
          app={source.app}
          hidden={ended !== undefined}
          location={location}
          onAsk={setAsked}
          onGuard={changeGuard}
          key={attempt.count}
          ofStart={attempt.count}
          counts={counts}
          why={attempt.why}
          {...(onCalled === undefined ? {} : { onCalled })}
          onOpened={setAppName}
          onState={changeState}
          title={title}
          {...(source.preview === undefined ? {} : { preview: source.preview })}
          {...(source.point === undefined ? {} : { point: source.point })}
          {...(source.version === undefined ? {} : { version: source.version })}
          told={told}
        />
      </FrameCover>
    </div>
  );
};

interface PageFrameProps {
  app: string;
  /**
   * The App's name where the page knows it already: its bar says it from
   * the first moment, a failure before its build opened included.
   */
  name?: string | undefined;
  /** Where the page's address says the App is: `/` for its first route. */
  at?: string | undefined;
  /** Told where the App's router went, for the page to carry in its address. */
  onMoved?: (href: string, push: boolean) => void;
  /** Whether the page going to `pathname` stays on the App's own page. */
  ownPath?: (pathname: string) => boolean;
  /**
   * Inside a page with a heading of its own (the App's page): the App's
   * name is a second-level heading, not the page's.
   */
  embedded?: boolean;
  /**
   * No bar over it (`FrameBar`), rather than the page's own chrome: the
   * App's live page in its workspace, whose own bar names it.
   */
  bare?: boolean;
  /** Also called when the person loads the App's pages again. */
  onReload?: () => void;
  /** Called once the pages failed or their person signed out. */
  onEnded?: PageEnded;
  /** With `bare`: told what the page is doing besides showing itself (`FrameStatus`). */
  onStatus?: (status?: FrameStatus) => void;
  /** What the page around it does that would drop it (`FrameGuard`). */
  ref?: Ref<FrameGuard> | undefined;
}

/** How a frame ended: it failed, and why, or its person signed out. */
export type PageEnded = (
  ended: Extract<PageState, { status: "failed" | "signed-out" }>
) => void;

/** Asks Grasp to fix what failed in a preview, at the path it was at. */
export type FrameFix = (
  ended: Extract<PageState, { status: "failed" | "signed-out" }>,
  path: string
) => void;

/** An App's pages, running in a sandboxed frame (`FramedPage`). */
export const PageFrame = ({
  app,
  name,
  at,
  onMoved,
  ownPath,
  embedded = false,
  bare = false,
  onReload,
  onEnded,
  onStatus,
  ref,
}: PageFrameProps) => {
  const { t } = useLingui();
  return (
    <FramedPage
      ref={ref}
      bar={bare ? { kind: "bare" } : { kind: "chrome" }}
      embedded={embedded}
      source={{ app }}
      title={t`App`}
      {...(name === undefined ? {} : { name })}
      {...(at === undefined ? {} : { at })}
      {...(onMoved === undefined ? {} : { onMoved })}
      {...(ownPath === undefined ? {} : { ownPath })}
      {...(onReload === undefined ? {} : { onReload })}
      {...(onEnded === undefined ? {} : { onEnded })}
      {...(onStatus === undefined ? {} : { onStatus })}
    />
  );
};

/**
 * The pages of the draft of `app`, running in a sandboxed frame as a
 * preview: its server code changes nothing and reads no real data, and
 * what goes wrong goes to the agent. With `point`, of that checkpoint of
 * the draft, or with `version`, of that version of the App, read-only.
 * `onEnded` is told once it failed (`FrameProps`). Without either, each
 * newer revision of the draft the page heard (`told`) says a write is on its
 * way, and its build, once core pushed it, comes into the open frame: each write
 * shows without starting it again, at the route it shows. In the workspace,
 * with no bar of its own (`bare`), what it is doing told to the
 * workspace's (`onStatus`); on the draft's full page
 * (apps.$app.draft.tsx), at `at` with the page's address following it
 * (`onMoved`, `ownPath`), under the page's own chrome.
 */
export const PreviewFrame = ({
  app,
  point,
  version,
  told,
  at,
  onMoved,
  ownPath,
  bare = true,
  onEnded,
  onRunning,
  onReload,
  onFix,
  onStatus,
  startWhy = "opened",
  onCalled,
  ref,
}: {
  app: string;
  point?: number | undefined;
  version?: number | undefined;
  told?: DraftHeard | undefined;
  at?: string | undefined;
  onMoved?: (href: string, push: boolean) => void;
  ownPath?: (pathname: string) => boolean;
  bare?: boolean;
  onEnded?: PageEnded;
  /** Told each time the frame starts again (`FramedPage`). */
  onReload?: () => void;
  onRunning?: () => void;
  onFix?: FrameFix;
  /** With `bare`: told what the page is doing besides showing itself (`FrameStatus`). */
  onStatus?: (status?: FrameStatus) => void;
  /** Why its frame starts (`PreviewStartReason`): what its start logs. */
  startWhy?: PreviewStartReason;
  /** Told of each call of its page answered, which may have written its test data. */
  onCalled?: () => void;
  /** What the page around it does that would drop it (`FrameGuard`). */
  ref?: Ref<FrameGuard> | undefined;
}) => {
  const { t } = useLingui();
  const latest = point === undefined && version === undefined;
  return (
    <FramedPage
      ref={ref}
      bar={
        bare
          ? { kind: "bare" }
          : {
              kind: "chrome",
              label: t`Preview: changes nothing, reads no real data`,
            }
      }
      embedded
      source={{
        app,
        preview: true,
        ...(point === undefined ? {} : { point }),
        ...(version === undefined ? {} : { version }),
      }}
      title={t`Your version of the App`}
      startWhy={startWhy}
      {...(onCalled === undefined ? {} : { onCalled })}
      told={latest ? told : undefined}
      {...(at === undefined ? {} : { at })}
      {...(onMoved === undefined ? {} : { onMoved })}
      {...(ownPath === undefined ? {} : { ownPath })}
      {...(onEnded === undefined ? {} : { onEnded })}
      {...(onRunning === undefined ? {} : { onRunning })}
      {...(onReload === undefined ? {} : { onReload })}
      {...(latest && onFix !== undefined ? { onFix } : {})}
      {...(onStatus === undefined ? {} : { onStatus })}
    />
  );
};
