import { answerWays } from "./after-approval.ts";
import type { Answer } from "./after-approval.ts";
import { plainRead } from "./calculations.ts";
import {
  expressionShape,
  isExpressionNode,
  parsedExpression,
} from "./expression-reads.ts";
import type { ExpressionNode } from "./expression-reads.ts";
import { dataOf } from "./step-data.ts";
import type { StepData } from "./step-data.ts";
import { unfinishedIn } from "./typed-number.ts";

// A step's condition as rules a person reads ("Total is more than 500",
// "Ask Sanne was approved"), and back as the expression a run evaluates.
// A rule is read by writing: a part of the condition is the rule whose own
// expression says the same (`expressionShape`), so what the rules show is
// exactly what runs, however Grasp or a person wrote it. A part no rule
// says is kept to the letter beside the ones that read (whole, where none
// does), and a rule nobody changed is written back as it was. What a rule
// compares with is a value, or other data the same step may read ("Total is
// more than My limit"). Pure.

/** What a rule asks of its data. */
export type RuleOp =
  | "yes"
  | "no"
  | "is"
  | "isNot"
  | "contains"
  | "notContains"
  | "over"
  | "atLeast"
  | "under"
  | "atMost"
  | "filled"
  | "empty"
  | "approved"
  | "declined"
  | "unanswered"
  | "answered";

export type RuleValue = string | number;

/** One rule: its expression, and what it asks where a rule says that. */
export interface Rule<Item extends StepData = StepData> {
  readonly source: string;
  readonly read?: {
    readonly item: Item;
    readonly op: RuleOp;
    /** What it compares with; none for an op that takes nothing. */
    readonly value?: RuleValue;
  };
  /**
   * What it compares, where it compares data with other data: apart from
   * `read`, so what words only a value (a card) never words half a rule.
   */
  readonly pair?: {
    readonly item: Item;
    readonly op: RuleOp;
    readonly other: Item;
  };
}

/** Whether no sentence says `rule`: only its formula does. */
export const isCustom = ({ source, read, pair }: Rule): boolean =>
  read === undefined && pair === undefined && source !== "false";

/** A condition: every rule holds, or any one does. None: it always holds. */
export interface Condition<Item extends StepData = StepData> {
  readonly join: "all" | "any";
  readonly rules: readonly Rule<Item>[];
}

const comparisons: ReadonlySet<RuleOp> = new Set([
  "is",
  "isNot",
  "contains",
  "notContains",
  "over",
  "atLeast",
  "under",
  "atMost",
]);

/** Whether `op` compares with a value. */
export const takesValue = (op: RuleOp): boolean => comparisons.has(op);

/** What may be asked of `item`, the usual first. */
export const opsOf = (item: Pick<StepData, "kind">): readonly RuleOp[] => {
  switch (item.kind ?? "") {
    case "decision": {
      return ["approved", "declined", "unanswered"];
    }
    case "event": {
      return ["answered", "unanswered"];
    }
    case "boolean": {
      return ["yes", "no"];
    }
    case "number": {
      return ["over", "atLeast", "under", "atMost", "is", "isNot"];
    }
    case "string": {
      return ["is", "isNot", "contains", "notContains", "filled", "empty"];
    }
    case "enum": {
      return ["is", "isNot"];
    }
    default: {
      return ["filled", "empty"];
    }
  }
};

/** The choices of a one-of-a-set. */
export const choicesOf = (item: Pick<StepData, "type">): string[] => {
  const values: unknown = item.type?.values;
  return Array.isArray(values)
    ? values.filter((each): each is string => typeof each === "string")
    : [];
};

/** What a rule of `op` on `item` compares with at first. */
export const firstValue = (
  item: Pick<StepData, "kind" | "type">,
  op: RuleOp
): RuleValue | undefined => {
  if (!takesValue(op)) {
    return undefined;
  }
  return item.kind === "number" ? 0 : (choicesOf(item)[0] ?? "");
};

/** `read` beside an operator. */
const operand = (read: string): string =>
  plainRead.test(read) ? read : `(${read})`;

/** What a rule compares with, as its expression reads it. */
interface Against {
  readonly text: string;
  /** Data that may be missing; never a value. */
  readonly maybe: boolean;
  /** The value it is, where it is one. */
  readonly value?: RuleValue;
}

type Ways = (
  /** What reads the data, in parentheses where an operator needs it so. */
  one: string,
  item: Pick<StepData, "kind" | "maybe">,
  against: Against
) => string[];

const linkOf = ({ maybe }: Pick<StepData, "maybe">): string =>
  maybe ? "?." : ".";

