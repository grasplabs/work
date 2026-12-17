import { useReducer } from "react";

import { formatDateTime } from "../format.ts";
import { items } from "./fixtures.ts";
import type { LookItem, Mail, Teammate } from "./fixtures.ts";

// What the person did on `/home-look`, kept in the page alone: the same
// in all three directions, so a switch between them compares the same
// moment. Nothing leaves the browser; a reload starts over.

/** What became of an item that left. */
export type Outcome =
  | { kind: "sent" | "done" | "dismissed" }
  | { kind: "snoozed"; until: Date };

export type Verdict = "approved" | "skipped";

interface LookState {
  outcomes: Readonly<Record<string, Outcome>>;
  /** The answer picked for each mail. */
  choices: Readonly<Record<string, number>>;
  /** Words changed, by what they belong to (`wordsKey`). */
  texts: Readonly<Record<string, string>>;
  stages: Readonly<Record<string, string>>;
  verdicts: Readonly<Record<string, Verdict>>;
  /** Who writes to the teammate's contact now. */
  seat: "teammate" | "you";
  note: string;
}

type Change =
  | { do: "leave"; id: string; outcome: Outcome }
  | { do: "back"; id: string }
  | { do: "choose"; id: string; choice: number }
  | { do: "write"; key: string; text: string }
  | { do: "stage"; id: string; stage: string }
  | { do: "judge"; ids: readonly string[]; verdict: Verdict }
  | { do: "unjudge"; id: string }
  | { do: "seat"; seat: LookState["seat"] }
  | { do: "note"; note: string }
  | { do: "reset" };

const fresh: LookState = {
  outcomes: {},
  choices: {},
  texts: {},
  stages: {},
  verdicts: {},
  seat: "teammate",
  note: "",
};

const without = <Value>(
  record: Readonly<Record<string, Value>>,
  id: string
): Record<string, Value> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));

const reduce = (state: LookState, change: Change): LookState => {
  switch (change.do) {
    case "leave": {
      return {
        ...state,
        outcomes: { ...state.outcomes, [change.id]: change.outcome },
      };
    }
    case "back": {
      return { ...state, outcomes: without(state.outcomes, change.id) };
    }
    case "choose": {
      return {
        ...state,
        choices: { ...state.choices, [change.id]: change.choice },
      };
    }
    case "write": {
      return { ...state, texts: { ...state.texts, [change.key]: change.text } };
    }
    case "stage": {
      return {
        ...state,
        stages: { ...state.stages, [change.id]: change.stage },
      };
    }
    case "judge": {
      const said = change.ids.map((id) => [id, change.verdict] as const);
      return {
        ...state,
        verdicts: { ...state.verdicts, ...Object.fromEntries(said) },
      };
    }
    case "unjudge": {
      return { ...state, verdicts: without(state.verdicts, change.id) };
    }
    case "seat": {
      return { ...state, seat: change.seat };
    }
    case "note": {
      return { ...state, note: change.note };
    }
    case "reset": {
      return fresh;
    }
    default: {
      return change satisfies never;
    }
  }
};

/** What was done on the page, and how to do more. */
export const useLook = () => {
  const [state, change] = useReducer(reduce, fresh);
  /** Whether an item left: a teammate's row does once all of it is settled. */
  const left = (item: LookItem): boolean =>
    item.kind === "mail"
      ? state.outcomes[item.id] !== undefined
      : item.actions.every(({ id }) => state.verdicts[id] !== undefined);
  const open = items.filter((item) => !left(item));
  return {
    state,
    change,
    left,
    open,
    /** The next open item after this one, round to the first. */
    after: (item: LookItem): LookItem | undefined => {
      const at = items.indexOf(item);
      return [...items.slice(at + 1), ...items.slice(0, at)].find(
        (each) => !left(each)
      );
    },
  };
};

export type Look = ReturnType<typeof useLook>;

/** A mail's reply as it stands: the answer picked, and its words. */
export const replyOf = ({ state, change }: Look, mail: Mail) => {
  const choice = state.choices[mail.id] ?? 0;
  const key = `${mail.id}:${choice}`;
  return {
    choice,
    text: state.texts[key] ?? mail.angles[choice]?.draft ?? "",
    pick: (next: number) => {
      change({ do: "choose", id: mail.id, choice: next });
    },
    write: (text: string) => {
      change({ do: "write", key, text });
    },
  };
};

/** The teammate's work still open, and what became of the rest. */
export const standOf = ({ state }: Look, { actions }: Teammate) => {
  const count = (verdict: Verdict) =>
    actions.filter(({ id }) => state.verdicts[id] === verdict).length;
  return {
    waiting: actions.filter(({ id }) => state.verdicts[id] === undefined),
    approved: count("approved"),
    skipped: count("skipped"),
  };
};

/** What became of an item, in a few words. */
export const outcomeWords = (look: Look, item: LookItem): string => {
  if (item.kind === "teammate") {
    const { approved, skipped } = standOf(look, item);
    if (skipped === 0) {
      return `All ${approved} approved`;
    }
    return approved === 0
      ? `All ${skipped} skipped`
      : `${approved} approved, ${skipped} skipped`;
  }
  const outcome = look.state.outcomes[item.id];
  if (outcome?.kind === "snoozed") {
    return `Back at ${formatDateTime(outcome.until)}`;
  }
  return {
    sent: `Sent to ${item.from}`,
    done: "Marked done",
    dismissed: "Dismissed",
  }[outcome?.kind ?? "done"];
};
