import { builtinOf, callbackMethods } from "@grasp-os/runtime/expression-calls";
import { isRecord } from "@grasp-os/shared/json";

import { fieldsIn, mayMiss } from "./step-data.ts";
import type { StepData } from "./step-data.ts";

// What a formula says up to the caret, half written as it is there: too
// unfinished for the format's parser, which takes only a whole expression.
// So its words are told apart here as JavaScript tells them (quotes,
// templates, comments, brackets), and what stands before a `.` is followed
// back to the data it starts from, call by call, to know what it comes to
// (`args.body.split(",")` is a list of text). What isn't sure stays unknown.
// Pure.

type JsonRecord = Record<string, unknown>;

/** What a method gives: a kind, a list of text, or what it is called on, whole, item by item or remade. */
type Gives =
  | "string"
  | "number"
  | "boolean"
  | "texts"
  | "same"
  | "item"
  | "flat"
  | "flatMap"
  | "initial"
  | "list";

/**
 * Every method an expression may call (the runtime's `allowedMethods`), and
 * `length`: on what, how it is written, how far from its end typing goes on,
 * what it gives, and how many values it takes at the most.
 */
export const methods = {
  trim: ["text", "trim()", 0, "string", 0],
  trimStart: ["text", "trimStart()", 0, "string", 0],
  trimEnd: ["text", "trimEnd()", 0, "string", 0],
  toLowerCase: ["text", "toLowerCase()", 0, "string", 0],
  toUpperCase: ["text", "toUpperCase()", 0, "string", 0],
  textIncludes: ["text", 'includes("")', 2, "boolean", 2],
  startsWith: ["text", 'startsWith("")', 2, "boolean", 2],
  endsWith: ["text", 'endsWith("")', 2, "boolean", 2],
  textIndexOf: ["text", 'indexOf("")', 2, "number", 2],
  textLastIndexOf: ["text", 'lastIndexOf("")', 2, "number", 2],
  replace: ["text", 'replace("", "")', 6, "string", 2],
  replaceAll: ["text", 'replaceAll("", "")', 6, "string", 2],
  padStart: ["text", "padStart()", 1, "string", 2],
  padEnd: ["text", "padEnd()", 1, "string", 2],
  textSlice: ["text", "slice(0, )", 1, "string", 2],
  split: ["text", 'split("")', 2, "texts", 2],
  textAt: ["text", "at(0)", 0, "item", 1],
  textConcat: ["text", 'concat("")', 2, "string", Infinity],
  textLength: ["text", "length", 0, "number", 0],
  listLength: ["list", "length", 0, "number", 0],
  listIncludes: ["list", "includes()", 1, "boolean", 2],
  listIndexOf: ["list", "indexOf()", 1, "number", 2],
  listLastIndexOf: ["list", "lastIndexOf()", 1, "number", 2],
  listAt: ["list", "at(0)", 0, "item", 1],
  listSlice: ["list", "slice(0, )", 1, "same", 2],
  listConcat: ["list", "concat()", 1, "same", Infinity],
  join: ["list", 'join(", ")', 0, "string", 1],
  map: ["list", "map((item) => )", 1, "list", 1],
  filter: ["list", "filter((item) => )", 1, "same", 1],
  some: ["list", "some((item) => )", 1, "boolean", 1],
  every: ["list", "every((item) => )", 1, "boolean", 1],
  find: ["list", "find((item) => )", 1, "item", 1],
  findIndex: ["list", "findIndex((item) => )", 1, "number", 1],
  flat: ["list", "flat()", 0, "flat", 1],
  flatMap: ["list", "flatMap((item) => )", 1, "flatMap", 1],
  toSorted: ["list", "toSorted((a, b) => )", 1, "same", 1],
  toReversed: ["list", "toReversed()", 0, "same", 0],
  reduce: ["list", "reduce((acc, item) => , 0)", 4, "initial", 2],
  toFixed: ["number", "toFixed(2)", 0, "string", 1],
} as const satisfies Record<
  string,
  readonly ["text" | "list" | "number", string, number, Gives, number]
>;

export type Method = keyof typeof methods;

/** The name `method` is called by. */
export const methodName = (method: Method): string =>
  methods[method][1].split("(")[0] ?? "";

const isMethod = (name: string): name is Method => Object.hasOwn(methods, name);

/** Every one of them, in the order they are offered. */
export const allMethods: readonly Method[] =
  Object.keys(methods).filter(isMethod);

