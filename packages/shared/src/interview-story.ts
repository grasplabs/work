import { isErased } from "./interview-links.ts";
import type { InterviewFact } from "./interview-links.ts";
import type { FactTag } from "./interview-turn.ts";

// What Stephen wrote down, in the order of the interview, as it is summed
// up at its end (`readBackParts`). The interview's one summary is Stephen's
// own, in the conversation (the web's interview/loop.ts); this order is
// what the Stephen Lab plays its read-back in (scripts/lab/play.ts), and
// what a place in it (`readBackOrder`, interview-links.ts) is counted
// under. Ported from the prototype (grasplabs/prototype, packages/grasp:
// readBackParts in src/lib/interview-turn.ts), which the Stephen Lab
// measures: change the rules there and here together.

/**
 * Which part of the read-back a fact is read in, in the order of the
 * interview: the work that comes back in their week, the steps of the one
 * piece, what goes differently, the numbers and the result, and last what
 * they said about AI. Their other work has a part of its own, so it is not
 * read as steps of the one piece.
 */
export const readBackGroups = [
  "tasks",
  "steps",
  "differently",
  "result",
  "you",
] as const;
/** A part of the read-back is of one group, or of several small ones read `together`. */
export type ReadBackGroup = (typeof readBackGroups)[number] | "together";

const groupOf: Record<FactTag, (typeof readBackGroups)[number]> = {
  step: "steps",
  system: "steps",
  handoff: "steps",
  next: "steps",
  workaround: "steps",
  work: "steps",
  task: "tasks",
  // Who does the work they were asked about: read with the work itself.
  who: "steps",
  exception: "differently",
  wait: "differently",
  rule: "differently",
  judgment: "differently",
  ai: "you",
  // What they would hand off is asked with their week (`groupIn`).
  wish: "tasks",
  number: "result",
  done: "result",
  stop: "result",
  case: "result",
  term: "result",
};

/** One part of the read-back: its group, whether it is that group's first part, and its lines. */
export interface ReadBackPart {
  group: ReadBackGroup;
  first: boolean;
  facts: InterviewFact[];
}

/**
 * The read-back: one summary of everything still to agree to, on one
 * screen, told back once (the owner's ask, 2026-11-26: "one big summary").
 * Its lines go in the order of the interview: their recurring work, the
 * steps, what goes differently, the numbers and the result, then what
 * they said about AI; the lines they added while reading back last. Still
 * a list of parts, of one at most, so what is said and agreed to per part
 * stays as it was. What was agreed to before is not read again: back to
 * add something, only what is new or changed is.
 */
export const readBackParts = (facts: InterviewFact[]): ReadBackPart[] => {
  // One erased is read back nowhere: nothing of it is left to read.
  const open = facts.filter((fact) => fact.agreed !== true && !isErased(fact));
  if (open.length === 0) {
    return [];
  }
  // A wish is read with their recurring work, where it was asked. In an
  // interview with none, a lead's or one from before there was any, it is
  // read where it was before: with what they said about AI.
  const recurring = open.some(({ tag }) => tag === "task");
  const groupIn = ({ tag }: InterviewFact): (typeof readBackGroups)[number] =>
    tag === "wish" && !recurring ? "you" : groupOf[tag];
  const ordered = [
    ...readBackGroups.flatMap((group) =>
      open.filter((fact) => fact.pin === undefined && groupIn(fact) === group)
    ),
    ...open.filter(({ pin }) => pin !== undefined),
  ];
  const groups = new Set(ordered.map(groupIn));
  const [only] = groups;
  return [
    {
      group: groups.size === 1 && only !== undefined ? only : "together",
      first: true,
      facts: ordered,
    },
  ];
};
