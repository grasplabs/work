import { isRecord } from "@grasp-os/shared/json";

import type { ExpressionNode } from "./expression-reads.ts";
import {
  expressionShape,
  isExpressionNode,
  parsedExpression,
} from "./expression-reads.ts";
import type { StepData } from "./step-data.ts";
import { unfinishedIn } from "./typed-number.ts";

// Words with data among them, as a person types them: "Can {Customer} go
// ahead?", each name in braces one of the step's data by the name its list
// shows (`token`). Written as the format has it: plain words stay words, as
// a string there is never filled in, and words with data are an expression
// of them. What an expression holds beyond words and that data isn't shown
// so: its own text is. Nor are words that would read as data they aren't,
// beside data that is: another person may be shown what they name. An edit
// keeps how the data in them was read. Pure.

/** Data by the name its words call it. */
export interface NamedData extends StepData {
  /** Its name among words, told apart from every other's. */
  token: string;
}

const isScalar = (kind: string | undefined): boolean =>
  ["string", "number", "boolean", "enum", "timestamp", "duration"].includes(
    kind ?? ""
  );

/** Each way `item` is put in words, the one this page writes first: a missing one says nothing. Never text in quotes, which its name wouldn't say. */
const inWords = (item: StepData): string[] => {
  const { expression, also, kind, maybe } = item;
  const simple = /^[\w$.?[\]"-]+$/u.test(expression)
    ? expression
    : `(${expression})`;
  // Text whose kind nobody says is told as it is: an answer of an app's.
  const written =
    isScalar(kind) || kind === undefined
      ? expression
      : `JSON.stringify(${expression})`;
  return [
    maybe && isScalar(kind) ? `${simple} ?? ""` : written,
    expression,
    `${simple} ?? ""`,
    ...(kind === "string" || kind === "enum"
      ? []
      : [`JSON.stringify(${expression})`]),
    ...also.flatMap((each) => [each, `${each} ?? ""`]),
  ];
};

const readIn = (
  source: string,
  data: readonly NamedData[]
): NamedData | undefined => {
  const shape = expressionShape(source);
  return shape === undefined
    ? undefined
    : data.find(
        (item) =>
          item.only !== "rule" &&
          inWords(item).some((way) => expressionShape(way) === shape)
      );
};

/** The data words may name, by that name in its braces. */
const byName = (data: readonly NamedData[]): Map<string, NamedData> =>
  new Map(
    data
      .filter(({ only }) => only !== "rule")
      .map((item) => [`{${item.token}}`, item])
  );

/** `words` apart from each name in braces among them. */
const partsOf = (words: string): string[] =>
  words.split(/(?<name>\{[^{}]+\})/u);

/** A value as words: how the data they name was read, by its name in braces. */
interface Read {
  words: string;
  ways: ReadonlyMap<string, string>;
}

/**
 * A template as words; none where it holds more than data, reads the same
 * data two ways, or has text beside its data that is a name of data too.
 */
const templateRead = (
  node: ExpressionNode,
  source: string,
  data: readonly NamedData[]
): Read | undefined => {
  const { quasis, expressions } = node;
  if (!Array.isArray(quasis) || !Array.isArray(expressions)) {
    return undefined;
  }
  const names = byName(data);
  const ways = new Map<string, string>();
  let words = "";
  for (const [index, quasi] of quasis.entries()) {
    const held = isRecord(quasi) && isRecord(quasi.value) ? quasi.value : {};
    const { cooked } = held;
    if (
      typeof cooked !== "string" ||
      (expressions.length > 0 &&
        partsOf(cooked).some((part) => names.has(part)))
    ) {
      return undefined;
    }
    words += cooked;
    const read: unknown = expressions[index];
    if (read === undefined) {
      continue;
    }
    const way = isExpressionNode(read)
      ? source.slice(read.start, read.end)
      : "";
    const item = readIn(way, data);
    if (item === undefined) {
      return undefined;
    }
    const name = `{${item.token}}`;
    if (expressionShape(ways.get(name) ?? way) !== expressionShape(way)) {
      return undefined;
    }
    ways.set(name, way);
    words += name;
  }
  return { words, ways };
};

const noWays: ReadonlyMap<string, string> = new Map();

/** `value` as words; none where it holds more than words and data. */
const readOf = (
  value: unknown,
  data: readonly NamedData[]
): Read | undefined => {
  if (value === undefined || value === null) {
    return { words: "", ways: noWays };
  }
  if (typeof value === "string") {
    return { words: value, ways: noWays };
  }
  const source = isRecord(value) ? value.$expr : undefined;
  if (typeof source !== "string") {
    return undefined;
  }
  const whole = readIn(source, data);
  if (whole !== undefined) {
    // Alone it is passed on as it is: among words it is put as words are.
    const name = `{${whole.token}}`;
    return {
      words: name,
      ways: new Map([[name, inWords(whole)[0] ?? whole.expression]]),
    };
  }
  const node = parsedExpression(source)?.node;
  if (node?.type === "Literal" && typeof node.value === "string") {
    return { words: node.value, ways: noWays };
  }
  return node?.type === "TemplateLiteral"
    ? templateRead(node, source, data)
    : undefined;
};

/** The words `value` holds, its data by name; none where it holds more than that. */
export const wordsOf = (
  value: unknown,
  data: readonly NamedData[]
): string | undefined => readOf(value, data)?.words;

/**
 * `data` as it is put among the words of `was`: what those have the name of
 * as text already goes by a name of its own there, so the two are told apart.
 */
export const namedApart = <Item extends NamedData>(
  data: readonly Item[],
  was: unknown
): readonly Item[] => {
  const before = readOf(was, data);
  const texts = new Set(
    partsOf(before?.words ?? "").filter(
      (part) => before?.ways.has(part) !== true
    )
  );
  const taken = new Set([...texts, ...byName(data).keys()]);
  return data.map((item) => {
    if (!texts.has(`{${item.token}}`)) {
      return item;
    }
    let count = 2;
    while (taken.has(`{${item.token} ${String(count)}}`)) {
      count += 1;
    }
    const token = `${item.token} ${String(count)}`;
    taken.add(`{${token}}`);
    return { ...item, token };
  });
};

/** Every text a person wrote in `value`, its details and lists too, as their fields show it: no number, pick or formula. */
export const textsIn = (
  value: unknown,
  data: readonly NamedData[]
): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((each) => textsIn(each, data));
  }
  if (isRecord(value) && typeof value.$expr !== "string") {
    return Object.values(value).flatMap((each) => textsIn(each, data));
  }
  const words = wordsOf(value, data);
  return words === undefined ||
    unfinishedIn(value) !== undefined ||
    byName(data).has(words)
    ? []
    : [words];
};

