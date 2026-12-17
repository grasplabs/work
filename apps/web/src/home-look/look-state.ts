import { useReducer } from "react";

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
import { typed } from "./history.ts";
import type { Step } from "./history.ts";
import { isAddress } from "./recipients.ts";
import type { Span } from "./words-picked.ts";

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

/** The lines that come and go: each on its own, so both can be there at once. */
export const copies = ["cc", "bcc"] as const;
export type Copy = (typeof copies)[number];

/** A text that was written in: how it reads, what was done to it, and what was taken back. */
interface Writing {
  text: string;
  steps: readonly Step[];
  undone: readonly { text: string; step: Step }[];
}

export interface LookState {
  outcomes: Readonly<Record<string, Outcome>>;
  /** The answer picked for each mail. */
  choices: Readonly<Record<string, number>>;
  /** Texts changed, by what they belong to (`wordsKey`). */
  writings: Readonly<Record<string, Writing>>;
  /** What was changed on an envelope, by the mail or the action it is on. */
  envelopes: Readonly<Record<string, Partial<Envelope>>>;
  /** The Cc and Bcc lines an envelope shows, once one was opened or closed. */
  lines: Readonly<Record<string, readonly Copy[]>>;
  /** The mails and actions that go out without a signature. */
  unsigned: Readonly<Record<string, boolean>>;
  /** The drafts of a bundle opened or folded, else its first is open. */
  unfolded: Readonly<Record<string, boolean>>;
  /** The draft that opened by itself as another left, until the person does something with it. */
  opened?: string;
  stages: Readonly<Record<string, string>>;
  verdicts: Readonly<Record<string, Verdict>>;
  /** Who writes to the teammate's contact now. */
  seat: "teammate" | "you";
  note: string;
  /** How often the page started over: each time, its cards are drawn anew. */
  round: number;
}

export type LookChange =
  /** `among` are the drafts it stands with: the next one that waits opens. */
  | { do: "leave"; id: string; outcome: Outcome; among?: readonly string[] }
  | { do: "back"; id: string }
  | { do: "choose"; id: string; choice: number }
  | { do: "write"; key: string; from: string; text: string }
  | {
      do: "rewrite";
      key: string;
      from: string;
      text: string;
      picked: Span;
      placed: Span;
    }
  | { do: "undo"; key: string }
  | { do: "redo"; key: string }
  | { do: "sign"; id: string; signed: boolean }
  | { do: "unfold"; ids: readonly string[]; open: boolean }
  | { do: "address"; id: string; changed: Partial<Envelope> }
  | { do: "line"; id: string; ready: Envelope; line: Copy; open: boolean }
  /** The envelope was left: its lines with nobody on them go. */
  | { do: "tidy"; id: string; ready: Envelope }
  | { do: "stage"; id: string; stage: string }
  | { do: "judge"; ids: readonly string[]; verdict: Verdict }
  | { do: "unjudge"; id: string }
  | { do: "seat"; seat: LookState["seat"] }
  | { do: "note"; note: string }
  | { do: "reset" };

