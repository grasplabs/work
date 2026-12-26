// What Grasp knows about a piece of work, in its own sentences (GRA-1253):
// the brain's statements about it and what its drawing says, each with
// what it rests on and the ISO week, never a quote, a name, a face or a
// day. Threat model, each held by apps/core/test/work-knowledge.test.ts:
//
// - A statement pointing at one person. Only the brain's own sentences
//   are served: claims and a drawing's parts of how a team works, from the
//   lines its people chose to share as that, from the first who told it,
//   checked to hold no judgment (GRA-1084, GRA-1987), and an admin's
//   statements; never a source's title, how it was collected, its
//   transcript or its interviewee.
// - A date pointing at the one person who talked that day. A sentence
//   carries its ISO week alone (`2026-W42`), never a day: a statement its
//   source's, a drawing's part the week its drawing rests on (`heard`),
//   or, where that isn't known, the week it was drawn.
// - A role pointing at one person. A role is named only beside a statement
//   five or more conversations said, and only where five or more people of
//   its team hold it; otherwise the team alone, or nothing. A drawing names
//   its team alone, as how that team works.
// - Counting the people who talked. The confidence says only whether the
//   team told it (`heard`: a drawing of it stands, or five or more
//   conversations said it) or not yet (`waiting`), never how many.
// - Keeping what was erased. Nothing is kept per reader or per person:
//   each read derives from the brain as it is, so a claim or a drawing the
//   brain lets go of (an erasure, a purge) is gone from the tab with it.
//   Asking for more voices keeps the piece of work alone: who asked is in
//   the audit log and, by ID, in the onboarding's own log, which doesn't
//   name the piece of work.
// - How old it is pointing at a day. Whether what it rests on is old is
//   decided by the newest week alone, once all of it is more than 180
//   days ago, so it says no more than the weeks shown; a sentence whose
//   day the reader may not see counts for nothing, so a hidden source
//   never decides it.
// - Looking new without new evidence. A team's claim is as old as the
//   newest approval of the facts it was checked to rest on, and a drawing
//   as the newest approval of the lines checked to back a part or a
//   number it keeps, each as its giver had approved it by their agreement
//   it was drawn from and when it was drawn, never its lead's context or
//   map, nor when it was drawn (onboarding brain-intake.ts `versionOf`):
//   noted with it, in the intake's own transaction, so reading it, drawing
//   it again from the same interviews, a line only counted anonymously, a
//   newer drawing whose intake failed, waits or was given up, a line
//   approved since, what it leaves out, or anyone it doesn't rest on
//   never makes it new again. One whose approvals aren't known is
//   `unknown`. Only that week leaves the onboarding, never a day, a person
//   or a count.
// - Offering what can't be asked. Only a piece of work the onboarding
//   holds can be put before its team's next newcomers, so only that one
//   is offered, to its admins alone.

/** What a sentence rests on: people said it, a document says it, Grasp saw it in use, or a run did it. */
export type RestsOn = "said" | "written" | "seen" | "done";

/** What part of the story a sentence tells. */
export type KnownAbout =
  | "today"
  | "blocker"
  | "timeSink"
  | "handover"
  | "tool"
  | "rule"
  | "wish"
  | "goal";

/** Whether what a piece of work rests on is old (`WorkKnowledge.freshness`). */
export type Freshness = "recent" | "old" | "unknown";

/** One thing Grasp knows about a piece of work, in its own words. */
export interface KnownSentence {
  id: string;
  about: KnownAbout;
  text: string;
  restsOn: RestsOn;
  /** The ISO week it came in: `2026-W42`. */
  week: string;
  /**
   * Who said it, as the company may read it: for a drawing, its team; for
   * another statement, their role in their team where five or more of the
   * team hold that role, else the team, and null until five or more
   * conversations said it.
   */
  by: { team: string; role: string | null } | null;
}

/** What Grasp knows about one piece of work (`brain.work`). */
export interface WorkKnowledge {
  /** The piece of work: the brain's candidate it is. */
  id: string;
  name: string;
  sentences: KnownSentence[];
  /** Whether its team told it (a drawing stands, or five or more conversations said it), never how many. */
  confidence: "heard" | "waiting";
  /**
   * Whether what it rests on is old: the newest week of its evidence (its
   * drawing's `heard`, each statement's source's) ended more than 180
   * days ago (`old`), or not (`recent`); `unknown` where no week is known.
   * Never how old, and never more or less sure: `confidence` stays as the
   * team told it.
   */
  freshness: Freshness;
  /** Whether the reader may ask for it in Stephen's next interviews. */
  canAskMore: boolean;
  /** Whether more voices were asked for already, and not yet heard. */
  moreAsked: boolean;
}

/** The ISO week a day (`YYYY-MM-DD`, or a time) is in, as `2026-W42`. */
export const isoWeekOf = (iso: string): string => {
  const [year = 1970, month = 1, day = 1] = iso
    .slice(0, 10)
    .split("-")
    .map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  // The week's Thursday decides the year it counts in.
  date.setUTCDate(date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  const weekYear = date.getUTCFullYear();
  const start = Date.UTC(weekYear, 0, 1);
  const week = Math.ceil(((date.getTime() - start) / 86_400_000 + 1) / 7);
  return `${weekYear}-W${String(week).padStart(2, "0")}`;
};

/** The ISO week of a day (`YYYY-MM-DD`, or a time), as `isoWeekOf`; none for no day. */
export const weekOfDay = (day: string | undefined): string | undefined =>
  day !== undefined && /^\d{4}-\d{2}-\d{2}/u.test(day)
    ? isoWeekOf(day)
    : undefined;

const dayMs = 86_400_000;

/** How long after its week ends evidence counts as old. */
const oldAfterMs = 180 * dayMs;

/**
 * When an ISO week (`2026-W42`) ends: its next Monday, UTC; undefined for
 * anything else, a week its year doesn't have (`2025-W53`) too.
 */
const weekEndOf = (week: string): number | undefined => {
  const parsed = /^(?<year>\d{4})-W(?<week>\d{2})$/u.exec(week)?.groups;
  if (parsed === undefined) {
    return undefined;
  }
  // 4 January is always in week 1: its week's Monday starts the year's weeks.
  const fourth = Date.UTC(Number(parsed.year), 0, 4);
  const firstMonday = fourth - ((new Date(fourth).getUTCDay() + 6) % 7) * dayMs;
  const end = firstMonday + Number(parsed.week) * 7 * dayMs;
  // Only a week that is its own Monday's.
  return isoWeekOf(new Date(end - 7 * dayMs).toISOString()) === week
    ? end
    : undefined;
};

/**
 * What the model is told of something resting on old evidence
 * (`freshnessOf`), wherever it is told: never how old.
 */
export const oldEvidenceNote =
  "told more than 180 days ago: confirm with the person it still holds before relying on it";

/**
 * Whether evidence of ISO `weeks` (`2026-W42`, as `isoWeekOf` gives a
 * day's) is old at `now` (ms): the newest of them ended more than 180 days
 * ago, every day of it, so no day within a week ever shows. A week not
 * known (undefined) counts for nothing: `unknown` where none is known.
 * One rule for a piece of work's Knowledge and what the model is told.
 */
export const freshnessOf = (
  weeks: readonly (string | undefined)[],
  now: number
): Freshness => {
  let newest: number | undefined;
  for (const week of weeks) {
    const end = week === undefined ? undefined : weekEndOf(week);
    if (end !== undefined && (newest === undefined || end > newest)) {
      newest = end;
    }
  }
  if (newest === undefined) {
    return "unknown";
  }
  return now - newest >= oldAfterMs ? "old" : "recent";
};
