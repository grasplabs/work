import { useReducer } from "react";
import { z } from "zod";

import { formatDateTime } from "../format.ts";
import { items, mailboxes } from "./fixtures.ts";
import type {
  Action,
  Bundle,
  Envelope,
  LookItem,
  Mail,
  Teammate,
} from "./fixtures.ts";

// What the person did on `/home-look`, kept in the page alone, so an item
// left and opened again is as it was. Nothing leaves the browser; a reload
// or Start over begins anew.

/** What became of an item that left. */
export type Outcome =
  | { kind: "sent" | "done" | "dismissed" }
  | { kind: "snoozed"; until: Date };

export type Verdict = "approved" | "skipped";

/** The lines of an envelope that hold people. */
export type Line = "to" | "cc" | "bcc";

/** Part of a text, by its first character and the one after its last. */
export interface Span {
  start: number;
  end: number;
}

/** Words rewritten: the text before it, the part picked then, and the part that took its place. */
export interface Rewrite {
  before: string;
  picked: Span;
  placed: Span;
}

interface LookState {
  outcomes: Readonly<Record<string, Outcome>>;
  /** The answer picked for each mail. */
  choices: Readonly<Record<string, number>>;
  /** Words changed, by what they belong to (`wordsKey`). */
  texts: Readonly<Record<string, string>>;
  /** The rewrites since the last key typed, by the same key, to undo one by one. */
  rewrites: Readonly<Record<string, readonly Rewrite[]>>;
  /** What was changed on an envelope, by the mail or the action it is on. */
  envelopes: Readonly<Record<string, Partial<Envelope>>>;
  /** The mails and actions that go out without a signature. */
  unsigned: Readonly<Record<string, boolean>>;
  /** The drafts of a bundle opened or folded by hand, else its first is open. */
  unfolded: Readonly<Record<string, boolean>>;
  stages: Readonly<Record<string, string>>;
  verdicts: Readonly<Record<string, Verdict>>;
  /** Who writes to the teammate's contact now. */
  seat: "teammate" | "you";
  note: string;
  /** How often the page started over: each time, its cards are drawn anew. */
  round: number;
}

type Change =
  | { do: "leave"; id: string; outcome: Outcome }
  | { do: "back"; id: string }
  | { do: "choose"; id: string; choice: number }
  | { do: "write"; key: string; text: string }
  | { do: "rewrite"; key: string; text: string; from: Rewrite }
  | { do: "unrewrite"; key: string }
  | { do: "sign"; id: string; signed: boolean }
  | { do: "unfold"; ids: readonly string[]; open: boolean }
  | { do: "address"; id: string; changed: Partial<Envelope> }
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
  rewrites: {},
  envelopes: {},
  unsigned: {},
  unfolded: {},
  stages: {},
  verdicts: {},
  seat: "teammate",
  note: "",
  round: 0,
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
      return {
        ...state,
        texts: { ...state.texts, [change.key]: change.text },
        rewrites: without(state.rewrites, change.key),
      };
    }
    case "rewrite": {
      const { key, text, from } = change;
      return {
        ...state,
        texts: { ...state.texts, [key]: text },
        rewrites: {
          ...state.rewrites,
          [key]: [...(state.rewrites[key] ?? []), from],
        },
      };
    }
    case "unrewrite": {
      const { key } = change;
      const done = state.rewrites[key] ?? [];
      const last = done.at(-1);
      return last === undefined
        ? state
        : {
            ...state,
            texts: { ...state.texts, [key]: last.before },
            rewrites: { ...state.rewrites, [key]: done.slice(0, -1) },
          };
    }
    case "sign": {
      return {
        ...state,
        unsigned: { ...state.unsigned, [change.id]: !change.signed },
      };
    }
    case "unfold": {
      const said = change.ids.map((id) => [id, change.open] as const);
      return {
        ...state,
        unfolded: { ...state.unfolded, ...Object.fromEntries(said) },
      };
    }
    case "address": {
      return {
        ...state,
        envelopes: {
          ...state.envelopes,
          [change.id]: { ...state.envelopes[change.id], ...change.changed },
        },
      };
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
      return { ...fresh, round: state.round + 1 };
    }
    default: {
      return change satisfies never;
    }
  }
};

