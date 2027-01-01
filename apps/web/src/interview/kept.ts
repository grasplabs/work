import { approvalOf } from "@grasp-os/shared/interview-links";
import type {
  InterviewProgress,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import type { InterviewKind } from "@grasp-os/shared/onboarding";
import type { TokenInputValue } from "@ui-sdk/react/token-input";
import { useSyncExternalStore } from "react";

import { reportError } from "../errors/error-reports.ts";
import { approveFacts, sendLeave, isRefused, saveProgress } from "./api.ts";
import { freshProgress, resumed } from "./progress.ts";

// Someone's interview as this page holds it, kept in core after every
// change (`InterviewApi.save`): shortly after it, one save at a
// time, each of the version it goes on from. So "Stop for now", a reload,
// another tab or a closed window all carry on where it was. A copy that
// went stale (another tab saved meanwhile) takes the one core kept, and
// says so. Ported from the prototype (grasplabs/prototype, packages/grasp:
// src/data/interviews.ts, `openOwnLink` and `saveOwn`).
//
// Agreeing to the read-back is its own call (`approve`, GRA-329), once what
// was read back is kept: it names each fact at the revision they saw, so
// only exactly that counts. A page that goes before core answered has its
// last save carry it (`leave`). Asked again until core answers, it answers the
// same receipt; when core keeps another copy, that one is read back again.

/**
 * Where what they said stands: kept, on its way, not kept yet and tried
 * again, replaced by the copy kept from elsewhere, or refused for good.
 * They see it, so nobody thinks an answer is kept when it isn't.
 */
export type SaveState =
  | { state: "saved" | "saving" | "retrying" | "elsewhere" }
  | { state: "refused"; message: string };

interface Kept {
  /** Whose interview it is: their own work, or a lead's about their team. */
  kind: InterviewKind;
  version: number;
  progress: InterviewProgress;
  /**
   * The stay whose save is on its way (`stay`), or null: one of an earlier
   * stay, still on its way, holds up no save of this one.
   */
  saving: number | null;
  /** What `saving` waits on: the save or approval on its way, to wait for in turn. */
  sending: Promise<void>;
  /**
   * Core keeps that it was completed (`completedAt`): it held it so as the
   * page opened, or kept a save or another copy that says so. Never undone:
   * core keeps it through going back to add something.
   */
  completed: boolean;
  /**
   * This page, as its saves name it, and how many it sent: core takes a
   * later save of the page over a version an earlier one made that the
   * page never heard of (its answer lost, or on its way as it closed).
   */
  page: { id: string; saves: number };
  /**
   * Away (gone, kept for Back or not): its farewell went (`leave`), and nothing is
   * saved, nor any answer taken, until the page is back (`comeBack`).
   */
  away: boolean;
  /**
   * Which stay on the page this is: a save or an approval acts on its
   * answer only while it is the same, so none sent before the page went
   * away changes anything once it is back (`leave`, `comeBack`).
   */
  stay: number;
  again: boolean;
  /** Something changed that isn't kept yet. */
  dirty: boolean;
  /** The save waiting to go (`scheduleSave`). */
  waiting: number | undefined;
  failed: number;
  /** Nothing more is saved: deleted, or refused for good. */
  gone: boolean;
  /** They agreed to the read-back, and core is to be told once it is kept. */
  approving: boolean;
  /**
   * How many approvals were asked for: an approval's answer settles its
   * own request only, so one asked before a later move can't settle the
   * later one, which is still to be approved.
   */
  approvals: number;
  /**
   * Refused until they agree to what the interview says now: nothing is
   * tried until they read it again (`told`), then what waits goes.
   */
  toRead: boolean;
  /** What stands in the box, not sent yet: on this page only, so it outlasts the box. */
  draft: TokenInputValue;
}

/** How soon after a change it is kept: changes close together are kept together. */
const keepAfterMs = 400;
/** A save that is quick passes unseen: only one that takes this long says "Saving…". */
const showSavingAfterMs = 900;

/** How long to wait before a save is tried again: longer each time, never more than half a minute. */
export const retryAfter = (failed: number): number =>
  Math.min(30_000, 1000 * 2 ** Math.min(failed, 5));

let kept: Kept | null = null;
let saveState: SaveState = { state: "saved" };
let showingSaving: number | undefined;
const listeners = new Set<() => void>();
/** Told when the page starts holding another interview or lets it go (`onHeldChange`). */
const heldListeners = new Set<() => void>();
/** Told when the copy kept elsewhere took the place of this one. */
const takers = new Set<() => void>();
/** Told, with core's words, when nothing more is kept from here (`onRefusedForGood`). */
const stoppers = new Set<(message: string) => void>();
/** Asked first as the page goes, to put in what they still hold (`beforeLeave`). */
const leaving = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const notifyHeld = (): void => {
  for (const listener of heldListeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const setSaveState = (next: SaveState): void => {
  window.clearTimeout(showingSaving);
  saveState = next;
  notify();
};

/** The refusals of a page whose taking part isn't for the notice as it is now (or none). */
const askedToTakePart = new Set([
  "interview.notice_changed",
  "interview.not_participating",
]);

/**
 * A save or an approval refused because they haven't agreed to what the
 * interview says now (GRA-1987): nothing of it is lost, and nothing more
 * is tried. The page shows what the interview is for again (`told` is
 * false), and once they agree, what waits here is kept and approved.
 */
const heldForNotice = (mine: Kept, message: string): void => {
  mine.toRead = true;
  mine.progress = { ...mine.progress, told: false };
  setSaveState({ state: "refused", message });
};

/** The interview as it is right now, for what runs outside a render. */
export const progressNow = (): InterviewProgress =>
  kept?.progress ?? freshProgress;

/** Whether the page holds an interview. */
export const isHeld = (): boolean => kept !== null;

/** Identifies the interview currently held on this page, or null when none is held. */
export const heldId = (): string | null => kept?.page.id ?? null;

/** The page as the next save names it (`page`): its next count. */
const nextSave = (mine: Kept): { id: string; save: number } => {
  mine.page.saves += 1;
  return { id: mine.page.id, save: mine.page.saves };
};

/**
 * Another copy went on meanwhile, kept from another tab or device: that
 * one is the interview now. What they agreed to here, changed after, or
 * asked to approve again goes no further: that copy is read back before
 * anything of it is approved.
 */
const takenOver = (mine: Kept, progress: InterviewProgress): void => {
  mine.progress = progress;
  mine.completed ||= progress.person === "completed";
  mine.dirty = false;
  mine.again = false;
  mine.approving = false;
  window.clearTimeout(mine.waiting);
  setSaveState({ state: "elsewhere" });
  for (const taker of takers) {
    taker();
  }
};

const saveOnce = async (mine: Kept): Promise<void> => {
  mine.dirty = false;
  const sent = mine.progress;
  const { stay } = mine;
  const answer = await saveProgress({
    version: mine.version,
    progress: sent,
    page: nextSave(mine),
  });
  if (kept !== mine || mine.gone || mine.stay !== stay) {
    return;
  }
  if (isRefused(answer)) {
    if (answer.why !== "refused") {
      // It waits here and is tried again, and the screen says so.
      mine.dirty = true;
      mine.failed += 1;
      setSaveState({ state: "retrying" });
    } else if (askedToTakePart.has(answer.code ?? "")) {
      // Kept here, to go once they agree to what the interview says now.
      mine.dirty = true;
      heldForNotice(mine, answer.message);
    } else {
      mine.gone = true;
      setSaveState({ state: "refused", message: answer.message });
      for (const stopper of stoppers) {
        stopper(answer.message);
      }
    }
    return;
  }
  mine.failed = 0;
  mine.version = answer.version;
  if (answer.saved) {
    mine.completed ||= sent.person === "completed";
    if (mine.dirty) {
      notify();
    } else {
      setSaveState({ state: "saved" });
    }
    return;
  }
  if (answer.progress === null) {
    // Nothing kept to go on from: this copy is kept on top.
    mine.dirty = true;
    return;
  }
  takenOver(mine, answer.progress);
};

/** The one save waiting to go, in `ms`: any waiting before goes no more. */
const scheduleSave = (mine: Kept, ms: number): void => {
  window.clearTimeout(mine.waiting);
  mine.waiting = window.setTimeout(() => {
    // oxlint-disable-next-line no-use-before-define -- the save it waits for
    void save(mine);
  }, ms);
};

/** The facts they agreed to (`approved`), by id, and nothing written down since. */
const agreedIn = ({ facts }: InterviewProgress): string[] =>
  facts
    .filter(({ agreed, out }) => agreed === true && out !== true)
    .map(({ id }) => id);

/** Tells core they approve the facts read back, as kept now: each at its revision. */
const approveOnce = async (mine: Kept): Promise<void> => {
  const approving = mine.progress;
  const asked = mine.approvals;
  const { stay } = mine;
  /** This approval answered: settled, unless a later one was asked for meanwhile. */
  const settled = (): void => {
    if (mine.approvals === asked) {
      mine.approving = false;
    }
  };
  const facts = await approvalOf(approving, agreedIn(approving));
  if (kept !== mine || mine.gone || mine.stay !== stay) {
    return;
  }
  if (facts.length === 0) {
    settled();
    return;
  }
  const answer = await approveFacts(facts);
  if (kept !== mine || mine.gone || mine.stay !== stay) {
    return;
  }
  if (isRefused(answer)) {
    if (answer.why !== "refused") {
      mine.failed += 1;
      setSaveState({ state: "retrying" });
      scheduleSave(mine, retryAfter(mine.failed));
    } else if (askedToTakePart.has(answer.code ?? "")) {
      // Still to approve, once they agree to what the interview says now.
      heldForNotice(mine, answer.message);
    } else {
      settled();
      setSaveState({ state: "refused", message: answer.message });
    }
    return;
  }
  settled();
  mine.failed = 0;
  if (answer.approved) {
    setSaveState({ state: "saved" });
    return;
  }
  // What was read back isn't what core keeps: its copy is the interview
  // now, and what isn't approved in it is read back again.
  mine.version = answer.version;
  if (answer.progress !== null) {
    takenOver(mine, answer.progress);
  }
};

/**
 * Whether `mine` may save in its stay `stay`: still the page's interview,
 * not deleted or stopped, nobody to read a changed notice first, and the
 * page still here, as it was then.
 */
const mayGoOn = (mine: Kept, stay: number): boolean =>
  kept === mine &&
  !mine.gone &&
  !mine.toRead &&
  !mine.away &&
  mine.stay === stay;

/** Saves now, one at a time; a change made meanwhile is saved right after. */
const save = async (mine: Kept): Promise<void> => {
  window.clearTimeout(mine.waiting);
  const { stay } = mine;
  if (!mayGoOn(mine, stay)) {
    return;
  }
  if (mine.saving === stay) {
    mine.again = true;
    return;
  }
  if (!(mine.dirty || mine.again || mine.approving)) {
    return;
  }
  mine.saving = stay;
  // Once all is kept, what they agreed to goes.
  mine.sending =
    mine.approving && !(mine.dirty || mine.again)
      ? approveOnce(mine)
      : saveOnce(mine);
  try {
    await mine.sending;
  } finally {
    if (mine.saving === stay) {
      mine.saving = null;
    }
  }
  if (!mayGoOn(mine, stay)) {
    return;
  }
  if (mine.approving && !(mine.again || mine.dirty) && mine.failed === 0) {
    void save(mine);
    return;
  }
  if (mine.again || mine.dirty) {
    mine.again = false;
    scheduleSave(mine, mine.failed > 0 ? retryAfter(mine.failed) : keepAfterMs);
  }
};

/** What is not kept yet goes now: they stop, agree, or the page goes. */
export const keepNow = (showSaving = false): void => {
  if (kept !== null && kept.dirty) {
    if (showSaving && saveState.state === "saved" && mayGoOn(kept, kept.stay)) {
      setSaveState({ state: "saving" });
    }
    void save(kept);
  }
};

/** Until the save or approval of `mine` on its way is answered. */
const answered = async (mine: Kept): Promise<void> => {
  if (mine.saving === mine.stay) {
    await mine.sending;
  }
};

/** Until the save or approval of `mine` on its way is answered, while core isn't known to keep it completed. */
const answeredUnlessCompleted = async (mine: Kept): Promise<void> => {
  if (!mine.completed) {
    await answered(mine);
  }
};

/**
 * Until core holds all there is on this page: any save on its way is
 * answered first, and whatever changed meanwhile or still waits goes right
 * after it. Returns whether core now holds the latest copy; false when a
 * save could not go through, so the caller can work from what is held here.
 */
export const keptSoFar = async (): Promise<boolean> => {
  const mine = kept;
  if (mine === null) {
    return false;
  }
  const { stay } = mine;
  for (;;) {
    const failedBefore = mine.failed;
    const awaitedInFlight = mine.saving === stay;
    // oxlint-disable-next-line no-await-in-loop -- wait for each save in turn until settled
    await answered(mine);
    if (kept !== mine || mine.stay !== stay) {
      return false;
    }
    // The save it waited for couldn't reach core: it waits to be tried again.
    if (awaitedInFlight && mine.failed > failedBefore) {
      return false;
    }
    if (!(mine.dirty || mine.again)) {
      return !(mine.gone || mine.toRead || mine.away);
    }
    if (!mayGoOn(mine, stay)) {
      return false;
    }
    void save(mine);
  }
};

/**
 * Whether core keeps that the interview was completed, as what is given
 * beside it needs (their words with the rating). A save on its way is
 * answered first; when it went through and what waits here isn't kept
 * yet, that goes at once, past the pause before a save and any wait to
 * try again (or the one another asker sent just now is answered). A save
 * on its way that couldn't reach core is tried again after its own wait,
 * never at once beside it. Not kept by then, it says so at once, with
 * core's words when core refused it for good (deleted, closed, or held
 * for the notice): nothing waits on the tries after it, which go on as
 * before.
 */
export const keptCompleted = async (): Promise<
  { ok: true } | { ok: false; refused?: string }
> => {
  const mine = kept;
  if (mine === null) {
    return { ok: false };
  }
  const failedBefore = mine.failed;
  const awaitedInFlight = !mine.completed && mine.saving === mine.stay;
  await answeredUnlessCompleted(mine);
  // The save it waited for couldn't reach core: it waits to be tried again.
  const waitsToRetry = awaitedInFlight && mine.failed > failedBefore;
  if (
    !waitsToRetry &&
    !mine.completed &&
    mine.saving !== mine.stay &&
    (mine.dirty || mine.again)
  ) {
    void save(mine);
  }
  await answeredUnlessCompleted(mine);
  if (kept !== mine) {
    return { ok: false };
  }
  if (mine.completed) {
    return { ok: true };
  }
  if ((mine.gone || mine.toRead) && saveState.state === "refused") {
    return { ok: false, refused: saveState.message };
  }
  return { ok: false };
};

/** They agreed to the read-back: core is told, once what was read back is kept. */
export const approveWhenKept = (): void => {
  if (kept === null || kept.gone) {
    return;
  }
  kept.approving = true;
  kept.approvals += 1;
  void save(kept);
};

/** Whose interview the page holds: their own work's, or a lead's; theirs before one is held. */
export const kindNow = (): InterviewKind => kept?.kind ?? "own";

/**
 * The page goes (`pagehide`: closed, reloaded, or kept for Back): what is
 * not kept yet, or a save on its way that may be cut off with it, goes
 * now in its farewell, kept alive by the browser (api.ts `sendLeave`), as
 * the page's next save from the version it knows, with what they agreed to
 * that core hasn't answered yet. Then the page is away: no save is sent and
 * no answer taken, of the farewell or of any save before it, until it is
 * back (`comeBack`). Nothing goes while they are to read what the interview
 * says now: core would refuse it.
 */
const leave = (): void => {
  // What still holds something of theirs puts it in first (the voice
  // conversation, `beforeLeave`), so it is in the farewell. One that
  // fails holds up neither the others nor the farewell, and is reported.
  // Each may let go of itself as it is asked: asked from a copy.
  for (const hook of new Set(leaving)) {
    try {
      hook();
    } catch (error) {
      void reportError("uncaught", error);
    }
  }
  const mine = kept;
  if (mine === null) {
    return;
  }
  // Nothing goes from here after the page, whatever it sends now.
  window.clearTimeout(mine.waiting);
  window.clearTimeout(showingSaving);
  if (
    mine.gone ||
    mine.toRead ||
    mine.away ||
    !(mine.dirty || mine.approving || mine.saving === mine.stay)
  ) {
    return;
  }
  mine.away = true;
  mine.stay += 1;
  mine.again = false;
  sendLeave({
    save: {
      version: mine.version,
      progress: mine.progress,
      page: nextSave(mine),
      ...(mine.approving ? { agreed: agreedIn(mine.progress) } : {}),
    },
  });
};

/**
 * The page is back from the back/forward cache: what it holds is saved
 * again, the normal way. Core takes it over whatever this page's farewell
 * or the save before it kept (a later save of the same page goes on from
 * them, `page`), or over its version, when neither arrived; another tab's
 * save meanwhile refuses it, and the page takes that copy ("elsewhere").
 */
const comeBack = (): void => {
  const mine = kept;
  if (mine === null || mine.gone || !mine.away) {
    return;
  }
  mine.away = false;
  mine.failed = 0;
  mine.dirty = true;
  void save(mine);
};

/**
 * The page is hidden: it isn't gone (a voice interview goes on in a
 * hidden tab), so it saves on as it does while shown. What isn't kept
 * yet goes now, after any save on its way: a phone may discard a tab in
 * the background without `pagehide` (iOS).
 */
const onHidden = (): void => {
  // A save or approval on its way sends what follows it as soon as it is
  // answered: asked again now, that would wait between two saves.
  if (
    document.visibilityState === "hidden" &&
    kept !== null &&
    kept.saving !== kept.stay &&
    (kept.dirty || kept.approving)
  ) {
    void save(kept);
  }
};

/** The interview core holds for whoever is signed in, from now on held here. */
export const holdInterview = ({
  kind,
  version,
  progress,
}: {
  kind: InterviewKind;
  version: number;
  progress: InterviewProgress | null;
}): void => {
  if (kept !== null) {
    window.clearTimeout(kept.waiting);
  }
  window.clearTimeout(showingSaving);
  kept = {
    kind,
    version,
    progress: progress ?? freshProgress,
    saving: null,
    sending: Promise.resolve(),
    completed: progress?.person === "completed",
    page: { id: crypto.randomUUID(), saves: 0 },
    away: false,
    stay: 0,
    again: false,
    dirty: false,
    waiting: undefined,
    failed: 0,
    gone: false,
    approving: false,
    approvals: 0,
    toRead: false,
    draft: [],
  };
  saveState = { state: "saved" };
  window.removeEventListener("pagehide", leave);
  window.addEventListener("pagehide", leave);
  // Brought back from the back/forward cache.
  window.removeEventListener("pageshow", comeBack);
  window.addEventListener("pageshow", comeBack);
  document.removeEventListener("visibilitychange", onHidden);
  document.addEventListener("visibilitychange", onHidden);
  notifyHeld();
  notify();
};

/** Resume a saved conversation when its participant opens it again. */
export const holdSession = ({
  kind,
  version,
  progress,
}: InterviewSession): void => {
  holdInterview({
    kind,
    version,
    progress: progress === null ? null : resumed(progress),
  });
};

/** The page lets the interview go: nothing more is saved from it. */
export const releaseInterview = (): void => {
  if (kept !== null) {
    window.clearTimeout(kept.waiting);
  }
  window.clearTimeout(showingSaving);
  kept = null;
  window.removeEventListener("pagehide", leave);
  window.removeEventListener("pageshow", comeBack);
  document.removeEventListener("visibilitychange", onHidden);
  notifyHeld();
  notify();
};

/** What they typed and didn't send yet, for a box drawn anew. */
export const draftNow = (): TokenInputValue => kept?.draft ?? [];

/** Holds what they are typing, for when the box goes: a pause, or his summary. */
export const holdDraft = (draft: TokenInputValue): void => {
  if (kept !== null) {
    kept.draft = draft;
  }
};

/** Moves the interview on, and keeps it shortly after. */
export const update = (
  change: (progress: InterviewProgress) => InterviewProgress
): void => {
  const mine = kept;
  if (mine === null || mine.gone) {
    return;
  }
  const next = change(mine.progress);
  if (next === mine.progress) {
    return;
  }
  // They read what the interview says now: what waited goes.
  if (next.told) {
    mine.toRead = false;
  }
  mine.progress = next;
  mine.dirty = true;
  notify();
  scheduleSave(mine, keepAfterMs);
  // A quick save passes unseen; one that takes long is shown. None goes
  // from a page that went.
  if (
    !mine.away &&
    (saveState.state === "saved" || saveState.state === "elsewhere")
  ) {
    window.clearTimeout(showingSaving);
    showingSaving = window.setTimeout(() => {
      setSaveState({ state: "saving" });
    }, showSavingAfterMs);
  }
};

/** They deleted it: nothing more goes to core, so no save waiting here brings it back. */
export const forgetInterview = (): void => {
  if (kept !== null) {
    kept.gone = true;
    window.clearTimeout(kept.waiting);
  }
  window.clearTimeout(showingSaving);
};

/** Tells `listener` whenever the page switches to another interview or lets it go. */
export const onHeldChange = (listener: () => void): (() => void) => {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
};

/** Tells `taker` whenever the copy kept elsewhere takes this one's place. */
export const onTaken = (taker: () => void): (() => void) => {
  takers.add(taker);
  return () => {
    takers.delete(taker);
  };
};

/**
 * Asks `hook` first as the page goes, before what isn't kept yet is sent
 * in its farewell: what holds something of theirs not written down yet
 * (the voice conversation's last words, his line cut off) puts it in
 * then. Asked whatever order the browser calls its listeners in.
 */
export const beforeLeave = (hook: () => void): (() => void) => {
  leaving.add(hook);
  return () => {
    leaving.delete(hook);
  };
};

/**
 * Tells `stopper`, with core's words, once core refuses to keep anything
 * more for good (interviews paused, sign-in expired, the interview
 * closed): the conversation stops then, as nothing said in it is kept.
 */
export const onRefusedForGood = (
  stopper: (message: string) => void
): (() => void) => {
  stoppers.add(stopper);
  return () => {
    stoppers.delete(stopper);
  };
};

/** The interview, as the page shows it. */
export const useProgress = (): InterviewProgress =>
  useSyncExternalStore(subscribe, progressNow);

/** Where saving stands. */
export const useSaveState = (): SaveState =>
  useSyncExternalStore(subscribe, () => saveState);