/** Two that are both missing are not the same, though `==` alone says so. */
const same: Ways = (one, item, { text, maybe }) => {
  const is = `${one} == ${text}`;
  return [item.maybe && maybe ? `${one} != null && ${is}` : is];
};

const different: Ways = (one, item, { text, maybe }) => {
  const isNot = `${one} != ${text}`;
  return [item.maybe && maybe ? `${one} == null || ${isNot}` : isNot];
};

/** The comparisons of a number that leave a range or one value of it. */
const measures = {
  is: (held, value) => held === value,
  over: (held, value) => held > value,
  atLeast: (held, value) => held >= value,
  under: (held, value) => held < value,
  atMost: (held, value) => held <= value,
} as const satisfies Partial<
  Record<RuleOp, (held: number, value: number) => boolean>
>;

const isMeasure = (op: RuleOp): op is keyof typeof measures =>
  Object.hasOwn(measures, op);

/** Whether `held` passes a comparison of numbers. */
const passes = (held: number, op: RuleOp, value: number): boolean =>
  isMeasure(op) && measures[op](held, value);

/**
 * A missing number is neither more nor less than another. `undefined` never
 * is, so to rule out only `null` (`!==`) says the same. JavaScript compares
 * `null` as 0: without a guard it says the same only of a fixed value that 0
 * doesn't pass (`> 500`, never `<= 5`).
 */
const measured =
  (op: RuleOp, symbol: string): Ways =>
  (one, item, { text, maybe, value }) => {
    const than = `${one} ${symbol} ${text}`;
    const read = [...(item.maybe ? [one] : []), ...(maybe ? [text] : [])];
    if (read.length === 0) {
      return [than];
    }
    const guarded = ["!=", "!=="].map((not) =>
      [...read.map((each) => `${each} ${not} null`), than].join(" && ")
    );
    return value === undefined || passes(0, op, Number(value))
      ? guarded
      : [...guarded, than];
  };

/** Nothing contains what is missing, and only `?.` asks that of it without failing. */
const including =
  (not: string): Ways =>
  (one, item, { text, maybe }) => {
    const first = not === "" ? `${text} != null && ` : `${text} == null || `;
    return [
      `${maybe ? first : ""}${not}${one}${linkOf(item)}includes(${text})`,
    ];
  };

/**
 * Whether text holds anything but spaces: each way it is asked that says the
 * same of all it may hold, the one this page writes first. Missing text is
 * empty, so of text that may be missing only a way that says so of both
 * `null` and `undefined` is one, never one that reads it outright.
 */
const holdingText = (one: string, maybe: boolean, filled: boolean) => {
  const equal = filled ? "!=" : "==";
  const sized = filled ? "> 0" : "== 0";
  const asked = (text: string) => (filled ? `Boolean(${text})` : `!${text}`);
  const texts = (text: string) => [
    `${text} ${equal} ""`,
    `${text}.length ${sized}`,
    asked(text),
  ];
  const guards = ["null", "undefined"].map((none) =>
    filled ? `${one} != ${none} && ` : `${one} == ${none} || `
  );
  const always = [
    ...texts(`(${one} ?? "").trim()`),
    ...guards.flatMap((guard) =>
      texts(`${one}.trim()`).map((text) => guard + text)
    ),
    asked(`${one}?.trim()`),
    // Nothing is no more than 0.
    ...(filled ? [`${one}?.trim().length ${sized}`] : []),
  ];
  return maybe
    ? always
    : [...always, ...texts(`${one}.trim()`), ...texts(`${one}?.trim()`)];
};

/** Whether it holds anything: a list any item, text any but spaces, else a value. */
const holding =
  (filled: boolean): Ways =>
  (one, { kind, maybe }) => {
    if (kind === "string") {
      return holdingText(one, maybe, filled);
    }
    if (kind === "array") {
      const any = filled ? ">" : "==";
      return [
        maybe ? `(${one}?.length ?? 0) ${any} 0` : `${one}.length ${any} 0`,
      ];
    }
    const equal = filled ? "!=" : "==";
    return [`${one} ${equal} null`, `${one} ${equal} undefined`];
  };

/** What came of asking someone, as the format's own edits read it too. */
const answered =
  (answer: Answer): Ways =>
  (id, item) =>
    answerWays[answer](id, linkOf(item));

