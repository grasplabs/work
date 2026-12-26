import {
  isExpressionNode,
  memberNameOf,
  parsedExpression,
} from "./expression-reads.ts";
import type { ExpressionNode } from "./expression-reads.ts";
import { unfinishedIn } from "./typed-number.ts";

// A calculation as people do one: an amount, then what is done to it, one
// after another ("Amount, plus Shipping, times 1.21"), and how it is rounded.
// Written as the expression a run evaluates, in parentheses wherever its
// order asks for them, and read back only where the expression does exactly
// this: `a + b * c` multiplies first, which no such list says, so it stays
// the formula it is. An amount that may be missing counts as 0. Pure.

/** What is done with an amount to what came before it. */
export type Sum = "plus" | "minus" | "times" | "over";

const symbols: Record<Sum, string> = {
  plus: "+",
  minus: "-",
  times: "*",
  over: "/",
};

export const sums: readonly Sum[] = ["plus", "minus", "times", "over"];

/** Data an amount may be. */
interface Countable {
  readonly expression: string;
  readonly kind: string | undefined;
  readonly maybe: boolean;
}

/** An amount: data, or a number, as it is typed while it is none yet (`unfinishedNumber`). */
export type Amount<Item extends Countable = Countable> =
  | { readonly item: Item }
  | { readonly number: number | string };

/** To how many decimals a calculation is rounded; none for not at all. */
export type Digits = 0 | 2 | undefined;

export interface Calculation<Item extends Countable = Countable> {
  readonly first: Amount<Item>;
  readonly steps: readonly {
    readonly sum: Sum;
    readonly amount: Amount<Item>;
  }[];
  readonly digits: Digits;
}

/** A read of one name after another: what needs no parentheses beside an operator. */
export const plainRead = /^[\w$.?[\]"-]+$/u;

const amountText = (amount: Amount): string => {
  if ("number" in amount) {
    return JSON.stringify(amount.number);
  }
  const { expression, maybe } = amount.item;
  const read = plainRead.test(expression) ? expression : `(${expression})`;
  return maybe ? `(${read} ?? 0)` : read;
};

/** The expression `calculation` is. */
export const calculationText = ({
  first,
  steps,
  digits,
}: Calculation): string => {
  let text = amountText(first);
  let isAdded = false;
  for (const { sum, amount } of steps) {
    const isAdding = sum === "plus" || sum === "minus";
    const before = isAdded && !isAdding ? `(${text})` : text;
    text = `${before} ${symbols[sum]} ${amountText(amount)}`;
    isAdded = isAdding;
  }
  return digits === undefined ? text : `+(${text}).toFixed(${String(digits)})`;
};

/** The number `node` is, with its sign, or what stands in one's place. */
const numberOf = (node: ExpressionNode): number | string | undefined => {
  if (node.type === "Literal") {
    const { value } = node;
    return typeof value === "number" ||
      (typeof value === "string" && unfinishedIn(value) !== undefined)
      ? value
      : undefined;
  }
  if (
    node.type === "UnaryExpression" &&
    node.operator === "-" &&
    isExpressionNode(node.argument)
  ) {
    const value = numberOf(node.argument);
    return typeof value === "number" ? -value : undefined;
  }
  return undefined;
};

/** What `node` rounds and to how many decimals, or itself, not rounded. */
const roundedIn = (
  node: ExpressionNode
): { node: ExpressionNode; digits: Digits } => {
  const call =
    node.type === "UnaryExpression" && node.operator === "+"
      ? node.argument
      : undefined;
  if (
    isExpressionNode(call) &&
    call.type === "CallExpression" &&
    isExpressionNode(call.callee) &&
    call.callee.type === "MemberExpression" &&
    isExpressionNode(call.callee.object) &&
    memberNameOf(call.callee) === "toFixed" &&
    Array.isArray(call.arguments)
  ) {
    const places: unknown = call.arguments[0];
    const digits = isExpressionNode(places) ? places.value : undefined;
    if (digits === 0 || digits === 2) {
      return { node: call.callee.object, digits };
    }
  }
  return { node, digits: undefined };
};

/**
 * The calculation `source` does, `read` saying which data an expression
 * reads; none where it does anything else, or nothing to an amount.
 */
export const calculationIn = <Item extends Countable>(
  source: string,
  read: (expression: string) => Item | undefined
): Calculation<Item> | undefined => {
  const parsed = parsedExpression(source);
  if (parsed === undefined) {
    return undefined;
  }
  const amountOf = (node: ExpressionNode): Amount<Item> | undefined => {
    const number = numberOf(node);
    if (number !== undefined) {
      return { number };
    }
    const counted =
      node.type === "LogicalExpression" &&
      node.operator === "??" &&
      isExpressionNode(node.left) &&
      isExpressionNode(node.right) &&
      numberOf(node.right) === 0
        ? node.left
        : node;
    const item = read(source.slice(counted.start, counted.end));
    return item?.kind === "number" ? { item } : undefined;
  };
  const { node, digits } = roundedIn(parsed.node);
  const steps: { sum: Sum; amount: Amount<Item> }[] = [];
  let left = node;
  while (left.type === "BinaryExpression") {
    const { operator } = left;
    const sum = sums.find((each) => symbols[each] === operator);
    const amount = isExpressionNode(left.right)
      ? amountOf(left.right)
      : undefined;
    if (
      sum === undefined ||
      amount === undefined ||
      !isExpressionNode(left.left)
    ) {
      return undefined;
    }
    steps.unshift({ sum, amount });
    ({ left } = left);
  }
  const first = amountOf(left);
  return first === undefined || steps.length === 0
    ? undefined
    : { first, steps, digits };
};

/** What a calculation starts as: something of the first number there is, to change. */
export const newCalculation = <Item extends Countable>(
  data: readonly Item[]
): Calculation<Item> => {
  const item = data.find(({ kind }) => kind === "number");
  return {
    first: item === undefined ? { number: 0 } : { item },
    steps: [{ sum: "plus", amount: { number: 0 } }],
    digits: undefined,
  };
};