/** Every name an expression may never read (the runtime's `blockedProperties`). */
export const blockedNames: ReadonlySet<string> = new Set([
  "constructor",
  "prototype",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

/** The details of what `type` says that an expression may read. */
export const detailsIn = (type: unknown): JsonRecord =>
  Object.fromEntries(
    Object.entries(fieldsIn(type)).filter(([name]) => !blockedNames.has(name))
  );

const holders: Readonly<Record<string, "text" | "list" | "number">> = {
  string: "text",
  enum: "text",
  array: "list",
  number: "number",
};

/** What part of a formula comes to: its descriptor, where it is known, and whether it may be missing. */
export interface Shape {
  readonly type: JsonRecord | undefined;
  readonly maybe: boolean;
}

const unknown: Shape = { type: undefined, maybe: false };

const holderOf = ({ type }: Shape) => holders[String(type?.kind)];

/** The methods of what `shape` says. */
export const methodsOf = (shape: Shape): Method[] => {
  const holder = holderOf(shape);
  return allMethods.filter((each) => methods[each][0] === holder);
};

/** What is in the list, or the text, `shape` says: missing past its end. */
const itemOf = ({ type }: Shape): Shape => {
  if (type?.kind !== "array") {
    return { type: { kind: "string" }, maybe: true };
  }
  return { type: isRecord(type.item) ? type.item : undefined, maybe: true };
};

/** An array made by `flat`, `flatMap` or `map`, preserving nullability of flattened entries. */
const listOf = (
  owner: Shape,
  gives: "flat" | "flatMap" | "list",
  made: () => Shape
): Shape => {
  const { type, maybe } =
    gives === "flat"
      ? {
          type: isRecord(owner.type?.item) ? owner.type.item : undefined,
          maybe: false,
        }
      : made();
  if (gives !== "list" && type?.kind === "array") {
    // Flattening keeps null/undefined entries rather than dropping them.
    if (!maybe && !mayMiss(type)) {
      return { type, maybe: false };
    }
    const item = isRecord(type.item)
      ? { ...type.item, nullable: true }
      : undefined;
    return { type: { kind: "array", item }, maybe: false };
  }
  if (gives === "flat") {
    return { ...owner, maybe: false };
  }
  // What may be missing as it is made may be as it is read.
  const item = maybe && type !== undefined ? { ...type, nullable: true } : type;
  return { type: { kind: "array", item }, maybe: false };
};

/** What `name` gives of `owner`: a method called, or its length. */
const givenBy = (
  owner: Shape,
  name: string,
  /** What a callback makes of each item, or the initial value of a reduction. */
  made: () => Shape
): Shape => {
  const method = methodsOf(owner).find((each) => methodName(each) === name);
  if (method === undefined) {
    return unknown;
  }
  const gives: Gives = methods[method][3];
  switch (gives) {
    case "texts": {
      const item = { kind: "string" };
      return { type: { kind: "array", item }, maybe: false };
    }
    case "same": {
      return { ...owner, maybe: false };
    }
    case "item": {
      return itemOf(owner);
    }
    case "initial": {
      return made();
    }
    case "flat":
    case "flatMap":
    case "list": {
      return listOf(owner, gives, made);
    }
    case "string":
    case "number":
    case "boolean": {
      return { type: { kind: gives }, maybe: false };
    }
    default: {
      return gives satisfies never;
    }
  }
};

interface Token {
  readonly kind: "name" | "text" | "number" | "mark";
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** The bracket it stands in, by its place; -1 in none. */
  readonly within: number;
  /** First comma directly in this bracket, between arguments of a call. */
  separator?: number;
  /** The place of the bracket it opens or closes the other end of. */
  pair?: number;
}

const lexeme =
  /(?<space>\s+|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n\r\u2028\u2029]*[\n\r\u2028\u2029])|(?<text>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<cut>["']|\/[*/])|(?<name>[\p{ID_Start}$_][\p{ID_Continue}$]*)|(?<number>\d[\w.]*)|(?<mark>\?\.(?!\d)|\.{3}|=>|\?\?|\|\||.)/suy;

/** A template's words, up to its end or the `${` of what it reads. */
const templateWords = /(?:[^`\\$]|\\.|\$(?!\{))*(?<stop>`|\$\{)?/suy;

const closing: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "${": "}",
};

/** The words of `text`, and the bracket open at its end (-1: none); undefined where that is among quoted words or in a comment, with the words before those. */
const tokensOf = (
  text: string
): { tokens: Token[]; within: number | undefined } => {
  const tokens: Token[] = [];
  // The brackets still open, the innermost last; `template`: where the one it reads for began.
  const open: { at: number; template?: number }[] = [];
  const push = (kind: Token["kind"], start: number, end: number): void => {
    const within = open.at(-1)?.at ?? -1;
    const word = text.slice(start, end);
    const opener = tokens[within];
    if (word === "," && opener !== undefined) {
      opener.separator ??= tokens.length;
    }
    tokens.push({ kind, text: word, start, end, within });
  };
  let at = 0;
  /** Reads a template on from `at`, one that began at `start`; false where it doesn't end. */
  const readTemplate = (start: number): boolean => {
    templateWords.lastIndex = at;
    const stop = templateWords.exec(text)?.groups?.stop;
    at = templateWords.lastIndex;
    if (stop === "`") {
      // What it read is behind it: one text.
      tokens.splice(tokens.findLastIndex((each) => each.end <= start) + 1);
      push("text", start, at);
    } else if (stop !== undefined) {
      push("mark", at - stop.length, at);
      open.push({ at: tokens.length - 1, template: start });
    }
    return stop !== undefined;
  };
  while (at < text.length) {
    lexeme.lastIndex = at;
    const groups = lexeme.exec(text)?.groups ?? {};
    const start = at;
    at = Math.max(lexeme.lastIndex, at + 1);
    const { cut, mark } = groups;
    if (cut !== undefined) {
      return { tokens, within: undefined };
    }
    const opener = open.at(-1);
    const opened = opener === undefined ? undefined : tokens[opener.at];
    const kind = (["name", "number", "text"] as const).find(
      (each) => groups[each] !== undefined
    );
    if (kind !== undefined) {
      push(kind, start, at);
    } else if (mark === "`") {
      if (!readTemplate(start)) {
        return { tokens, within: undefined };
      }
    } else if (
      mark !== undefined &&
      opener !== undefined &&
      opened !== undefined &&
      closing[opened.text] === mark
    ) {
      open.pop();
      push("mark", start, at);
      opened.pair = tokens.length - 1;
      const closer = tokens.at(-1);
      if (closer !== undefined) {
        closer.pair = opener.at;
      }
      if (opener.template !== undefined && !readTemplate(opener.template)) {
        return { tokens, within: undefined };
      }
    } else if (mark !== undefined) {
      push("mark", start, at);
      if (Object.hasOwn(closing, mark)) {
        open.push({ at: tokens.length - 1 });
      }
    }
  }
  return { tokens, within: open.at(-1)?.at ?? -1 };
};

/** The callback in the bracket at `at`, itself in parentheses or not: its parameters, where what it gives starts, and the bracket that ends it. */
const arrowIn = (
  tokens: readonly Token[],
  at: number
): { names: readonly string[]; body: number; inside: number } | undefined => {
  for (let inside = at; ; inside += 1) {
    const first = tokens[inside + 1];
    const last = first?.text === "(" ? first.pair : inside + 1;
    if (last !== undefined && tokens[last + 1]?.text === "=>") {
      const names = tokens
        .slice(inside + 1, last + 1)
        .flatMap((each) => (each.kind === "name" ? [each.text] : []));
      return { names, body: last + 2, inside };
    }
    if (first?.text !== "(") {
      return undefined;
    }
  }
};

/** What a call written already is given: how many, and whether the first is a callback. */
export interface Given {
  readonly parameters: number | undefined;
  readonly count: number;
}

/** What a name is called with in `after`, the text past it; none where it isn't called. */
export const givenIn = (after: string): Given | "invalid" | undefined => {
  const { tokens } = tokensOf(after);
  const [opener, first] = tokens;
  if (opener?.text !== "(") {
    return undefined;
  }
  if (first === undefined || opener.pair === 1) {
    return { parameters: undefined, count: 0 };
  }
  // A comma at the end counts as one more: what it is for may still come.
  let count = 1;
  for (const [index, token] of tokens.entries()) {
    if (token.within !== 0) {
      continue;
    }
    if (token.text === "...") {
      return "invalid";
    }
    if (token.text === ",") {
      if (arrowIn(tokens, index) !== undefined) {
        return "invalid";
      }
      count += 1;
    }
  }
  return { parameters: arrowIn(tokens, 0)?.names.length, count };
};

/** A read of one name after another, quoted ones too (`args["due date"]`). */
export const named =
  /^[\w$]+(?:\??\.[\w$]+|(?:\?\.)?\[(?:\d+|"(?:[^"\\]|\\.)*")\])*$/u;

/** `read` as it stands whole beside anything typed: a formula in parentheses. */
export const whole = (read: string): string =>
  named.test(read) ? read : `(${read})`;

/** A read, or a call on one: the first word of it, and what it comes to. */
interface Chain {
  readonly from: number;
  readonly shape: Shape;
}

/** What `owner` holds under `key`. */
const partOf = ({ from, shape }: Chain, key: string | number): Chain => {
  if (typeof key === "number") {
    const holder = holderOf(shape);
    const holds = holder === "list" || holder === "text";
    return { from, shape: holds ? itemOf(shape) : unknown };
  }
  const fields = detailsIn(shape.type);
  const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
  if (isRecord(field)) {
    return { from, shape: { type: field, maybe: mayMiss(field) } };
  }
  return {
    from,
    shape: key === "length" ? givenBy(shape, key, () => unknown) : unknown,
  };
};

/** What the caret stands at. */
interface Reading {
  /** The parameters it may read of the callbacks round it, the innermost first; `each`: the item one is given. */
  readonly params: ReadonlyMap<string, Shape & { readonly each: boolean }>;
  /** Where a callback stands or names its parameters, or a key in brackets: no data is read there. */
  readonly names: boolean;
  /** The name being typed; "" where none is. */
  readonly typed: string;
  /** The `.` or `?.` typed last, and what it goes on from. */
  readonly member?: {
    readonly start: number;
    readonly link: string;
    readonly owner: Shape | undefined;
  };
}

/**
 * How many reads, calls and brackets, one in another, are followed back:
 * more than anyone writes, and few enough never to run out of stack.
 */
const deepest = 64;

/** Resolve chains both up to the caret and in a reduction's initial value past it. */
const chainsIn = (
  text: string,
  tokens: readonly Token[],
  data: readonly StepData[],
  initialAfter?: (call: number) => Shape
) => {
  const isLink = (at: number): boolean =>
    tokens[at]?.text === "." || tokens[at]?.text === "?.";
  const isName = (at: number): boolean => tokens[at]?.kind === "name";
  /** Whether something to read on from ends at `at`. */
  const ends = (at: number): boolean =>
    (isName(at) && tokens[at]?.text !== "typeof") ||
    tokens[at]?.kind === "text" ||
    [")", "]"].includes(tokens[at]?.text ?? "");
  /** Whether the bracket at `at` opens a method called with a callback. */
  const isCallback = (at: number): boolean =>
    tokens[at]?.text === "(" &&
    isName(at - 1) &&
    callbackMethods.has(tokens[at - 1]?.text ?? "") &&
    isLink(at - 2);
  /** Whether the bracket at `at` holds a key of what is before it (`[0]`), not a list. */
  const isKey = (at: number): boolean =>
    tokens[at]?.text === "[" && ends(isLink(at - 1) ? at - 2 : at - 1);
  /** The parameters that what stands `within` a bracket, at `at`, may read, each by the call it is of and its place there. */
  const boundAt = (
    at: number,
    within: number
  ): Map<string, { call: number; place: number }> => {
    const bound = new Map<string, { call: number; place: number }>();
    for (let call = within; call >= 0; call = tokens[call]?.within ?? -1) {
      const arrow = isCallback(call) ? arrowIn(tokens, call) : undefined;
      if (arrow !== undefined && at >= arrow.body) {
        // A reduction's initial value is outside its callback.
        const separator = tokens[call]?.separator;
        if (separator !== undefined && at > separator) {
          continue;
        }
        for (const [place, name] of arrow.names.entries()) {
          if (!bound.has(name)) {
            bound.set(name, { call, place });
          }
        }
      }
    }
    return bound;
  };
  const boundTo = (at: number) =>
    boundAt(at, tokens[at]?.within ?? -1).get(tokens[at]?.text ?? "");

  /** The data whose read ends at `at`, whole: not part of a longer read, nor of a callback's own. */
  const readAt = (at: number): Chain | undefined => {
    const before = text.slice(0, tokens[at]?.end);
    for (const { expression, also, kind, type, maybe } of data) {
      for (const read of [expression, ...also].map(whole)) {
        const from = before.endsWith(read)
          ? tokens.findIndex(
              ({ start }) => start === before.length - read.length
            )
          : -1;
        if (from !== -1 && !isLink(from - 1) && boundTo(from) === undefined) {
          const known = kind === undefined ? type : { ...type, kind };
          return { from, shape: { type: known, maybe } };
        }
      }
    }
    return undefined;
  };

  /** What the words from `from` to `to` come to, where they are one chain. */
  const only = (from: number, to: number): Shape => {
    // oxlint-disable-next-line no-use-before-define -- a chain holds others in its brackets
    const chain = chainAt(to);
    if (chain?.from !== from) {
      return unknown;
    }
    // Past its parentheses, a `?.` in it no longer guards what follows.
    const skips = tokens
      .slice(from, to)
      .some((each) => each.text === "?." && each.within === tokens[to]?.within);
    return { ...chain.shape, maybe: chain.shape.maybe || skips };
  };

  /** What the parentheses from `from` to `to` come to: `(args.week ?? "")` is text that is always there. */
  const groupIn = (from: number, to: number): Shape => {
    const parts: Shape[] = [];
    let start = from + 1;
    for (let at = start; at <= to; at += 1) {
      const token = tokens[at];
      if (
        at === to ||
        (token?.within === from && ["??", "||"].includes(token.text))
      ) {
        parts.push(only(start, at - 1));
        start = at + 1;
      }
    }
    const last = parts.at(-1) ?? unknown;
    const holder = holderOf(last);
    return parts.length === 1 ||
      (holder !== undefined && parts.every((each) => holderOf(each) === holder))
      ? last
      : unknown;
  };

  const initialOf = (call: number): Shape => {
    const separator = tokens[call]?.separator;
    const end = tokens[call]?.pair;
    if (end === undefined) {
      return initialAfter?.(call) ?? unknown;
    }
    return separator === undefined ? unknown : only(separator + 1, end - 1);
  };

  /** What the call whose bracket opens at `from` gives. */
  const callIn = (from: number): Chain | undefined => {
    const name = tokens[from - 1]?.text ?? "";
    const member = isLink(from - 2);
    const start = member ? from - 3 : from - 1;
    const fullName = member ? `${tokens[start]?.text}.${name}` : name;
    const builtin = builtinOf(fullName);
    if (
      builtin !== undefined &&
      (!member || tokens[from - 2]?.text === ".") &&
      !isLink(start - 1) &&
      boundTo(start) === undefined
    ) {
      const { gives } = builtin;
      if (gives === "unknown") {
        return { from: start, shape: unknown };
      }
      const type =
        gives === "texts"
          ? { kind: "array", item: { kind: "string" } }
          : { kind: gives === "optionalText" ? "string" : gives };
      return { from: start, shape: { type, maybe: gives === "optionalText" } };
    }
    if (!member || (name === "flat" && tokens[from]?.pair !== from + 1)) {
      return undefined;
    }
    // oxlint-disable-next-line no-use-before-define -- as above
    const owner = chainAt(from - 3);
    return owner === undefined
      ? undefined
      : {
          from: owner.from,
          shape: givenBy(owner.shape, name, () => {
            if (name === "reduce") {
              return initialOf(from);
            }
            const arrow = arrowIn(tokens, from);
            const end = arrow && tokens[arrow.inside]?.pair;
            return arrow === undefined || end === undefined
              ? unknown
              : only(arrow.body, end - 1);
          }),
        };
  };

  /** What the brackets `[…]` from `from` to `to` give: a part of what is before them, else a list. */
  const bracketIn = (from: number, to: number): Chain | undefined => {
    if (!isKey(from)) {
      return { from, shape: { type: { kind: "array" }, maybe: false } };
    }
    // oxlint-disable-next-line no-use-before-define -- as above
    const owner = chainAt(isLink(from - 1) ? from - 2 : from - 1);
    const key = to === from + 2 ? tokens[from + 1] : undefined;
    if (owner === undefined || key === undefined) {
      return undefined;
    }
    return partOf(
      owner,
      key.kind === "number" ? Number(key.text) : key.text.slice(1, -1)
    );
  };

  /** The chain that ends at `at`, read anew. */
  const chainTo = (at: number): Chain | undefined => {
    const token = tokens[at];
    if (token === undefined) {
      return undefined;
    }
    const read = readAt(at);
    if (read !== undefined) {
      return read;
    }
    const { kind, pair } = token;
    if (kind === "text" || kind === "number") {
      const type = { kind: kind === "text" ? "string" : "number" };
      return { from: at, shape: { type, maybe: false } };
    }
    if (kind === "name") {
      if (isLink(at - 1)) {
        // oxlint-disable-next-line no-use-before-define -- as above
        const owner = chainAt(at - 2);
        return owner === undefined ? undefined : partOf(owner, token.text);
      }
      const bound = boundTo(at);
      return {
        from: at,
        // oxlint-disable-next-line no-use-before-define -- as above
        shape: bound === undefined ? unknown : paramShape(bound),
      };
    }
    if (pair === undefined || pair > at) {
      return undefined;
    }
    if (token.text === "]") {
      return bracketIn(pair, at);
    }
    if (token.text !== ")") {
      return undefined;
    }
    return ends(pair - 1)
      ? callIn(pair)
      : { from: pair, shape: groupIn(pair, at) };
  };

  // What each chain came to, by where it ends: a list's is asked for by the
  // call on it and by its callback's parameters, wherever they are read.
  const chains = new Map<number, Chain | undefined>();
  let depth = 0;
  /** The chain of reads and calls that ends at `at`; none where nothing does, or it goes too deep. */
  const chainAt = (at: number): Chain | undefined => {
    if (chains.has(at) || depth === deepest) {
      return chains.get(at);
    }
    // Asked for again before it is known, it is none.
    chains.set(at, undefined);
    depth += 1;
    const chain = chainTo(at);
    depth -= 1;
    chains.set(at, chain);
    return chain;
  };

  const parameterRole = ({ call, place }: { call: number; place: number }) =>
    callbackMethods.get(tokens[call - 1]?.text ?? "")?.parameters[place];

  const paramShape = (bound: { call: number; place: number }): Shape => {
    const role = parameterRole(bound);
    if (role === "accumulator") {
      return initialOf(bound.call);
    }
    if (role === "item" || role === "list") {
      const list = chainAt(bound.call - 3)?.shape ?? unknown;
      if (role === "list") {
        return { ...list, maybe: false };
      }
      const { type } = holderOf(list) === "list" ? itemOf(list) : unknown;
      return { type, maybe: mayMiss(type) };
    }
    return role === "index"
      ? { type: { kind: "number" }, maybe: false }
      : unknown;
  };

  return {
    boundAt,
    chainAt,
    initialOf,
    isCallback,
    isKey,
    isLink,
    parameterRole,
    paramShape,
  };
};

/** Read up to the caret, leaving quoted text and comments alone. */
export const readFormula = (
  text: string,
  caret: number,
  data: readonly StepData[]
): Reading | undefined => {
  const { tokens, within } = tokensOf(text.slice(0, caret));
  if (within === undefined) {
    return undefined;
  }
  // Only a reduction still open at the caret needs the rest of the formula.
  // Completing a template may collapse its tokens, so match the same opener.
  let full: { tokens: Token[]; initialOf: (call: number) => Shape } | undefined;
  const initialAfter = (call: number): Shape => {
    if (caret === text.length) {
      return unknown;
    }
    if (full === undefined) {
      const all = tokensOf(text).tokens;
      full = { tokens: all, initialOf: chainsIn(text, all, data).initialOf };
    }
    return full.tokens[call]?.start === tokens[call]?.start
      ? full.initialOf(call)
      : unknown;
  };
  const {
    boundAt,
    chainAt,
    isCallback,
    isKey,
    isLink,
    parameterRole,
    paramShape,
  } = chainsIn(text, tokens, data, initialAfter);
  const last = tokens.at(-1);
  const typed = last?.kind === "name" && last.end === caret ? last.text : "";
  // The name being typed, if one is, stands after its link.
  const at = typed === "" ? 1 : 2;
  const link = isLink(tokens.length - at) ? tokens.at(-at) : undefined;
  const before = tokens.length - at - 1;
  // The call round the caret, past the parentheses its callback may stand in.
  let call = within;
  while (
    tokens[call]?.text === "(" &&
    !isCallback(call) &&
    tokens[call]?.within === call - 1
  ) {
    call -= 1;
  }
  return {
    params: new Map(
      [...boundAt(tokens.length, within)].map(([name, bound]) => [
        name,
        { ...paramShape(bound), each: parameterRole(bound) === "item" },
      ])
    ),
    names:
      isKey(within) ||
      (isCallback(call) && arrowIn(tokens, call) === undefined),
    typed,
    ...(link === undefined
      ? {}
      : {
          member: {
            start: link.start,
            link: link.text,
            // `5.` is a number half typed: no method is called on it so.
            owner:
              tokens[before]?.kind === "number"
                ? undefined
                : chainAt(before)?.shape,
          },
        }),
  };
};