/** Each way each op is written, the one this page writes first. */
const ways: Record<RuleOp, Ways> = {
  yes: (one) => [one, `${one} == true`],
  // One that is missing is no "no": only said outright, never as `!`.
  no: (one, { maybe }) =>
    maybe
      ? [`${one} === false`]
      : [`!${one}`, `${one} == false`, `${one} != true`],
  is: same,
  isNot: different,
  contains: including(""),
  notContains: including("!"),
  over: measured("over", ">"),
  atLeast: measured("atLeast", ">="),
  under: measured("under", "<"),
  atMost: measured("atMost", "<="),
  filled: holding(true),
  empty: holding(false),
  approved: answered("approved"),
  declined: answered("declined"),
  unanswered: answered("unanswered"),
  answered: answered("answered"),
};

/** A value as its rule is written; nothing for an op that takes none. */
const fixed = (value: RuleValue = ""): Against => ({
  text: JSON.stringify(value),
  maybe: false,
  value,
});

const waysOf = (
  read: string,
  item: Pick<StepData, "kind" | "maybe">,
  op: RuleOp,
  against: Against
): string[] => ways[op](operand(read), item, against);

/** The rule of `op` on `item` with `value`, as this page writes it. */
export const ruleOf = <Item extends StepData>(
  item: Item,
  op: RuleOp,
  value: RuleValue | undefined = firstValue(item, op)
): Rule<Item> => ({
  source: waysOf(item.expression, item, op, fixed(value))[0] ?? "",
  read: { item, op, ...(value === undefined ? {} : { value }) },
});

const texts: ReadonlySet<string | undefined> = new Set(["string", "enum"]);

/** Whether `op` may compare `item` with `other`: other data that can hold the same. */
export const comparable = (
  item: StepData,
  op: RuleOp,
  other: StepData
): boolean => {
  if (
    !takesValue(op) ||
    other.only !== undefined ||
    other.expression === item.expression
  ) {
    return false;
  }
  if (item.kind === "number") {
    return other.kind === "number";
  }
  if (!texts.has(item.kind) || !texts.has(other.kind)) {
    return false;
  }
  if (op === "contains" || op === "notContains") {
    // Core's typed check follows that it is there by a name, not a formula.
    return !other.maybe || plainRead.test(other.expression);
  }
  const choices = new Set(choicesOf(item));
  return (
    item.kind !== "enum" ||
    other.kind !== "enum" ||
    choicesOf(other).some((each) => choices.has(each))
  );
};

/** The rule of `op` on `item` with `other` data, as this page writes it. */
export const pairOf = <Item extends StepData>(
  item: Item,
  op: RuleOp,
  other: Item
): Rule<Item> => ({
  source:
    waysOf(item.expression, item, op, {
      text: operand(other.expression),
      maybe: other.maybe,
    })[0] ?? "",
  pair: { item, op, other },
});

const upward: ReadonlySet<RuleOp> = new Set(["over", "atLeast"]);
const downward: ReadonlySet<RuleOp> = new Set(["under", "atMost"]);

/**
 * Whether `earlier` surely holds wherever `later` does, so a run that comes
 * to `later` only past `earlier` never passes it: known only of one number
 * compared with a fixed one in both ("at most 45" before "at most 30").
 */
export const covers = (earlier: Rule, later: Rule): boolean => {
  const [first, then] = [earlier.read, later.read];
  if (
    first === undefined ||
    then === undefined ||
    typeof first.value !== "number" ||
    typeof then.value !== "number" ||
    first.item.expression !== then.item.expression
  ) {
    return false;
  }
  if (then.op === "is") {
    return passes(then.value, first.op, first.value);
  }
  return (
    [upward, downward].some((way) => way.has(first.op) && way.has(then.op)) &&
    (passes(then.value, first.op, first.value) ||
      (first.op === then.op && first.value === then.value))
  );
};

/** Every text and number `node` holds, a number with its sign. */
const literalsIn = (node: unknown): RuleValue[] => {
  if (Array.isArray(node)) {
    return node.flatMap(literalsIn);
  }
  if (typeof node !== "object" || node === null) {
    return [];
  }
  if (isExpressionNode(node)) {
    if (node.type === "Literal") {
      const { value } = node;
      return typeof value === "string" || typeof value === "number"
        ? [value]
        : [];
    }
    if (node.type === "UnaryExpression" && node.operator === "-") {
      return literalsIn(node.argument).map((value) =>
        typeof value === "number" ? -value : value
      );
    }
  }
  return Object.values(node).flatMap(literalsIn);
};

/** The names `node` reads anywhere: what a rule's own names must be among. */
const namesIn = (shape: string): Set<string> =>
  new Set(
    [...shape.matchAll(/"name":"(?<name>[^"]+)"/gu)].flatMap(({ groups }) =>
      groups?.name === undefined ? [] : [groups.name]
    )
  );

