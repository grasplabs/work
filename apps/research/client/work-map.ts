import type { FactTag } from "@grasp-os/shared/interview-turn";

// A participant's own work, as the facts they approved: sorted into a few
// parts by the kind the interviewer marked each with, nothing added. Each
// part keeps the facts in the order they were said; no part says what
// comes first, how long anything takes or what causes what.

export const workParts = [
  "tasks",
  "tools",
  "handoffs",
  "bottlenecks",
  "dependencies",
  "wishes",
] as const;
export type WorkPart = (typeof workParts)[number];

/** The part each kind of fact goes in: every kind has one, so none is dropped. */
export const partOf: Record<FactTag, WorkPart> = {
  task: "tasks",
  work: "tasks",
  step: "tasks",
  done: "tasks",
  number: "tasks",
  case: "tasks",
  system: "tools",
  workaround: "tools",
  ai: "tools",
  handoff: "handoffs",
  next: "handoffs",
  who: "handoffs",
  wait: "bottlenecks",
  exception: "bottlenecks",
  stop: "bottlenecks",
  rule: "dependencies",
  judgment: "dependencies",
  term: "dependencies",
  wish: "wishes",
};

export interface WorkFact {
  tag: FactTag;
  text: string;
}

/** The parts that hold at least one fact, in `workParts` order, each fact as said and in the order given. */
export const workMap = (
  work: readonly WorkFact[]
): { part: WorkPart; facts: WorkFact[] }[] =>
  workParts.flatMap((part) => {
    const facts = work.filter(
      (fact) => partOf[fact.tag] === part && fact.text.trim() !== ""
    );
    return facts.length === 0 ? [] : [{ part, facts }];
  });
