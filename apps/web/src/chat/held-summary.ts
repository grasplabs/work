import { shownVisibly } from "@grasp-os/shared/chat";
import type { ActionDescription } from "@grasp-os/shared/connect";
import { editablePath } from "@grasp-os/shared/held-edits";

import { toolWords } from "../connections/tool-choices.ts";
import type { ChatDraft } from "./held-drafts.ts";

// What a held call sends, as its card says it to someone who reads no
// JSON: a few rows, each a label and the value the input holds there,
// built the same way for every tool, with no list of tools. A tool that
// describes its call (a native connector's `describe`) gives its own
// labels and values; any other input's properties are labelled by their
// names, in plain words ("to_recipients" reads "To recipients"). Nothing
// is reworded: a text is the input's own text, every character nobody
// sees shown as an escape (`shownVisibly`); a nested value is said by
// what it holds ("2 items", "Name, email and phone"), never guessed at.
// What a row can't show whole is cut where the card shows it, visibly
// (`cutOf`), and generic calls keep the exact input one press away.

/** Most rows a call's summary shows; the rest are counted, in the exact input. */
const summaryRows = 6;

/**
 * Lines of a text shown before the rest waits behind "Show more": a short
 * email of a greeting, two paragraphs and a sign-off reads whole.
 */
const cutLines = 6;

/** Characters of a text shown before the rest waits behind "Show more". */
const cutCharacters = 280;

/** The part of a word a cut ends in. */
const lastPartWord = /\S+$/u;

/** Items of a list shown before the rest waits behind "Show more". */
export const cutItems = 5;

/** What one row of a summary holds, as the input holds it. */
export type SummaryValue =
  /** A text, or a number as its digits: every character nobody sees as an escape. */
  | { kind: "text"; text: string }
  /** A list of texts, each as `text` is. */
  | { kind: "list"; items: string[] }
  /** Yes or no. */
  | { kind: "flag"; on: boolean }
  /** A value that holds named parts: their names, in plain words. */
  | { kind: "parts"; names: string[] }
  /** A list of values that aren't texts: how many. */
  | { kind: "count"; count: number };

/** One row: what it is (`label`, `null` for an input that is one value), and what it holds. */
interface SummaryRow {
  /** The input's property it shows, which keys it. */
  key: string;
  label: string | null;
  value: SummaryValue;
  /**
   * Where the input holds it, when it is words its person may change on
   * the card (`HeldEdits`): shown exactly as it is and explicitly editable.
   */
  place?: readonly string[];
}

/** A held call's summary: its rows, and how many more the exact input holds. */
export interface Summary {
  rows: SummaryRow[];
  /** Rows past `summaryRows`, or left out as empty: said, never dropped unsaid. */
  more: number;
}

/** A property name in plain words: `to_recipients` reads "To recipients", `issueTitle` "Issue title". */
const labelOf = (key: string): string => toolWords(shownVisibly(key), "");

/**
 * A property that names something by an ID (`team_id`, `labelIds`,
 * `id`): a code that says nothing to a person, left to the exact input
 * and counted there.
 */
const namesById = /(?:^|[_-])(?:ids?|IDs?)$|[a-z\d](?:Ids?|IDs?)$/u;

/** Whether `value` is a plain object, not a list. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list item's words, when it is a text or a number; else nothing. */
const itemWords = (item: unknown): string | undefined => {
  if (typeof item === "string") {
    return shownVisibly(item);
  }
  return typeof item === "number" ? String(item) : undefined;
};

/** A list as a row shows it: its texts; the names of named parts (files); else how many. */
const listValue = (items: readonly unknown[]): SummaryValue => {
  const words = items.map(itemWords);
  if (words.every((word) => word !== undefined)) {
    return { kind: "list", items: words };
  }
  const names = items.map((item) =>
    isRecord(item) && typeof item.name === "string"
      ? shownVisibly(item.name)
      : undefined
  );
  if (names.every((name) => name !== undefined)) {
    return { kind: "list", items: names };
  }
  return { kind: "count", count: items.length };
};

/**
 * One input value as a row shows it, or nothing for one that holds
 * nothing to read (`null`, an empty text, list or object), which the
 * summary counts in `more`.
 */
const valueOf = (value: unknown): SummaryValue | undefined => {
  if (typeof value === "string") {
    return value === ""
      ? undefined
      : { kind: "text", text: shownVisibly(value) };
  }
  if (typeof value === "number") {
    return { kind: "text", text: String(value) };
  }
  if (typeof value === "boolean") {
    return { kind: "flag", on: value };
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? undefined : listValue(value);
  }
  if (isRecord(value)) {
    const names = Object.keys(value).map(labelOf);
    return names.length === 0 ? undefined : { kind: "parts", names };
  }
  return undefined;
};

/** A described value as a row shows it: the tool's own text, or its list. */
const describedValue = (value: string | string[]): SummaryValue | undefined => {
  if (typeof value === "string") {
    return value === ""
      ? undefined
      : { kind: "text", text: shownVisibly(value) };
  }
  return value.length === 0
    ? undefined
    : { kind: "list", items: value.map(shownVisibly) };
};

/** The row's `place`, when `held`, the input's value at `key`, is words the row shows as they are. */
const placeOf = (
  key: string,
  held: unknown,
  value: SummaryValue
): Pick<SummaryRow, "place"> =>
  value.kind === "text" && value.text === held && editablePath([key])
    ? { place: [key] }
    : {};

