import { interviewPhases } from "@grasp-os/shared/interview-links";
import type { InterviewPhase } from "@grasp-os/shared/interview-turn";
import type { InterviewKind } from "@grasp-os/shared/onboarding";

// What an interview still misses: the list Stephen is given every turn
// (interview.ts `briefOf`), so he asks for what the record lacks instead of
// walking a fixed script. Each thing has a stable key; Stephen marks the
// keys his answer's turn found given (`COVERED`, @grasp-os/shared/
// interview-turn), in the same call that reads the answer, so nothing waits
// for notes and nothing he was just told is asked again. Worked out from
// those keys and the part the interview is in alone: a list a model made
// would cost a call each turn, and could not be tested.

/** How many open things one turn names: enough to choose from, few enough to read. */
export const stillOpenMost = 5;

interface Open {
  /** Its stable key, as Stephen marks it covered. */
  key: string;
  /** What is missing, as Stephen is told it. */
  ask: string;
  /**
   * The part it is asked in, and the last it is open in. Once the
   * interview has passed it, it was asked or let go: someone who answered
   * "no" or "I don't know" gave nothing, and is not asked again.
   */
  until: InterviewPhase;
  /** Asked once: open only until he has been in its part. */
  once?: true;
}

/** An employee's interview, in the order of its parts (`partsOf`). */
const own: readonly Open[] = [
  {
    key: "tasks",
    ask: "which work comes back every day or week, and how often",
    until: "week",
  },
  {
    key: "wish",
    ask: "which of it they would hand off first",
    until: "week",
  },
  {
    key: "story",
    ask: "the story of the last one, step by step",
    until: "steps",
  },
  {
    key: "system",
    ask: "where they do it: which system or screen",
    until: "steps",
  },
  {
    key: "next",
    ask: "who gets it after them, and how",
    until: "steps",
  },
  {
    key: "wait",
    ask: "where it waits, and for what",
    until: "steps",
  },
  {
    key: "exceptions",
    ask: "when it does not go like that, how many out of ten",
    until: "exceptions",
  },
  {
    key: "judgment",
    ask: "how they decide, and what tells them it is okay",
    until: "exceptions",
  },
  {
    key: "numbers",
    ask: "how many in a normal week, and how long one takes",
    until: "numbers",
  },
  {
    key: "done",
    ask: "how they know it is done right",
    until: "result",
  },
  {
    key: "stop",
    ask: "when they would stop and ask someone",
    until: "result",
  },
  {
    key: "example",
    ask: "one real example to share",
    until: "result",
  },
  // Asked once: "no" is an answer too.
  {
    key: "ai",
    ask: "whether they use AI for any of this (one short question)",
    until: "you",
    once: true,
  },
];

/** A lead's interview, in the order of its parts (`leadPartsOf`). */
const lead: readonly Open[] = [
  {
    key: "work",
    ask: "which work the team does that comes back, one piece at a time",
    until: "story",
  },
  {
    key: "who",
    ask: "who in the team does each piece, by name",
    until: "steps",
    once: true,
  },
  {
    key: "pain",
    ask: "which piece takes the most time, and which goes wrong most often",
    until: "exceptions",
    once: true,
  },
  {
    key: "numbers",
    ask: "for each piece: about how many in a normal week, and how long one takes",
    until: "numbers",
  },
  {
    key: "first",
    ask: "whom to talk to first about each piece of work",
    until: "result",
    once: true,
  },
  {
    key: "ai",
    ask: "whether the team uses AI in the work (one short question)",
    until: "you",
    once: true,
  },
];

const lists: Record<InterviewKind, readonly Open[]> = { own, lead };

/** Something still open, as Stephen is told it. */
export type StillOpen = Pick<Open, "key" | "ask">;

/**
 * What an interview of `kind` still misses, the first to ask first, at
 * most five (`stillOpenMost`): what Stephen hasn't marked `covered`, up to
 * the part the interview was in: a thing is open up to its own part, and
 * closed once the interview has passed it. Empty when nothing is left to
 * ask.
 */
export const stillOpen = (
  kind: InterviewKind,
  covered: readonly string[],
  phase: InterviewPhase
): StillOpen[] => {
  const at = interviewPhases.indexOf(phase);
  return lists[kind]
    .filter(({ key, until, once }) => {
      const part = interviewPhases.indexOf(until);
      return !covered.includes(key) && (once === true ? at < part : at <= part);
    })
    .map(({ key, ask }) => ({ key, ask }))
    .slice(0, stillOpenMost);
};