export const fresh: LookState = {
  outcomes: {},
  choices: {},
  writings: {},
  envelopes: {},
  lines: {},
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

/** Whether a draft is open: as it was left, else only the first of them. */
const isUnfolded = (
  state: LookState,
  id: string,
  among: readonly string[]
): boolean => state.unfolded[id] ?? id === among[0];

/** The draft after this one that still waits, round to the first. */
export const nextDraft = (
  { outcomes }: LookState,
  id: string,
  among: readonly string[]
): string | undefined => {
  const at = among.indexOf(id);
  return [...among.slice(at + 1), ...among.slice(0, at)].find(
    (each) => outcomes[each] === undefined
  );
};

/** An envelope as it stands: how it was made ready, and what was changed on it. */
const envelopeIn = (
  state: LookState,
  id: string,
  ready: Envelope
): Envelope => ({ ...ready, ...state.envelopes[id] });

/** The Cc and Bcc lines an envelope shows: those opened, else those with people on them from the start. */
export const linesOf = (
  { state }: Pick<Look, "state">,
  id: string,
  ready: Envelope
): readonly Copy[] =>
  state.lines[id] ?? copies.filter((line) => ready[line].length > 0);

/** The person did something with a mail: it stays open, however it came to be. */
const touched = (state: LookState, id: string): LookState => {
  if (state.opened !== id) {
    return state;
  }
  const { opened: _, ...rest } = state;
  return rest;
};

/** The mail a text belongs to: what stands before its answer's number in its key. */
const ownerOf = (key: string): string => key.split(":")[0] ?? key;

const reduceWriting = (
  state: LookState,
  change: Extract<LookChange, { key: string }>
): LookState => {
  const { key } = change;
  const was = state.writings[key];
  const keep = (next: Writing): LookState => ({
    ...touched(state, ownerOf(key)),
    writings: { ...state.writings, [key]: next },
  });
  switch (change.do) {
    case "write": {
      const { from, text } = change;
      return from === text
        ? state
        : keep({
            text,
            steps: typed(was?.steps ?? [], from, text),
            undone: [],
          });
    }
    case "rewrite": {
      const { from, text, picked, placed } = change;
      const step = { kind: "rewritten", before: from, picked, placed } as const;
      return keep({ text, steps: [...(was?.steps ?? []), step], undone: [] });
    }
    case "undo": {
      const step = was?.steps.at(-1);
      return was === undefined || step === undefined
        ? state
        : keep({
            text: step.before,
            steps: was.steps.slice(0, -1),
            undone: [...was.undone, { text: was.text, step }],
          });
    }
    case "redo": {
      const next = was?.undone.at(-1);
      return was === undefined || next === undefined
        ? state
        : keep({
            text: next.text,
            steps: [...was.steps, next.step],
            undone: was.undone.slice(0, -1),
          });
    }
    default: {
      return change satisfies never;
    }
  }
};

/** A mail leaves, and the next one that waits opens. */
const leave = (
  state: LookState,
  change: Extract<LookChange, { do: "leave" }>
): LookState => {
  const { id, outcome, among = [] } = change;
  const next = nextDraft(state, id, among);
  const opens = next !== undefined && !isUnfolded(state, next, among);
  const { opened: _, ...rest } = state;
  return {
    ...rest,
    outcomes: { ...state.outcomes, [id]: outcome },
    ...(opens
      ? { unfolded: { ...state.unfolded, [next]: true }, opened: next }
      : {}),
  };
};

/** It opens again as it was, and what opened in its place folds, unless the person did something with that. */
const back = (state: LookState, id: string): LookState => {
  const { opened, ...rest } = touched(state, id);
  return {
    ...rest,
    outcomes: without(state.outcomes, id),
    unfolded: {
      ...state.unfolded,
      ...(opened === undefined ? {} : { [opened]: false }),
      [id]: true,
    },
  };
};

const reduceLines = (
  state: LookState,
  change: Extract<LookChange, { do: "line" | "tidy" }>
): LookState => {
  switch (change.do) {
    case "line": {
      const { id, ready, line, open } = change;
      const shown = linesOf({ state }, id, ready);
      return {
        ...touched(state, id),
        lines: {
          ...state.lines,
          [id]: copies.filter((each) =>
            each === line ? open : shown.includes(each)
          ),
        },
        ...(open
          ? {}
          : {
              envelopes: {
                ...state.envelopes,
                [id]: { ...state.envelopes[id], [line]: [] },
              },
            }),
      };
    }
    case "tidy": {
      const { id, ready } = change;
      const envelope = envelopeIn(state, id, ready);
      const shown = linesOf({ state }, id, ready);
      const used = shown.filter((line) => envelope[line].length > 0);
      return used.length === shown.length
        ? state
        : { ...state, lines: { ...state.lines, [id]: used } };
    }
    default: {
      return change satisfies never;
    }
  }
};

export const reduce = (state: LookState, change: LookChange): LookState => {
  if ("key" in change) {
    return reduceWriting(state, change);
  }
  if ("ready" in change) {
    return reduceLines(state, change);
  }
  switch (change.do) {
    case "leave": {
      return leave(state, change);
    }
    case "back": {
      return back(state, change.id);
    }
    case "choose": {
      return {
        ...touched(state, change.id),
        choices: { ...state.choices, [change.id]: change.choice },
      };
    }
    case "sign": {
      return {
        ...touched(state, change.id),
        unsigned: { ...state.unsigned, [change.id]: !change.signed },
      };
    }
    case "unfold": {
      const said = change.ids.map((id) => [id, change.open] as const);
      const { opened } = state;
      return {
        ...(opened !== undefined && change.ids.includes(opened)
          ? touched(state, opened)
          : state),
        unfolded: { ...state.unfolded, ...Object.fromEntries(said) },
      };
    }
    case "address": {
      return {
        ...touched(state, change.id),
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

/** What the words on a card are read from: the page's state alone. */
type Seen = Pick<Look, "state">;

export const envelopeOf = (
  { state }: Seen,
  id: string,
  ready: Envelope
): Envelope => envelopeIn(state, id, ready);

/** A text as it stands, and what was done to it. */
export const writingOf = (
  { state }: Seen,
  key: string,
  ready: string
): Writing => state.writings[key] ?? { text: ready, steps: [], undone: [] };

/** How a mail is signed: as its mailbox signs, unless the person took that off. */
export const signatureOf = (look: Seen, id: string, ready: Envelope) => {
  const { from } = envelopeOf(look, id, ready);
  return look.state.unsigned[id] === true
    ? undefined
    : mailboxes.find(({ address }) => address === from)?.signature;
};

/** All a mail says as it goes out, its signature under it: what Copy takes. */
export const wholeText = (
  look: Seen,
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
    return `“${wrong}” isn't a full address yet.`;
  }
  return text.trim() === "" ? "Write your message first." : undefined;
};

/** A mail's reply as it stands: the answer picked, its words, and who gets it. */
export const replyOf = (look: Look, mail: Mail) => {
  const { state, change } = look;
  const choice = state.choices[mail.id] ?? 0;
  const key = `${mail.id}:${choice}`;
  const ready = mail.angles[choice]?.draft ?? "";
  const { text } = writingOf(look, key, ready);
  return {
    choice,
    key,
    ready,
    text,
    blocked: sendBlock(envelopeOf(look, mail.id, mail.envelope), text),
    pick: (next: number) => {
      change({ do: "choose", id: mail.id, choice: next });
    },
  };
};

/** "Sophie Laurent", "Sophie Laurent and 2 more", or the address where it is someone else. */
const whoGets = (
  { to, cc, bcc }: Envelope,
  known: { address: string; name: string }
): string => {
  const [first = known.address] = to;
  const name = first === known.address ? known.name : first;
  const others = to.length + cc.length + bcc.length - 1;
  return others > 0 ? `${name} and ${others} more` : name;
};

/**
 * A teammate's action as the person made it: its title while it waits,
 * what was done once approved, and why it can't be approved now. One
 * Approve, Approve all and the receipts all read it here, so none says
 * what was first proposed once that was changed.
 */
export const actionOf = (
  look: Seen,
  { name, about, contact }: Teammate,
  { id, change }: Action
): { title: string; done: string; blocked: string | undefined } => {
  const handling =
    look.state.seat === "you"
      ? `You're handling ${about}. Hand back to let ${name} go on.`
      : undefined;
  if (change.kind === "stage") {
    const stage = look.state.stages[id] ?? change.stage;
    return {
      title: `Move ${about} to ${stage}`,
      done: `Moved ${about} to ${stage}`,
      blocked:
        handling ??
        (stage === change.from
          ? `${about} is in ${stage} already. Pick another stage.`
          : undefined),
    };
  }
  const envelope = envelopeOf(look, id, change.envelope);
  const who = whoGets(envelope, {
    address: contact.address,
    name: `${contact.name} at ${about}`,
  });
  return {
    title:
      envelope.to.length === 0 ? `${change.asks} …` : `${change.asks} ${who}`,
    done: `${change.done} ${who}`,
    blocked:
      handling ?? sendBlock(envelope, writingOf(look, id, change.text).text),
  };
};

/** The teammate's work still open, and what became of the rest. */
export const standOf = ({ state }: Seen, { actions }: Teammate) => {
  const count = (verdict: Verdict) =>
    actions.filter(({ id }) => state.verdicts[id] === verdict).length;
  return {
    waiting: actions.filter(({ id }) => state.verdicts[id] === undefined),
    approved: count("approved"),
    skipped: count("skipped"),
  };
};

/** What became of a mail, in a few words. */
export const mailWords = (look: Seen, mail: Mail): string => {
  const outcome = look.state.outcomes[mail.id];
  if (outcome?.kind === "snoozed") {
    return `Back at ${formatDateTime(outcome.until)}`;
  }
  const envelope = envelopeOf(look, mail.id, mail.envelope);
  return {
    sent: `Sent to ${whoGets(envelope, { address: mail.address, name: mail.from })}`,
    done: "Marked done",
    dismissed: "Dismissed",
  }[outcome?.kind ?? "done"];
};

/** How a teammate's work stands, in a few words: who has it first, then what waits or became of it. */
export const workWords = (look: Seen, teammate: Teammate): string => {
  const { waiting, approved, skipped } = standOf(look, teammate);
  if (waiting.length > 0) {
    if (look.state.seat === "you") {
      return `You're handling ${teammate.about}`;
    }
    return waiting.length === 1
      ? "1 thing ready for your sign-off"
      : `${waiting.length} things ready for your sign-off`;
  }
  if (skipped === 0) {
    return `All ${approved} approved`;
  }
  return approved === 0
    ? `All ${skipped} skipped`
    : `${approved} approved, ${skipped} skipped`;
};

const kindWords: Record<Outcome["kind"], string> = {
  sent: "sent",
  done: "marked done",
  snoozed: "snoozed",
  dismissed: "dismissed",
};

/**
 * How a bundle stands, each outcome by its own name: nothing that was
 * snoozed or dismissed counts as sent.
 */
export const progressWords = ({ state }: Seen, { drafts }: Bundle): string => {
  const total = drafts.length;
  const kinds = drafts.flatMap(({ id }) => state.outcomes[id]?.kind ?? []);
  const waiting = total - kinds.length;
  const parts = (["sent", "done", "snoozed", "dismissed"] as const)
    .map((kind) => ({
      kind,
      count: kinds.filter((each) => each === kind).length,
    }))
    .filter(({ count }) => count > 0);
  const [first] = parts;
  if (first === undefined) {
    return `${total} drafts ready`;
  }
  if (parts.length === 1 && waiting === 0) {
    return first.kind === "sent" || first.kind === "done"
      ? `All ${total} drafts ${kindWords[first.kind]}`
      : `${total} drafts ${kindWords[first.kind]}`;
  }
  if (parts.length === 1 && first.kind === "sent") {
    return `${first.count} of ${total} sent`;
  }
  return [
    ...parts.map(({ kind, count }) => `${count} ${kindWords[kind]}`),
    ...(waiting > 0 ? [`${waiting} remaining`] : []),
  ].join(" · ");
};

/** What became of an item as a whole, for its mark: all put off, all dismissed, else done. */
export const outcomeKind = (
  { state }: Seen,
  mails: readonly Mail[]
): "done" | "snoozed" | "dismissed" => {
  const kinds = new Set(mails.map(({ id }) => state.outcomes[id]?.kind));
  const [only] = kinds;
  return kinds.size === 1 && (only === "snoozed" || only === "dismissed")
    ? only
    : "done";
};

/** A bundle's drafts that still wait, and which of those are open. */
export const draftsOf = (
  { state }: Seen,
  { drafts }: Bundle
): { waiting: readonly Mail[]; open: readonly Mail[] } => {
  const among = drafts.map(({ id }) => id);
  const waiting = drafts.filter(({ id }) => state.outcomes[id] === undefined);
  return {
    waiting,
    open: waiting.filter(({ id }) => isUnfolded(state, id, among)),
  };
};
