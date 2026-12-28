import { linkErrors } from "@grasp-os/shared/app-links";
import { decisionErrors } from "@grasp-os/shared/decisions";
import { pageSandbox } from "@grasp-os/shared/pages";
import type { PreviewStartReason } from "@grasp-os/shared/pages";
import { readOnlyRevision } from "@grasp-os/shared/previews";
import type { PreviewAt } from "@grasp-os/shared/previews";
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
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { DecisionConfirmDialog } from "../decisions/decision-confirmation.tsx";
import type { PendingConfirmation } from "../decisions/decision-confirmation.tsx";
import type { DraftHeard } from "../drafts/use-draft.ts";
import { inWords } from "../errors/error-words.ts";
import { CallFailedCard, CallFailedStrip } from "./call-failed.tsx";
import type { FrameHelp } from "./call-failed.tsx";
import type { CallCause, CallTold, CallTrouble } from "./call-health.ts";
import { draftRule } from "./draft-rule.ts";
import { FrameCover, FrameLoading } from "./frame-cover.tsx";
import { fixable, FrameFailure } from "./frame-failure.tsx";
import { frameQuestions } from "./frame-questions.ts";
import type { Asked } from "./frame-questions.ts";
import { afterStart } from "./frame-restart.ts";
import { FrameStatusLine } from "./frame-status.tsx";
import type { FrameStatus } from "./frame-status.tsx";
import { LeaveConfirmDialog } from "./leave-confirm-dialog.tsx";
import { LinkConfirmDialog } from "./link-confirmation.tsx";
import type { PendingLink } from "./link-confirmation.tsx";
import { frameLocation, locationHold, pageAt } from "./location-hold.ts";
import type { LocationHold } from "./location-hold.ts";
import { runPage } from "./page-host.ts";
import type { FrameLocation } from "./page-host.ts";
import { runs } from "./page-state.ts";
import type { FailureReason, PageState } from "./page-state.ts";
import { runPreview } from "./preview-host.ts";
import type { DraftTellings, PreviewListeners } from "./preview-host.ts";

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