/** `words` inside a template, with what would end it or start a value escaped: every `$`, as a brace may follow it from the next part. */
const inTemplate = (words: string): string =>
  words.replaceAll(/[\\`$]/gu, (found) => `\\${found}`);

/**
 * What `words` are written as: themselves, or an expression where they
 * name data; what they were (`was`) where they are the same. A name in
 * braces that was only text there stays text: data put beside it goes by
 * another (`namedApart`).
 */
export const valueOfWords = (
  words: string,
  data: readonly NamedData[],
  was?: unknown
): unknown => {
  const before = was === undefined ? undefined : readOf(was, data);
  if (before?.words === words) {
    return was;
  }
  const named = byName(namedApart(data, was));
  const parts = partsOf(words);
  if (!parts.some((part) => named.has(part))) {
    return words;
  }
  const only = parts.filter((part) => part !== "");
  const [whole] = only.map((part) => named.get(part));
  if (only.length === 1 && whole?.kind === "string" && !whole.maybe) {
    return { $expr: whole.expression };
  }
  const body = parts
    .map((part) => {
      const item = named.get(part);
      return item === undefined
        ? inTemplate(part)
        : `\${${before?.ways.get(part) ?? inWords(item)[0] ?? item.expression}}`;
    })
    .join("");
  return { $expr: `\`${body}\`` };
};
