import { isRecord } from "@grasp-os/shared/json";
import { sampleRunFileId } from "@grasp-os/shared/run-files";

import { documentOf } from "./draft-document.ts";
import { isExpressionNode, parsedExpression } from "./expression-reads.ts";
import { sampleFile } from "./test-samples.ts";
import type { TestInput, TestPart } from "./test-samples.ts";

// What a simulated call would have been given, for whoever tests a draft to
// read: its arguments with each value that comes from the input or a sample
// filled in. A test's trace never holds a value, so this reads the draft's
// own expressions, as far as they only pass values on or put them in words;
// anything else is said to be worked out in the run, never guessed. Pure.

/** What a draft's expressions may read, by its name: the input, the settings and each step's sample answer. */
export type Scope = Readonly<Record<string, unknown>>;

/** What steps of `parts` give back in a test on `input`: only those whose sample is their result as it stands. */
const resultsIn = (
  parts: readonly TestPart[],
  { fixtures }: TestInput
): [string, unknown][] =>
  parts.flatMap(({ key, kind, step, kept }): [string, unknown][] => {
    const given = fixtures[key];
    if (step === undefined || given === undefined) {
      return [];
    }
    const { result } = given;
    if (kind === "file") {
      return isRecord(result) && result.read !== undefined
        ? [[step.id, result.read]]
        : [];
    }
    // A decision's sample is its answer, not the step's result, and a file
    // a read kept is core's to make.
    return kind === "approval" || kept === true ? [] : [[step.id, result]];
  });

/** What the expressions of `source` read in a test on `input`; `args` where what it started with is known here. */
export const scopeOf = (
  source: string,
  parts: readonly TestPart[],
  input: TestInput,
  args: boolean
): Scope => {
  const { params } = documentOf(source);
  const defaults = Object.entries(isRecord(params) ? params : {}).flatMap(
    ([name, param]) =>
      isRecord(param) &&
      isRecord(param.type) &&
      Object.hasOwn(param.type, "default")
        ? [[name, param.type.default] as const]
        : []
  );
  return {
    ...Object.fromEntries(resultsIn(parts, input)),
    params: { ...Object.fromEntries(defaults), ...input.params },
    ...(args ? { args: input.args } : {}),
  };
};

interface Known {
  value: unknown;
}

const isWordy = (value: unknown): value is string | number | boolean =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean";

/** The value of field `name` of what `held` is. */
const memberOf = (
  held: Known | undefined,
  name: unknown
): Known | undefined => {
  const from: unknown = held?.value;
  if (Array.isArray(from)) {
    const items: readonly unknown[] = from;
    return typeof name === "number" && name in items
      ? { value: items[name] }
      : undefined;
  }
  return isRecord(from) && typeof name === "string" && Object.hasOwn(from, name)
    ? { value: from[name] }
    : undefined;
};

/** The words a template makes of its parts. */
const templateOf = (
  quasis: readonly unknown[],
  values: readonly (Known | undefined)[]
): Known | undefined => {
  let words = "";
  for (const [index, quasi] of quasis.entries()) {
    const text = isRecord(quasi) && isRecord(quasi.value) ? quasi.value : {};
    if (typeof text.cooked !== "string") {
      return undefined;
    }
    words += text.cooked;
    if (index < values.length) {
      const value = values[index]?.value;
      if (!isWordy(value)) {
        return undefined;
      }
      words += String(value);
    }
  }
  return { value: words };
};

/** What two sides of a `+` or a `??` make, where that joins words or takes the other for a missing one. */
const joined = (
  operator: unknown,
  left: Known | undefined,
  right: Known | undefined
): Known | undefined => {
  if (operator === "??") {
    return left !== undefined && (left.value ?? null) === null ? right : left;
  }
  return operator === "+" &&
    isWordy(left?.value) &&
    isWordy(right?.value) &&
    (typeof left.value === "string" || typeof right.value === "string")
    ? { value: `${String(left.value)}${String(right.value)}` }
    : undefined;
};

/** What expression `node` makes in `scope`; none where it does more than pass values on or join them. */
const valueOf = (node: unknown, scope: Scope): Known | undefined => {
  if (!isExpressionNode(node)) {
    return undefined;
  }
  const { property, quasis, expressions } = node;
  switch (node.type) {
    case "Literal": {
      return { value: node.value };
    }
    case "Identifier": {
      return memberOf({ value: scope }, node.name);
    }
    case "ChainExpression":
    case "ParenthesizedExpression": {
      return valueOf(node.expression, scope);
    }
    case "MemberExpression": {
      const name = isRecord(property) ? property.name : undefined;
      return memberOf(
        valueOf(node.object, scope),
        node.computed === true ? valueOf(property, scope)?.value : name
      );
    }
    case "TemplateLiteral": {
      return Array.isArray(quasis) && Array.isArray(expressions)
        ? templateOf(
            quasis,
            expressions.map((each) => valueOf(each, scope))
          )
        : undefined;
    }
    case "BinaryExpression":
    case "LogicalExpression": {
      return joined(
        node.operator,
        valueOf(node.left, scope),
        valueOf(node.right, scope)
      );
    }
    default: {
      return undefined;
    }
  }
};

/**
 * `value`, what a step is given as the draft writes it, with what `scope`
 * holds filled in, the sample file by its name, and `unknown` for what
 * only a run works out.
 */
export const filledIn = (
  value: unknown,
  scope: Scope,
  unknown: string
): unknown => {
  if (value === sampleRunFileId) {
    return sampleFile;
  }
  if (Array.isArray(value)) {
    return value.map((each) => filledIn(each, scope, unknown));
  }
  if (!isRecord(value)) {
    return value;
  }
  if (typeof value.$expr === "string") {
    const known = valueOf(parsedExpression(value.$expr)?.node, scope);
    return known === undefined ? unknown : filledIn(known.value, {}, unknown);
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, each]) => [
      name,
      filledIn(each, scope, unknown),
    ])
  );
};
