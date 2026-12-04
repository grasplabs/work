import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";

import { TRIGGER, tidy } from "./build-graph.ts";
import type { Board, BoardCard, Link, Out } from "./build-graph.ts";

// A saved workflow drawn on the build canvas: the reverse of `documentOf`.
// A grasp-workflow/2 document becomes a board, each step a card, each way
// from one step to the next a line, laid out by `tidy` so nothing crosses.
// An `if` becomes a condition card with its Yes and No lanes, a `decide` an
// approval, a `forEach` a loop, a `try` the steps it tries. Each card keeps
// its step, so the step panel can say what it really does.

/** A step of the document as the canvas reads it: its type, ID, title and own fields. */
export type DocumentStep = Record<string, unknown> & {
  id?: unknown;
  type?: unknown;
  title?: unknown;
};

/** A card drawn from a saved step: its card, and the step it stands for. */
export interface DrawnStep {
  card: BoardCard;
  step: DocumentStep;
}

const isStep = (value: unknown): value is DocumentStep =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stepsIn = (value: unknown): DocumentStep[] =>
  Array.isArray(value) ? value.filter(isStep) : [];

/** "urgentGermanDecision" or "send_reply" read as words: "Urgent German decision", "Send reply". */
export const humanized = (id: string): string => {
  const words = id
    .replaceAll(/[_-]+/gu, " ")
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(/(?<upper>[A-Z])(?<next>[A-Z][a-z])/gu, "$<upper> $<next>")
    .trim()
    .split(/\s+/u)
    .map((word, index) =>
      // Keep a word in capitals (an acronym) as it is.
      index === 0 || /^[A-Z0-9]{2,}$/u.test(word) ? word : word.toLowerCase()
    );
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The step's own title, or its ID in words. */
export const titleOf = (step: DocumentStep): string => {
  if (typeof step.title === "string" && step.title.trim() !== "") {
    return step.title;
  }
  return typeof step.id === "string" ? humanized(step.id) : "";
};

/** The card a call draws: by what it reaches. */
const callOffer = (step: DocumentStep): string => {
  if (typeof step.files === "string") {
    return "files";
  }
  const action = typeof step.action === "string" ? step.action : "";
  if (/mail|message|reply/iu.test(action)) {
    return "send-mail";
  }
  return "http";
};

/** The card each step type draws. */
const offerOf = (step: DocumentStep): string => {
  switch (step.type) {
    case "call": {
      return callOffer(step);
    }
    case "generate": {
      return "ai";
    }
    case "decide": {
      return "approval";
    }
    case "if": {
      return "if";
    }
    case "forEach": {
      return "each";
    }
    case "wait":
    case "waitForEvent": {
      return "wait";
    }
    case "raise": {
      return "end";
    }
    default: {
      return "ai";
    }
  }
};

/** The trigger card for what starts the workflow: its first trigger's kind, or by hand. */
const triggerOffer: Record<TriggerKind, string> = {
  connector: "connection",
  webhook: "webhook",
  schedule: "schedule",
  email: "mail-in",
};

/** Whether a list stops the run at its end: its last step raises. */
const stops = (list: DocumentStep[]): boolean => list.at(-1)?.type === "raise";

/**
 * An `if` one of whose lanes stops the run (a guard), with the steps after
 * it moved into its other lane: the run is the same, and the board can draw
 * it, since a lane that stops never meets the other again. Any other step as
 * it is.
 */
const guarded = (step: DocumentStep, rest: DocumentStep[]): DocumentStep => {
  if (step.type !== "if" || rest.length === 0) {
    return step;
  }
  const yes = stepsIn(step.then);
  const no = stepsIn(step.else);
  if (stops(yes) && !stops(no)) {
    return { ...step, else: [...no, ...rest] };
  }
  if (stops(no) && !stops(yes)) {
    // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
    return { ...step, then: [...yes, ...rest] };
  }
  return step;
};

/** A way into a card: the card a line leaves, and by which way out. */
type Entry = [from: string, out: Out];

/**
 * The board a saved workflow draws, with the step behind each card. `source`
 * is the document as text; a document that doesn't read draws the trigger
 * alone.
 */
export const boardOfDocument = (
  source: string,
  trigger: TriggerKind | undefined
): { board: Board; steps: Map<string, DocumentStep> } => {
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch {
    document = null;
  }
  const cards: BoardCard[] = [
    {
      id: TRIGGER,
      offer: trigger === undefined ? "hand" : triggerOffer[trigger],
      x: 0,
      y: 0,
    },
  ];
  const links: Link[] = [];
  const steps = new Map<string, DocumentStep>();
  let count = 0;
  const idFor = (step: DocumentStep): string => {
    count += 1;
    const own = typeof step.id === "string" ? step.id : `step-${String(count)}`;
    // Two steps may share an ID in different lanes; a card's ID is its own.
    return steps.has(own) ? `${own}-${String(count)}` : own;
  };
  const lead = (entries: Entry[], to: string) => {
    for (const [from, out] of entries) {
      links.push({
        id: `l${String(links.length + 1)}`,
        from,
        out,
        fromSide: "bottom",
        to,
        toSide: "top",
      });
    }
  };
  // The two lean on each other: a step holds lists, a list holds steps.
  const draw = {
    /** Draws `list` from `entries`, and returns the ways out of its end. */
    list: (list: DocumentStep[], entries: Entry[]): Entry[] => {
      let ends = entries;
      for (const [index, listed] of list.entries()) {
        const rest = list.slice(index + 1);
        const step = guarded(listed, rest);
        if (step !== listed) {
          // The steps after a guard run in its other lane: drawn there, they
          // read as the format runs them, and the lane that stops ends there.
          return draw.one(step, ends);
        }
        ends = draw.one(step, ends);
      }
      return ends;
    },
    /** Draws one step from `entries`, and returns the ways out of it. */
    one: (step: DocumentStep, entries: Entry[]): Entry[] => {
      if (step.type === "try") {
        return draw.list(stepsIn(step.try), entries);
      }
      const id = idFor(step);
      steps.set(id, step);
      const offer = offerOf(step);
      cards.push({
        id,
        offer,
        x: 0,
        y: 0,
        ...(step.type === "waitForEvent" || typeof step.until === "string"
          ? { wait: "event" as const }
          : {}),
      });
      lead(entries, id);
      if (offer === "if") {
        return [
          ...draw.list(stepsIn(step.then), [[id, "yes"]]),
          ...draw.list(stepsIn(step.else), [[id, "no"]]),
        ];
      }
      if (offer === "each") {
        draw.list(stepsIn(step.do), [[id, "each"]]);
      }
      return offer === "end" ? [] : [[id, "next"]];
    },
  };
  const top = isStep(document) ? stepsIn(document.steps) : [];
  draw.list(top, [[TRIGGER, "next"]]);
  return {
    board: tidy({ cards, links, next: count + 1 }),
    steps,
  };
};
