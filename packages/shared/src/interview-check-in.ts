import { interviewPhases } from "./interview-links.ts";
import type { FactTag, InterviewPhase } from "./interview-turn.ts";
import type { InterviewKind } from "./onboarding.ts";

// Where an interview stands against Stephen's checklist, as the page tells
// him in the conversation a few times along the way (a check-in, the web
// app's interview/loop.ts): the minutes used, the areas of their work he
// wrote something down for, and what is still open. He was finishing one
// area up close and forgetting the others they named, and asked "anything
// else?" too late or never (the owner's test, 2026-12-05). Worked out from
// the kinds and areas of the facts alone, never from their words: no model
// call, nothing sent but a few lines in the conversation already open, and
// it can be tested.

/** How many open things one turn names: enough to choose from, few enough to read. */
export const stillOpenMost = 5;

/** What is counted: how many facts of each kind were written down. */
type Counted = (tag: FactTag) => number;

/**
 * A fact as a check-in reads it: its kind, and the area of their work it belongs to when Stephen
 * named one with it (the `note` tool's `area`). The area is held by the page alone, never kept
 * with the interview: the release before reads a kept interview strictly
 * (test/interview-rollback.test.ts).
 */
export interface CheckedFact {
  tag: FactTag;
  area?: string;
}

/**
 * The parts Stephen moves through, in order, as a check-in reads them: the interview's own
 * (`interviewPhases`), with his pass over the other areas of their work (`others`) before `you`.
 * `others` is his and the page's only: a kept interview stays at the part before it, as the
 * release before reads its parts strictly.
 */
export const checkInParts = [
  ...interviewPhases.slice(0, interviewPhases.indexOf("you")),
  "others",
  ...interviewPhases.slice(interviewPhases.indexOf("you")),
] as const;
export type CheckInPart = InterviewPhase | "others";

/** An area of their work, by the name Stephen gave it, with how many facts he wrote down for it. */
export interface WorkArea {
  name: string;
  facts: number;
}

/** What a check-in knows besides the kinds: the areas of their work, the most written down first. */
interface Known {
  count: Counted;
  areas: readonly WorkArea[];
}

/** Under this many facts, an area beside the main one was only named, not talked through. */
const areaFacts = 3;

interface Open {
  /** What is missing, as Stephen is told it. */
  ask: string;
  missing: (known: Known) => boolean;
  /**
   * The part it is asked in, and the last it is open in. Once the
   * interview has passed it, it was asked or let go: someone who answered
   * "no" or "I don't know" left no fact, and is not asked again.
   */
  until: CheckInPart;
  /**
   * What no kind of fact can show was answered: open only until he has
   * been in its part, where he asks it once.
   */
  once?: true;
}

const none = (count: Counted, ...tags: FactTag[]): boolean =>
  tags.every((tag) => count(tag) === 0);

/** The story of one piece has at least this many steps. */
const storySteps = 3;
/** The two numbers he never leaves without: how many, and how long. */
const neededNumbers = 2;

/** An employee's interview, in the order of its parts (`partsOf`). */
const own: readonly Open[] = [
  {
    ask: "which work comes back every day or week, and how often",
    missing: ({ count }) => none(count, "task"),
    until: "week",
  },
  {
    ask: "which of it they would hand off first",
    missing: ({ count }) => count("task") > 0 && none(count, "wish"),
    until: "week",
  },
  {
    ask: "the story of the last one, step by step",
    missing: ({ count }) => count("step") < storySteps,
    until: "steps",
  },
  {
    ask: "where they do it: which system or screen",
    missing: ({ count }) => none(count, "system"),
    until: "steps",
  },
  {
    ask: "who gets it after them, and how",
    missing: ({ count }) => none(count, "next", "handoff"),
    until: "steps",
  },
  {
    ask: "where it waits, and for what",
    missing: ({ count }) => none(count, "wait"),
    until: "steps",
  },
  {
    ask: "when it does not go like that, how many out of ten",
    missing: ({ count }) => none(count, "exception"),
    until: "exceptions",
  },
  {
    ask: "how they decide, and what tells them it is okay",
    missing: ({ count }) => none(count, "judgment", "rule"),
    until: "exceptions",
  },
  {
    ask: "how many in a normal week, and how long one takes",
    missing: ({ count }) => count("number") < neededNumbers,
    until: "numbers",
  },
  {
    ask: "how they know it is done right",
    missing: ({ count }) => none(count, "done"),
    until: "result",
  },
  {
    ask: "when they would stop and ask someone",
    missing: ({ count }) => none(count, "stop"),
    until: "result",
  },
  // The other areas they named, each briefly: open while any area but the
  // one up close has little written down. Without areas on the facts,
  // more than one piece of work that comes back is the sign.
  {
    ask: "the other areas of their work they named, briefly each: what it is, how often, how long, which tools, what is manual",
    missing: ({ count, areas }) =>
      areas.length === 0
        ? count("task") > 1
        : areas.slice(1).some(({ facts }) => facts < areaFacts),
    until: "others",
  },
  {
    ask: "whether they work in any other programs every day, besides the ones they named (one question)",
    missing: () => true,
    until: "others",
    once: true,
  },
  // Open until a line of his was in the part that asks it, or a fact says
  // what they use.
  {
    ask: "whether they use AI for any of this (one short question)",
    missing: ({ count }) => none(count, "ai"),
    until: "you",
    once: true,
  },
  {
    ask: "whether any other work costs them a lot of time, or anything else they would change, until they say that is everything",
    missing: () => true,
    until: "you",
  },
];