const styles = stylex.create({
  // The bar over a frame: a hairline under it, never on paper.
  bar: {
    display: { default: "flex", [PRINT]: "none" },
    alignItems: "center",
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  chrome: { gap: space[2], padding: space[3] },
  // One line on a phone too: what the bar says stays whole, and the App's
  // name goes out of sight where there is no room for all of it, there for
  // screen readers still: it wraps under a first line that holds nothing,
  // and only that line shows.
  label: { flexShrink: 0 },
  named: { minWidth: 0 },
  name: {
    display: "flex",
    flexWrap: "wrap",
    height: "1lh",
    overflow: "hidden",
    whiteSpace: "nowrap",
    "::before": { content: "''", width: 1, height: "1lh" },
  },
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
  // The line over an App part of which fails, never on paper.
  strip: {
    display: { default: "grid", [PRINT]: "none" },
    flexShrink: 0,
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

/** Whether the App ran into a problem: its page, or a call of it. */
const inTrouble = (state: PageState, trouble: CallTrouble | null): boolean =>
  state.status === "problem" ||
  (state.status === "failed" && fixable(state.reason)) ||
  (state.status === "running" && trouble?.cause === "error");

/**
 * What there is to say of a frame in `state`, calls of which fail with
 * `trouble`, besides its page. What a preview can't reach, or a live App
 * isn't given yet, is no problem of its code: the frame itself says it. Of
 * a problem only who builds the App is told (`builds`): for anyone else the
 * frame says it, where it stops them.
 */
const statusOf = (
  state: PageState,
  trouble: CallTrouble | null,
  builds: boolean
): FrameStatus | undefined => {
  if (
    state.status === "fallback" ||
    state.status === "behind" ||
    state.status === "updated"
  ) {
    return state.status;
  }
  return builds && inTrouble(state, trouble) ? "problem" : undefined;
};

/**
 * Whether a frame still says its preview started afresh by itself
 * (`started-again`), once its page is in `next`: from a start of its
 * own until the page does anything else.
 */
const saysStartedAgain = (said: boolean, next: PageState): boolean =>
  next.status === "updated"
    ? next.full === true
    : said && (next.status === "running" || next.status === "loading");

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
  listeners: PreviewListeners
): (() => void) =>
  preview === undefined
    ? runPage(frame, core, app, onState, onOpened, confirm, confirmLink, {
        location,
        leaveGuard,
        ...(listeners.pages === undefined ? {} : { pages: listeners.pages }),
        ...(listeners.shows === undefined ? {} : { shows: listeners.shows }),
        ...(listeners.trouble === undefined
          ? {}
          : { trouble: listeners.trouble }),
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
        listeners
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
  listeners: PreviewListeners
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
    listeners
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
   * again (preview-host.ts `runPreview`).
   */
  told?: DraftHeard | undefined;
  /** Why it starts (`PreviewStartReason`): what a preview's start logs. */
  why: PreviewStartReason;
  /** With `preview`: told of each call of its page answered, which may have written its test data. */
  onCalled?: (() => void) | undefined;
  /** With `preview`: told the pages of the build it shows (`PreviewListeners.pages`). */
  onPages?: ((pages: readonly string[]) => void) | undefined;
  /** Told the build it shows, as its page runs and with each it takes. */
  onShows: (at: PreviewAt) => void;
  /** Told what fails of its calls now, and the last act a preview refused. */
  onTrouble: CallTold;
  /** With `preview`: told the frame runs a newer build of the draft now. */
  onUpdated: () => void;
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
  onPages,
  onShows,
  onTrouble,
  onUpdated,
  title,
  onState,
  onOpened,
  onAsk,
  location,
  onGuard,
  hidden,
}: FrameProps) => {
  const core = useCore();
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  // Read as each call is answered, not a reason to start again.
  const calledTo = useRef(onCalled);
  useEffect(() => {
    calledTo.current = onCalled;
  }, [onCalled]);
  const pagesTo = useRef(onPages);
  useEffect(() => {
    pagesTo.current = onPages;
  }, [onPages]);
  const showsTo = useRef(onShows);
  useEffect(() => {
    showsTo.current = onShows;
  }, [onShows]);
  const troubleTo = useRef(onTrouble);
  useEffect(() => {
    troubleTo.current = onTrouble;
  }, [onTrouble]);
  const updatedTo = useRef(onUpdated);
  useEffect(() => {
    updatedTo.current = onUpdated;
  }, [onUpdated]);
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
            onState,
            onOpened,
            onAsk,
            location.current,
            onGuard,
            tellings.current,
            why,
            {
              called: () => {
                calledTo.current?.();
              },
              pages: (pages) => {
                pagesTo.current?.(pages);
              },
              shows: (at) => {
                showsTo.current(at);
              },
              trouble: (trouble, refused) => {
                troubleTo.current(trouble, refused);
              },
              moved: () => {
                updatedTo.current();
              },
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
    ]
  );
  return (
    <iframe
      {...stylex.props(hidden ? styles.hidden : styles.frame)}
      // Writing to the clipboard, never reading it: a copy behind a click
      // in the frame, which its bootstrap holds to the person's acts
      // (core's frame/bootstrap.ts).
      allow="clipboard-write"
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
  /** What the page knows of its App as it stands now, for who asks Grasp to fix it. */
  facts: () => FrameFacts;
}

/**
 * What Grasp itself knows of an App's frame, for its chat to go by when
 * asked to fix it (apps/fix-with-grasp.ts): only facts it checked or worked
 * out, never a word the App wrote.
 */
export interface FrameFacts {
  /**
   * The draft's revision, or the live App's version, the frame shows: never
   * a newer one on its way, and none where it isn't known, or is an earlier
   * one standing in for what doesn't work.
   */
  at?: number | undefined;
  /** Why the page itself failed, if it did. */
  reason?: FailureReason | undefined;
  /** The platform's code the page or a call of it failed with. */
  code?: string | undefined;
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
  facts: FrameFacts,
  holdsEdits: boolean,
  leaving: {
    status: string;
    proceed?: (() => void) | undefined;
    reset?: (() => void) | undefined;
  }
): {
  drop: FrameGuard["drop"];
  dialog: { open: boolean; onLeave: () => void; onStay: () => void };
} => {
  const [dropping, setDropping] = useState<() => void>();
  const drop = (go: () => void): void => {
    if (holdsEdits) {
      setDropping(() => go);
      return;
    }
    go();
  };
  useImperativeHandle(ref, () => ({ drop, facts: () => facts }));
  const dialog = {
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
  return { drop, dialog };
};

/** The question the frame's page asks (`FrameQuestion`), in its dialog. */
const QuestionDialogs = ({ asked }: { asked: Asked<FrameQuestion> | null }) => {
  const question = asked?.review;
  return (
    <>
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
        source="app"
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
    </>
  );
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
      {bar.label === undefined ? null : (
        <Badge style={styles.label}>{bar.label}</Badge>
      )}
      <Heading level={embedded ? 2 : 1} size="2xs" style={styles.named}>
        {bar.label === undefined ? (
          appName
        ) : (
          <span {...stylex.props(styles.name)}>
            <span>{appName}</span>
          </span>
        )}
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

/** What covers a frame in `state`: while it starts, `FrameStarting`; `card` over an App none of which works. */
const coverOf = (
  state: PageState,
  preview: boolean,
  card: ReactNode
): ReactNode =>
  state.status === "loading" ? <FrameStarting preview={preview} /> : card;

/** How the calls of one start of a frame go, and what the person made of it. */
interface FrameCalls {
  /** What fails of them now (call-health.ts). */
  trouble: CallTrouble | null;
  /** The last act of the person's a preview refused; 0 for none (call-health.ts). */
  refused: number;
  /** Whether the person wants to see an App all of whose calls fail. */
  shownAnyway: boolean;
  /** The trouble whose line the person closed. */
  closedFor?: string | undefined;
  /** The last refused act whose line the person closed. */
  closedRefused: number;
}

/** A start whose page has called nothing yet. */
const noCalls: FrameCalls = {
  trouble: null,
  refused: 0,
  shownAnyway: false,
  closedRefused: 0,
};

/** How a frame in `state` ended, if it did. */
const endedOf = (
  state: PageState
): Extract<PageState, { status: "failed" | "signed-out" }> | undefined =>
  state.status === "failed" || state.status === "signed-out"
    ? state
    : undefined;

/** What the line over an App says (`CallFailedStrip`). */
interface Lined {
  cause: CallCause;
  /** What it is about: another is a new line, read out anew. */
  line: string;
  /** What closing it keeps. */
  closes: Partial<FrameCalls>;
}

/**
 * What the line over an App says, if anything, of a frame whose `calls` go
 * as they do: first that an act of the person's sent and changed nothing,
 * each time again, also over an App that is `covering`; then what else
 * fails, which a covered App's card says already. Each until the person
 * closes it.
 */
const linedOf = (
  { trouble, refused, closedFor, closedRefused }: FrameCalls,
  covering: boolean
): Lined | undefined => {
  if (refused > closedRefused) {
    return {
      cause: "change",
      line: `refused:${refused}`,
      closes: { closedRefused: refused },
    };
  }
  if (trouble === null || covering) {
    return undefined;
  }
  const line = `${trouble.cause}:${trouble.name ?? ""}`;
  return line === closedFor
    ? undefined
    : { cause: trouble.cause, line, closes: { closedFor: line } };
};

/**
 * The number of the build a frame `shows`: a preview's revision of the
 * draft, the live App's version. None for a preview that shows a version or
 * a checkpoint, neither of which is a revision of the draft.
 */
const numberOf = (
  shows: PreviewAt | undefined,
  preview: boolean
): number | undefined => {
  if (typeof shows === "object") {
    return preview ? undefined : shows.appVersion;
  }
  return shows === readOnlyRevision ? undefined : shows;
};

/** What Grasp knows of the App in a frame in `state`, which `shows` a build (`FrameFacts`). */
const factsOf = (
  state: PageState,
  trouble: CallTrouble | null,
  shows: PreviewAt | undefined,
  preview: boolean
): FrameFacts => {
  const at = state.status === "fallback" ? undefined : numberOf(shows, preview);
  return state.status === "failed"
    ? { at, reason: state.reason, code: state.code }
    : { at, code: trouble?.code };
};

/**
 * How the calls of a frame's page go (`FrameCalls`), in `state`: whether
 * the App is covered, as none of them worked (`covering`), or has the line
 * over it of those that don't, or sent nothing (`lined`). Tells `onMissing` while the live
 * App misses access, so the page around it doesn't say it twice.
 */
const useFrameCalls = (state: PageState, onMissing: FrameHelp["onMissing"]) => {
  const [calls, setCalls] = useState<FrameCalls>(noCalls);
  const { trouble, shownAnyway } = calls;
  const missing = trouble?.cause === "unavailable";
  useEffect(() => {
    onMissing?.(missing);
    return () => {
      onMissing?.(false);
    };
  }, [onMissing, missing]);
  const shown = trouble !== null && runs(state) ? trouble : undefined;
  const covering = shown?.blocking === true && !shownAnyway;
  return {
    trouble,
    covering: covering ? shown : undefined,
    lined: runs(state) ? linedOf(calls, covering) : undefined,
    setCalls,
  };
};

/**
 * What `source` names, running in a sandboxed frame, under its `bar`.
 * A page can draw anything in its frame, a fake sign-in prompt too; the
 * chrome is how a person tells the App's part from Grasp's. It doesn't
 * print: printed, the page is the page alone, filling the paper, and the
 * page's own print styles decide what's on it. Once the page failed, or
 * its person signed out, what happened shows where the page was
 * (`FrameFailure`). One that runs while its calls fail is covered while
 * none of them worked (`CallFailedCard`), until the person wants to see it
 * anyway, and has a line above it once some did, or once a preview sent
 * nothing for what the person pressed (`CallFailedStrip`). With `help`,
 * for who builds the App, each offers what helps.
 */
const FramedPage = ({
  source,
  told,
  startWhy = "opened",
  onCalled,
  onPages,
  title,
  bar,
  embedded,
  at,
  onMoved,
  ownPath,
  onReload,
  onEnded,
  onRunning,
  help,
  builds: confirmed,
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
  /** The App's preview's: told the pages of the build it shows (`FrameProps`). */
  onPages?: ((pages: readonly string[]) => void) | undefined;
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
  /** What helps who builds the App, in its workspace. */
  help?: FrameHelp | undefined;
  /** Whether core confirmed the person builds the App: whom alone `help` is for. */
  builds?: boolean | undefined;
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
  const preview = source.preview === true;
  const builds = confirmed ?? help !== undefined;
  const { trouble, covering, lined, setCalls } = useFrameCalls(
    state,
    help?.onMissing
  );
  const status =
    statusOf(state, trouble, builds) ??
    (startedAgain ? "started-again" : undefined);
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
    // With a problem, or behind its newest, its page runs all the same.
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
  // The build its frame shows, none until its page ran.
  const [shows, setShows] = useState<PreviewAt>();
  const { drop, dialog: leaveDialog } = useLeaveDialog(
    ref,
    factsOf(state, trouble, shows, preview),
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
  useEffect(() => {
    location.current.moved = (href, push) => {
      onMoved?.(href, push);
    };
  }, [onMoved]);
  // The page's address moved on its own (Back, Forward, a link of the
  // page's): the frame's router follows, never its own move coming back
  // (location-hold.ts).
  useEffect(() => {
    if (at !== undefined) {
      pageAt(location.current, at);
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
  // A fresh start of the frame, on the version current now, for `why`.
  // What the start before reports as it stops (its guard let go) changes
  // nothing: nothing is offered any more.
  const reload = (why: PreviewStartReason) => {
    showUpdate("none");
    startedAt.current = revisionNow.current;
    setState({ status: "loading" });
    setCalls(noCalls);
    setShows(undefined);
    setAttempt((last) => ({ count: last.count + 1, why }));
    reloadTo.current?.();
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
      // As `reload`, from here: nothing was offered to a failed start.
      setState({ status: "loading" });
      setCalls(noCalls);
      setShows(undefined);
      setAttempt((last) => ({ count: last.count + 1, why: "failed" }));
      reloadTo.current?.();
    }
  }, [state, revision, setCalls]);
  // Another version went live: a page with nothing unsaved switches
  // at once; one holding edits asks once first (spec 11.5).
  const changeState = (next: PageState) => {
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
  const ended = endedOf(state);
  const retry = () => {
    drop(() => {
      reload("retried");
    });
  };
  return (
    <div {...stylex.props(styles.page)}>
      <FrameTop
        appName={appName}
        bar={bar}
        embedded={embedded}
        status={status}
      />
      <QuestionDialogs asked={asked} />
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
      {lined === undefined ? null : (
        <CallFailedStrip
          cause={lined.cause}
          help={help}
          key={lined.line}
          onClose={() => {
            setCalls((calls) => ({ ...calls, ...lined.closes }));
          }}
          onRetry={retry}
          preview={preview}
          style={styles.strip}
        />
      )}
      {/* Never the blank frame: covered from the first moment until its
          page runs, or what failed shows in its place. */}
      <FrameCover
        cover={coverOf(
          state,
          preview,
          covering === undefined ? null : (
            <div {...stylex.props(styles.failure)}>
              <CallFailedCard
                cause={covering.cause}
                help={help}
                onRetry={retry}
                onShowAnyway={() => {
                  setCalls((calls) => ({ ...calls, shownAnyway: true }));
                }}
                preview={preview}
              />
            </div>
          )
        )}
      >
        {ended === undefined ? null : (
          <div {...stylex.props(styles.failure)}>
            <FrameFailure
              builds={builds}
              fix={help?.fix}
              onRetry={() => {
                reload("retried");
              }}
              preview={preview}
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
          why={attempt.why}
          {...(onCalled === undefined ? {} : { onCalled })}
          onPages={onPages}
          onShows={setShows}
          onTrouble={(next, refused) => {
            // Worked again: what fails after is said again.
            setCalls(({ closedFor, ...calls }) => ({
              ...calls,
              trouble: next,
              refused,
              closedFor: next === null ? undefined : closedFor,
            }));
          }}
          onUpdated={() => {
            // What the covered page drew of its failed reads stands until
            // it reads again: the newer build starts afresh instead.
            if (covering !== undefined && !holdsEdits) {
              reload("failed");
            }
          }}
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
  /** What helps who builds the App, in its workspace; none for anyone else. */
  help?: FrameHelp | undefined;
  /** Told the pages of the build the frame opened. */
  onPages?: (pages: readonly string[]) => void;
  /** What the page around it does that would drop it (`FrameGuard`). */
  ref?: Ref<FrameGuard> | undefined;
}

/** How a frame ended: it failed, and why, or its person signed out. */
export type PageEnded = (
  ended: Extract<PageState, { status: "failed" | "signed-out" }>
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
  help,
  onPages,
  ref,
}: PageFrameProps) => {
  const { t } = useLingui();
  return (
    <FramedPage
      ref={ref}
      bar={bare ? { kind: "bare" } : { kind: "chrome" }}
      embedded={embedded}
      help={help}
      source={{ app }}
      title={t`App`}
      {...(name === undefined ? {} : { name })}
      {...(at === undefined ? {} : { at })}
      {...(onMoved === undefined ? {} : { onMoved })}
      {...(ownPath === undefined ? {} : { ownPath })}
      {...(onReload === undefined ? {} : { onReload })}
      {...(onEnded === undefined ? {} : { onEnded })}
      {...(onStatus === undefined ? {} : { onStatus })}
      {...(onPages === undefined ? {} : { onPages })}
    />
  );
};

/**
 * The pages of the draft of `app`, running in a sandboxed frame as a
 * preview: its server code changes nothing outside it and reads made-up
 * data (`draftRule`), and what goes wrong goes to the agent. With `point`,
 * of that checkpoint of the draft, or with `version`, of that version of
 * the App, read-only.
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
  help,
  builds,
  onStatus,
  startWhy = "opened",
  onCalled,
  onPages,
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
  /** What helps who builds the App, in its workspace. */
  help?: FrameHelp | undefined;
  /**
   * Outside the workspace, which only its builders have: whether core
   * confirmed the person builds the App (`FramedPage`). That the page
   * previews a draft says nothing of who opened it.
   */
  builds?: boolean;
  /** With `bare`: told what the page is doing besides showing itself (`FrameStatus`). */
  onStatus?: (status?: FrameStatus) => void;
  /** Why its frame starts (`PreviewStartReason`): what its start logs. */
  startWhy?: PreviewStartReason;
  /** Told of each call of its page answered, which may have written its test data. */
  onCalled?: () => void;
  /** Told the pages of the build it shows, as it opens and with each write it takes. */
  onPages?: (pages: readonly string[]) => void;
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
              label: t(draftRule),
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
      {...(onPages === undefined ? {} : { onPages })}
      told={latest ? told : undefined}
      {...(at === undefined ? {} : { at })}
      {...(onMoved === undefined ? {} : { onMoved })}
      {...(ownPath === undefined ? {} : { ownPath })}
      {...(onEnded === undefined ? {} : { onEnded })}
      {...(onRunning === undefined ? {} : { onRunning })}
      {...(onReload === undefined ? {} : { onReload })}
      builds={builds}
      help={help}
      {...(onStatus === undefined ? {} : { onStatus })}
    />
  );
};
