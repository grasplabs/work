// What a Soul does now, in its chat: the one place that decides it, for every
// case. The thread's rows only tell what they see, and the line under them
// (soul-line.tsx) only shows what is decided here.

/** What a Soul does now, in words; none while it does nothing. */
export type SoulWork = string | undefined;

/** What the last answer's row tells: whose row it is, and what the Soul does there. */
export interface ToldWork {
  row: string;
  work: SoulWork;
}

/** What it does in one answer: it writes until its last word is out, then what it goes on with. */
export const workInAnswer = ({
  coming,
  working,
  writing,
}: {
  /** Words of it are still coming. */
  coming: boolean;
  /** What it does now, while its words don't say. */
  working: SoulWork;
  /** That it writes, in words. */
  writing: string;
}): SoulWork => (coming ? writing : working);

export const soulWorkOf = ({
  row,
  told,
  drafts,
  busy,
  thinking,
}: {
  /** The row of the answer to the last question; none while that has none yet. */
  row: string | undefined;
  /** What a row told last: of an earlier answer, it is over. */
  told: ToldWork | undefined;
  /** What it does on a reply that it writes under its answer, while it does. */
  drafts: SoulWork;
  /** A question is on its way to it, or core works on one. */
  busy: boolean;
  /** That it thinks, in words: all there is to say until its answer has begun. */
  thinking: string;
}): SoulWork => {
  if (row === undefined || told?.row !== row) {
    return busy ? thinking : undefined;
  }
  return told.work ?? drafts;
};

/** Where its line stands: not there, there, or on its way out. */
export type Stands = "nothing" | "there" | "leaving";

/** So long after it went to work its line comes, in ms: an answer that is there at once has none. */
const COMES_AFTER = 400;
/** It stays over a gap this short between two things it does. */
const STAY = 200;

/** What comes after how it `stands`, and after how long; nothing where it stays so. */
export const nextStand = (
  stands: Stands,
  works: boolean,
  /** So long it takes to fade, in ms. */
  fades: number
): { next: Stands; after: number } | undefined => {
  if (works) {
    return {
      nothing: { next: "there" as const, after: COMES_AFTER },
      there: undefined,
      // Back to work as it leaves: it never left.
      leaving: { next: "there" as const, after: 0 },
    }[stands];
  }
  return {
    nothing: undefined,
    there: { next: "leaving" as const, after: STAY },
    leaving: { next: "nothing" as const, after: fades },
  }[stands];
};