/** What was done on the page, and how to do more. */
export const useLook = () => {
  const [state, change] = useReducer(reduce, fresh);
  /** Whether an item left: a bundle's or a teammate's row does once all of it is settled. */
  const left = (item: LookItem): boolean => {
    switch (item.kind) {
      case "bundle": {
        return item.drafts.every(({ id }) => state.outcomes[id] !== undefined);
      }
      case "mail": {
        return state.outcomes[item.id] !== undefined;
      }
      case "teammate": {
        return item.actions.every(({ id }) => state.verdicts[id] !== undefined);
      }
      default: {
        return item satisfies never;
      }
    }
  };
  return {
    state,
    change,
    left,
    open: items.filter((item) => !left(item)),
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

const addressSchema = z.email();

/** Whether a mail can be sent to this as it is written. */
export const isAddress = (written: string): boolean =>
  addressSchema.safeParse(written).success;

/** An envelope as it stands: how it was made ready, and what was changed on it. */
export const envelopeOf = (
  { state }: Look,
  id: string,
  ready: Envelope
): Envelope => ({ ...ready, ...state.envelopes[id] });

/** How a mail is signed: as its mailbox signs, unless the person took that off. */
export const signatureOf = (look: Look, id: string, ready: Envelope) => {
  const { from } = envelopeOf(look, id, ready);
  return look.state.unsigned[id] === true
    ? undefined
    : mailboxes.find(({ address }) => address === from)?.signature;
};

/** All a mail says as it goes out, its signature under it: what Copy takes. */
export const wholeText = (
  look: Look,
  id: string,
  ready: Envelope,
  text: string
): string => {
  const signature = signatureOf(look, id, ready);
  return signature === undefined
    ? text
    : `${text}\n\n${signature.name}\n${signature.line}`;
};

/** Why a mail can't go out as it is, in one line that says what to do. */
const sendBlock = (
  { to, cc, bcc }: Envelope,
  text: string
): string | undefined => {
  if (to.length === 0) {
    return "Add someone to send it to first.";
  }
  const wrong = [...to, ...cc, ...bcc].find((each) => !isAddress(each));
  if (wrong !== undefined) {
    return `“${wrong}” is not a full address yet.`;
  }
  return text.trim() === "" ? "Write your message first." : undefined;
};

/** A mail's reply as it stands: the answer picked, its words, and who gets it. */
export const replyOf = (look: Look, mail: Mail) => {
  const { state, change } = look;
  const choice = state.choices[mail.id] ?? 0;
  const key = `${mail.id}:${choice}`;
  const text = state.texts[key] ?? mail.angles[choice]?.draft ?? "";
  return {
    choice,
    key,
    text,
    blocked: sendBlock(envelopeOf(look, mail.id, mail.envelope), text),
    pick: (next: number) => {
      change({ do: "choose", id: mail.id, choice: next });
    },
  };
};

/** Why an action can't be approved now: the person took the seat, or its mail can't go out yet. */
export const approveBlock = (
  look: Look,
  { name, about }: Teammate,
  { id, change }: Action
): string | undefined => {
  if (look.state.seat === "you") {
    return `You have ${about} now. Hand back to let ${name} go on.`;
  }
  return change.kind === "stage"
    ? undefined
    : sendBlock(
        envelopeOf(look, id, change.envelope),
        look.state.texts[id] ?? change.text
      );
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

/** Who a sent reply went to: the first by name, the rest counted. */
const sentWords = ({ to, cc, bcc }: Envelope, mail: Mail): string => {
  const [first = mail.address] = to;
  const name = first === mail.address ? mail.from : first;
  const others = to.length + cc.length + bcc.length - 1;
  return others > 0 ? `Sent to ${name} and ${others} more` : `Sent to ${name}`;
};

/** What became of a mail, in a few words. */
export const mailWords = (look: Look, mail: Mail): string => {
  const outcome = look.state.outcomes[mail.id];
  if (outcome?.kind === "snoozed") {
    return `Back at ${formatDateTime(outcome.until)}`;
  }
  return {
    sent: sentWords(envelopeOf(look, mail.id, mail.envelope), mail),
    done: "Marked done",
    dismissed: "Dismissed",
  }[outcome?.kind ?? "done"];
};

/** What became of a teammate's work, in a few words. */
export const workWords = (look: Look, teammate: Teammate): string => {
  const { approved, skipped } = standOf(look, teammate);
  if (skipped === 0) {
    return `All ${approved} approved`;
  }
  return approved === 0
    ? `All ${skipped} skipped`
    : `${approved} approved, ${skipped} skipped`;
};

/** A bundle's drafts that still wait, which of those are open, and how many were sent. */
export const draftsOf = (
  { state }: Look,
  { drafts }: Bundle
): { waiting: readonly Mail[]; open: readonly Mail[]; sent: number } => {
  const waiting = drafts.filter(({ id }) => state.outcomes[id] === undefined);
  return {
    waiting,
    open: waiting.filter(
      (draft) => state.unfolded[draft.id] ?? draft === drafts[0]
    ),
    sent: drafts.filter(({ id }) => state.outcomes[id]?.kind === "sent").length,
  };
};