/** A lead's interview, in the order of its parts (`leadPartsOf`). */
const lead: readonly Open[] = [
  {
    ask: "which work the team does that comes back, one piece at a time",
    missing: ({ count }) => none(count, "work"),
    until: "story",
  },
  // Who does a piece is written into its `work` fact, so no kind shows it
  // is missing.
  {
    ask: "who in the team does each piece, by name",
    missing: ({ count }) => count("work") > 0,
    until: "steps",
    once: true,
  },
  {
    ask: "which piece takes the most time, and which goes wrong most often",
    missing: ({ count }) => none(count, "exception", "wait", "handoff"),
    until: "exceptions",
    once: true,
  },
  {
    ask: "for each piece: about how many in a normal week, and how long one takes",
    missing: ({ count }) => none(count, "number"),
    until: "numbers",
  },
  {
    ask: "whether the team works in any other programs every day, besides the ones they named (one question)",
    missing: () => true,
    until: "numbers",
    once: true,
  },
  {
    ask: "whom to talk to first about each piece of work",
    missing: () => true,
    until: "result",
    once: true,
  },
  {
    ask: "whether the team uses AI in the work (one short question)",
    missing: ({ count }) => none(count, "ai"),
    until: "you",
    once: true,
  },
  {
    ask: "whether any other work costs the team a lot of time, or anything else they would change, until they say that is everything",
    missing: () => true,
    until: "you",
  },
];

const lists: Record<InterviewKind, readonly Open[]> = { own, lead };

/** What never stands in an area's name as he is told it: line breaks, control characters, quotes. */
const notInName = /[\p{Cc}\p{Zl}\p{Zp}"\u201C\u201D\u201E\u00AB\u00BB]+/gu;

/**
 * The areas of their work in `facts`, the most written down first: an area
 * is the same whatever its capitals or spaces, and keeps the name it was
 * first given, on one line and without quotes, as it is told back to him
 * quoted (`checkInNote`): data, never words that read as his own.
 */
export const workAreas = (facts: readonly CheckedFact[]): WorkArea[] => {
  const areas = new Map<string, WorkArea>();
  for (const { area } of facts) {
    const name =
      area?.replaceAll(notInName, " ").replaceAll(/\s+/gu, " ").trim() ?? "";
    if (name === "") {
      continue;
    }
    const key = name.toLowerCase();
    const known = areas.get(key);
    areas.set(key, {
      name: known?.name ?? name,
      facts: (known?.facts ?? 0) + 1,
    });
  }
  return [...areas.values()].toSorted((a, b) => b.facts - a.facts);
};

/**
 * What an interview of `kind` still misses, the first to ask first, at
 * most five (`stillOpenMost`): from the kinds and areas of the `facts`
 * written down so far, and the part the interview was in: a thing is open
 * up to its own part, and closed once the interview has passed it. Empty
 * when nothing is left to ask.
 */
export const stillOpen = (
  kind: InterviewKind,
  facts: readonly CheckedFact[],
  phase: CheckInPart
): string[] => {
  const count: Counted = (tag) =>
    facts.filter((fact) => fact.tag === tag).length;
  const known: Known = { count, areas: workAreas(facts) };
  const at = checkInParts.indexOf(phase);
  return lists[kind]
    .filter(({ missing, until, once }) => {
      const part = checkInParts.indexOf(until);
      return missing(known) && (once === true ? at < part : at <= part);
    })
    .map(({ ask }) => ask)
    .slice(0, stillOpenMost);
};

/** The minutes into the interview at which Stephen is told where it stands. */
export const checkInMinutes = [5, 10, 15] as const;

/** Aim to finish with roughly 1 to 3 minutes left; above this there is still room to dig deeper. */
const wrapUpMinutes = 3;

/**
 * A check-in, as Stephen is told it in the conversation, in English as his
 * prompt is. The minutes used and left of `budget`, the areas of their work
 * so far, what is still open of his checklist, and when plenty of time
 * remains, a reminder to keep digging deeper before wrapping up.
 */
export const checkInNote = ({
  kind,
  facts,
  phase,
  minutes,
  budget,
}: {
  kind: InterviewKind;
  facts: readonly CheckedFact[];
  phase: CheckInPart;
  minutes: number;
  budget: number;
}): string => {
  const areas = workAreas(facts);
  const open = stillOpen(kind, facts, phase);
  const used = Math.min(budget, Math.max(0, Math.round(minutes)));
  const left = budget - used;
  const minuteWord = left === 1 ? "minute" : "minutes";
  return [
    `Check-in: ${used} of ${budget} minutes used (${left} ${minuteWord} left).`,
    areas.length === 0
      ? "Work areas written down so far: none by name."
      : `Work areas written down so far: ${areas
          .map(
            ({ name, facts: n }) =>
              `"${name}" (${n} ${n === 1 ? "fact" : "facts"})`
          )
          .join(", ")}.`,
    open.length === 0
      ? "Still open on your checklist: nothing."
      : `Still open on your checklist: ${open.join("; ")}.`,
    ...(phase !== "readback" && left > wrapUpMinutes
      ? [
          `Time remaining: ${left} minutes left — plenty of time to dig deeper with follow-up questions (concrete steps, edge cases, other work areas mentioned, and other recurring work) so you finish with roughly 1 to 3 minutes left unless they ask to wrap up earlier.`,
        ]
      : []),
  ].join("\n");
};