/** The two sides of the comparison `node` comes down to, past what guards it. */
const sidesOf = (
  node: unknown
): readonly [ExpressionNode, ExpressionNode] | undefined => {
  if (!isExpressionNode(node)) {
    return undefined;
  }
  switch (node.type) {
    case "LogicalExpression": {
      return sidesOf(node.right);
    }
    case "UnaryExpression": {
      return sidesOf(node.argument);
    }
    case "ChainExpression": {
      return sidesOf(node.expression);
    }
    case "BinaryExpression": {
      return isExpressionNode(node.left) && isExpressionNode(node.right)
        ? [node.left, node.right]
        : undefined;
    }
    case "CallExpression": {
      const one = isExpressionNode(node.callee)
        ? node.callee.object
        : undefined;
      const other: unknown = Array.isArray(node.arguments)
        ? node.arguments[0]
        : undefined;
      return isExpressionNode(one) && isExpressionNode(other)
        ? [one, other]
        : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * The ways `item` is read that a rule says the same of whatever is missing:
 * one that reads on from a skipped step or an empty detail without `?.`
 * fails there, which no rule does.
 */
const readsOf = ({ expression, safe = [] }: StepData): readonly string[] => [
  expression,
  ...safe,
];

/** What of `data` the rule's side `read` reads, in one of those ways. */
const sideOf = <Item extends StepData>(
  data: readonly Item[],
  read: string
): Item | undefined => {
  const item = dataOf(data, read);
  const shape = expressionShape(read);
  return item !== undefined &&
    readsOf(item).some((each) => expressionShape(each) === shape)
    ? item
    : undefined;
};

/** The rule `source` says of two of `data`, where one does. */
const readPair = <Item extends StepData>(
  source: string,
  node: ExpressionNode,
  data: readonly Item[]
): Rule<Item> | undefined => {
  const sides = sidesOf(node)?.map(({ start, end }) =>
    source.slice(start, end)
  );
  const [one = "", text = ""] = sides ?? [];
  const item = one === "" ? undefined : sideOf(data, one);
  const other = item === undefined ? undefined : sideOf(data, text);
  if (item === undefined || other === undefined) {
    return undefined;
  }
  const shape = expressionShape(source);
  const against = { text: operand(text), maybe: other.maybe };
  const op = opsOf(item).find(
    (each) =>
      comparable(item, each, other) &&
      waysOf(one, item, each, against).some(
        (way) => expressionShape(way) === shape
      )
  );
  return op === undefined ? undefined : { source, pair: { item, op, other } };
};

/** The rule `source` says, where one does. */
const readRule = <Item extends StepData>(
  source: string,
  data: readonly Item[]
): Rule<Item> | undefined => {
  const shape = expressionShape(source);
  const parsed = parsedExpression(source);
  if (shape === undefined || parsed === undefined) {
    return undefined;
  }
  const names = namesIn(shape);
  const values = [...new Set(literalsIn(parsed.node))];
  for (const item of data) {
    if (item.only === "value") {
      continue;
    }
    for (const read of readsOf(item)) {
      // Most data isn't in this rule at all: only what it reads is tried.
      const [root = ""] = /[\w$]+/u.exec(read) ?? [];
      if (!names.has(root)) {
        continue;
      }
      for (const op of opsOf(item)) {
        for (const value of takesValue(op) ? values : [undefined]) {
          if (
            value !== undefined &&
            (typeof value === "number" || unfinishedIn(value) !== undefined) !==
              (item.kind === "number")
          ) {
            continue;
          }
          const says = waysOf(read, item, op, fixed(value)).some(
            (way) => expressionShape(way) === shape
          );
          if (says) {
            return {
              source,
              read: { item, op, ...(value === undefined ? {} : { value }) },
            };
          }
        }
      }
    }
  }
  return readPair(source, parsed.node, data);
};

/** The parts `operator` joins at the top of `node`, one in parentheses whole. */
const partsOf = (
  node: ExpressionNode,
  operator: unknown,
  parenthesized: ReadonlySet<object>
): ExpressionNode[] => {
  if (
    node.type !== "LogicalExpression" ||
    node.operator !== operator ||
    parenthesized.has(node) ||
    !isExpressionNode(node.left) ||
    !isExpressionNode(node.right)
  ) {
    return [node];
  }
  return [
    ...partsOf(node.left, operator, parenthesized),
    ...partsOf(node.right, operator, parenthesized),
  ];
};

/** Where each `mark` stands in `source` between two places, but in a comment. */
const marksIn = (
  source: string,
  from: number,
  to: number,
  mark: "(" | ")"
): number[] =>
  [...source.slice(from, to).matchAll(/\/\*[\s\S]*?\*\/|\/\/.*|[()]/gu)]
    .filter(([found]) => found === mark)
    .map(({ index }) => from + index);

/** Where part `index` of `parts` stands in `source` with the parentheses round it, which its node leaves out. */
const spanOf = (
  source: string,
  parts: readonly ExpressionNode[],
  index: number
): { start: number; end: number } | undefined => {
  const part = parts[index];
  if (part === undefined) {
    return undefined;
  }
  const { start, end } = part;
  const opened = marksIn(source, parts[index - 1]?.end ?? 0, start, "(");
  const next = parts[index + 1]?.start ?? source.length;
  const closed = marksIn(source, end, next, ")");
  // The first and last stand in those round the whole condition too.
  const own = Math.min(opened.length, closed.length);
  const last = closed[own - 1];
  return {
    start: opened[opened.length - own] ?? start,
    end: last === undefined ? end : last + 1,
  };
};

/**
 * What `source` says in `length` of `parts` from part `index`; none past the
 * last. More than one keep the parentheses round each, which one goes without.
 */
const textOf = (
  source: string,
  parts: readonly ExpressionNode[],
  index: number,
  length: number
): string | undefined => {
  const [first, last] =
    length === 1
      ? [parts[index], parts[index]]
      : [
          spanOf(source, parts, index),
          spanOf(source, parts, index + length - 1),
        ];
  return last && source.slice(first?.start, last.end);
};

/** Whether the condition `text` holds no rule, so it always holds. */
export const isWithoutRule = (text: string): boolean => {
  const source = text.trim();
  return source === "" || source === "true";
};

/**
 * The condition `text` says, of what `data` a rule may ask about; none
 * where it doesn't read as an expression, which only its text shows.
 */
export const conditionIn = <Item extends StepData>(
  text: string,
  data: readonly Item[]
): Condition<Item> | undefined => {
  const source = text.trim();
  if (isWithoutRule(source)) {
    return { join: "all", rules: [] };
  }
  const parsed = parsedExpression(source);
  if (parsed === undefined) {
    return undefined;
  }
  const whole = readRule(source, data);
  const { node, parenthesized } = parsed;
  if (
    whole !== undefined ||
    node.type !== "LogicalExpression" ||
    (node.operator !== "&&" && node.operator !== "||")
  ) {
    return { join: "all", rules: [whole ?? { source }] };
  }
  const parts = partsOf(
    { ...node },
    node.operator,
    new Set([...parenthesized].filter((each) => each !== node))
  );
  // One rule may be more parts: data read once it is known to be there.
  const lengths = node.operator === "&&" ? [3, 2, 1] : [2, 1];
  const rules: Rule<Item>[] = [];
  let index = 0;
  while (index < parts.length) {
    let taken = 1;
    let rule: Rule<Item> = { source: textOf(source, parts, index, 1) ?? "" };
    for (const length of lengths) {
      const said = textOf(source, parts, index, length);
      const read = said === undefined ? undefined : readRule(said, data);
      if (read !== undefined) {
        taken = length;
        rule = read;
        break;
      }
    }
    rules.push(rule);
    index += taken;
  }
  // Where no part reads as a rule, parting it would tell its reader nothing.
  if (rules.every(isCustom)) {
    return { join: "all", rules: [{ source }] };
  }
  return { join: node.operator === "&&" ? "all" : "any", rules };
};

/**
 * `source` beside others: in parentheses where an operator would take part of
 * it, or where it ends in a `//` comment, which would take what comes after it
 * on its line, so they close on the next.
 */
const beside = (source: string): string => {
  const type = parsedExpression(source)?.node.type;
  if (type === undefined) {
    return source;
  }
  const inside = `(${source})`;
  // What parses alone does so in parentheses, but where a comment takes the last.
  if (parsedExpression(inside) === undefined) {
    return `(${source}\n)`;
  }
  return type === "LogicalExpression" || type === "ConditionalExpression"
    ? inside
    : source;
};

/** The expression `condition` says; empty where it always holds. */
export const conditionText = ({ join, rules }: Condition): string => {
  const [first] = rules;
  return rules.length === 1 && first !== undefined
    ? first.source
    : rules
        .map(({ source }) => beside(source))
        .join(join === "all" ? " && " : " || ");
};