/** The input as JSON reads it, or the text itself when it isn't JSON. */
const parsed = (input: string): unknown => {
  try {
    const value: unknown = JSON.parse(input);
    return value;
  } catch {
    return input;
  }
};

// A structured draft has no raw disclosure. Show every remaining field,
// including nested values such as Graph's replyTo, without repeating
// the original recipients or prose alongside the person's edits.
export const draftSummaryOf = (
  input: string,
  description: ActionDescription | undefined,
  draft: ChatDraft
): Summary => {
  const held = parsed(input);
  const rows: SummaryRow[] = [];
  if (!isRecord(held)) {
    return { rows, more: 0 };
  }
  const paths: readonly (readonly string[])[] =
    description?.shows === undefined
      ? Object.values(draft.places)
      : Object.values(description.shows).filter(
          (path) => typeof path !== "string"
        );
  const labels = new Map(
    description?.fields.map((field) => [field.input, shownVisibly(field.label)])
  );
  const visit = (
    value: unknown,
    path: string[],
    label: string,
    covered: readonly (readonly string[])[]
  ) => {
    if (covered.some((part) => part.length === 0)) {
      return;
    }
    if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        visit(
          child,
          [...path, key],
          label === ""
            ? (labels.get(key) ?? labelOf(key))
            : `${label} · ${labelOf(key)}`,
          covered.filter(([first]) => first === key).map(([, ...rest]) => rest)
        );
      }
      return;
    }
    if (
      Array.isArray(value) &&
      value.some((item) => typeof item === "object")
    ) {
      for (const [index, item] of value.entries()) {
        visit(item, [...path, String(index)], `${label} ${index + 1}`, covered);
      }
      return;
    }
    const shown = valueOf(value);
    const [key] = path;
    if (shown !== undefined && key !== undefined) {
      rows.push({
        key: path.length === 1 ? key : JSON.stringify(path),
        label,
        value: shown,
        ...(path.length === 1 ? placeOf(key, value, shown) : {}),
      });
    }
  };
  visit(held, [], "", [...paths, ...draft.shown.map((key) => [key])]);
  return { rows, more: 0 };
};

/**
 * What a held call sends, as its card's rows: the tool's own description
 * first (`description`), then each property of `input` it doesn't
 * describe, in the input's order, labelled by its name. A property the
 * card shows elsewhere (a visit's address) is left out, and not counted.
 * At most `summaryRows` rows, with the rest and empty values in `more`.
 */
export const summaryOf = (
  input: string,
  description?: ActionDescription,
  elsewhere: (key: string, value: unknown) => boolean = () => false
): Summary => {
  const all: (SummaryRow | undefined)[] = [];
  const described = new Set<string>();
  const whole = parsed(input);
  const held = isRecord(whole) ? whole : {};
  for (const field of description?.fields ?? []) {
    described.add(field.input);
    if (elsewhere(field.input, held[field.input])) {
      continue;
    }
    const value = describedValue(field.value);
    all.push(
      value === undefined
        ? undefined
        : {
            key: field.input,
            label: shownVisibly(field.label),
            value,
            ...placeOf(field.input, held[field.input], value),
          }
    );
  }
  if (isRecord(whole)) {
    for (const [key, value] of Object.entries(whole)) {
      if (described.has(key) || elsewhere(key, value)) {
        continue;
      }
      const shown = namesById.test(key) ? undefined : valueOf(value);
      all.push(
        shown === undefined
          ? undefined
          : {
              key,
              label: labelOf(key),
              value: shown,
              ...placeOf(key, value, shown),
            }
      );
    }
  } else if (description === undefined) {
    const value = valueOf(whole);
    all.push(value === undefined ? undefined : { key: "", label: null, value });
  }
  const rows = all.filter((row) => row !== undefined);
  return {
    rows: rows.slice(0, summaryRows),
    more: all.length - Math.min(rows.length, summaryRows),
  };
};

/**
 * A text as a row first shows it: its start, at most `lines` lines and
 * `characters` characters, and whether that cuts it short, measured on
 * the text as shown (its escapes count). A cut start ends with a whole
 * word, so the "…" after it follows the words, never half of one.
 */
export const cutOf = (
  text: string,
  lines = cutLines,
  characters = cutCharacters
): { start: string; cut: boolean } => {
  const start = text
    .split("\n")
    .slice(0, lines)
    .join("\n")
    .slice(0, characters);
  if (start.length === text.length) {
    return { start, cut: false };
  }
  const inWord = /\S/u.test(text.charAt(start.length));
  const whole = inWord ? start.replace(lastPartWord, "") : start;
  // One word longer than the cut keeps its start.
  return { start: (whole === "" ? start : whole).trimEnd(), cut: true };
};

/** Longest value a call's card says on its one line. */
const tellingLength = 80;

/**
 * The one value that says most of a call at a glance, for its card's one
 * line: its first row that is a short text on one line, or a short
 * list of such texts; none when no row is.
 */
export const tellingOf = (
  summary: Summary,
  list: (items: readonly string[]) => string
): string | undefined => {
  for (const { value } of summary.rows) {
    let words: string | undefined;
    if (value.kind === "text") {
      words = value.text;
    } else if (value.kind === "list") {
      words = list(value.items);
    }
    if (
      words !== undefined &&
      words.length <= tellingLength &&
      !words.includes("\n")
    ) {
      return words;
    }
  }
  return undefined;
};
