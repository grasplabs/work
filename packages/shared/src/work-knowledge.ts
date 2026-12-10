// What Grasp knows about a piece of work, in its own sentences (GRA-1253),
// and how far it knows each piece of work and each team (GRA-2527): one
// rule in core (apps/core/src/brain-known.ts), the same for every reader,
// which `brain.read`, `brain.work` and `brain.thinking` all serve. A
// sentence or statement carries what it rests on and its ISO week, never a
// quote, a name, a face or a day. Threat model, each held by
// apps/core/test/work-knowledge.test.ts:
//
// - A statement pointing at one person. Only the brain's own sentences
//   are served: claims and a drawing's parts of how a team works, from the
//   lines its people chose to share as that, from the first who told it,
//   checked to hold no judgment (GRA-1084, GRA-1987), and an admin's
//   statements; never a source's title, how it was collected, its
//   transcript or its interviewee.
// - A statement tied to the one person who said it. An admin's statement
//   (a record of the brain's) rests on a source of its own: one
//   conversation, with its title and day. Its source and its team are
//   served beside it only once five or more conversations told the piece
//   of work it is about (the floor), to an admin as to a member, by
//   `brain.read` and `brain.thinking` alike; below it, what it rests on
//   and its week alone. The source itself stays listed: the floor ties no
//   statement to it. A team's claims and the company's opinions are the
//   team's and the company's, not one person's (GRA-1987): they keep
//   their team.
// - A date pointing at the one person who talked that day. A sentence
//   carries its ISO week alone (`2026-W42`), never a day.
// - A role pointing at one person. A role is named only beside a statement
//   five or more conversations said, and only where five or more people of
//   its team hold it; otherwise the team alone, or nothing. A drawing names
//   its team alone, as how that team works.
// - Counting the people who talked. How far a piece of work or a team is
//   known says only whether it was heard (`heard`: a drawing of it stands,
//   or five or more conversations said it) or not yet (`waiting`), never
//   how many; nothing served counts the conversations behind a piece of
//   work.
// - A team's state telling one reader more than another. A team is heard
//   only from what every reader reads (a claim or drawing of it standing,
//   or a heard piece of its work), never from its lead's interview, which
//   only admins read: an admin and a member see the same.
// - Keeping what was erased. Nothing is kept per reader or per person:
//   each read derives from the brain as it is, so a claim or a drawing the
//   brain lets go of (an erasure, a purge) is gone from the tab with it.
//   Asking for more voices keeps the piece of work alone, never who asked
//   beyond the audit log.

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

/** How far the brain knows a piece of work or a team: heard, or not yet; never how many told it. */
export type Confidence = "heard" | "waiting";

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
  confidence: Confidence;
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
