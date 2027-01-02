import type { parseExpression } from "@grasp-os/runtime/check";
import { isRecord } from "@grasp-os/shared/json";

import { own } from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";

// What the expressions of a draft read, by the format's own parser, loaded
// once a builder needs it.

/**
 * A name an expression reads at its root: where it stands, whether it is
 * an object's shorthand key too (`{ ask }`), and the member it is read by
 * right after, if one (`brief` of `ask.brief` or `ask["brief"]`).
 */
export interface RootRead {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly shorthand: boolean;
  readonly member: string | undefined;
}

/** The name a member read reads (`.brief`, `["brief"]`), if a name. */
export const memberNameOf = (node: JsonRecord): string | undefined => {
  const { property } = node;
  if (!isRecord(property)) {
    return undefined;
  }
  if (node.computed === true) {
    return property.type === "Literal" && typeof property.value === "string"
      ? property.value
      : undefined;
  }
  return typeof property.name === "string" ? property.name : undefined;
};

/** The names a callback's parameter binds: its identifiers, through any pattern. */
const boundNames = (pattern: unknown): string[] => {
  if (Array.isArray(pattern)) {
    return pattern.flatMap(boundNames);
  }
  if (!isRecord(pattern)) {
    return [];
  }
  switch (pattern.type) {
    case "Identifier": {
      return typeof pattern.name === "string" ? [pattern.name] : [];
    }
    case "ObjectPattern": {
      return boundNames(pattern.properties);
    }
    case "Property": {
      return boundNames(pattern.value);
    }
    case "ArrayPattern": {
      return boundNames(pattern.elements);
    }
    case "RestElement": {
      return boundNames(pattern.argument);
    }
    case "AssignmentPattern": {
      return boundNames(pattern.left);
    }
    default: {
      return [];
    }
  }
};

// The format's expression parser: oxc's, compiled from about 730 KB of
// WebAssembly, so it loads only for changing a draft, never as a workflow
// page opens (`loadExpressionParser`).
let parse: typeof parseExpression | undefined;

/** Loads the format's expression parser, once. */
export const loadExpressionParser = async (): Promise<void> => {
  if (parse === undefined) {
    ({ parseExpression: parse } = await import("@grasp-os/runtime/check"));
  }
};

/** Whether the expression parser has loaded (`loadExpressionParser`). */
export const expressionParserLoaded = (): boolean => parse !== undefined;

/**
 * The names `expression` reads at its root, each where it stands, as the
 * format's check reads it: parsed by the same parser (oxc's, through
 * `@grasp-os/runtime/check`), so a word in a string, a comment or a
 * regular expression, a property after `.`, an object literal's key and a
 * callback's own parameter are never one, and a spread's operand is. An
 * expression that doesn't parse reads nothing: the check refuses it.
 */
export const rootReads = (expression: string): RootRead[] => {
  if (parse === undefined) {
    // Read nothing would call a step unread: refuse instead.
    throw new Error(
      "The expression parser isn't loaded: await loadExpressionParser first."
    );
  }
  const parsed = parse(expression, "js");
  if (!parsed.ok) {
    return [];
  }
  const reads: RootRead[] = [];
  const read = (
    node: JsonRecord,
    bound: ReadonlySet<string>,
    shorthand: boolean,
    member?: string
  ): void => {
    const { name, start, end } = node;
    if (
      typeof name === "string" &&
      typeof start === "number" &&
      typeof end === "number" &&
      !bound.has(name)
    ) {
      reads.push({ name, start, end, shorthand, member });
    }
  };
  const visit = (node: unknown, bound: ReadonlySet<string>): void => {
    if (Array.isArray(node)) {
      for (const each of node) {
        visit(each, bound);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    switch (node.type) {
      case "Identifier": {
        read(node, bound, false);
        return;
      }
      case "MemberExpression": {
        if (isRecord(node.object) && node.object.type === "Identifier") {
          read(node.object, bound, false, memberNameOf(node));
        } else {
          visit(node.object, bound);
        }
        if (node.computed === true) {
          visit(node.property, bound);
        }
        return;
      }
      case "Property": {
        if (node.computed === true) {
          visit(node.key, bound);
        }
        if (
          node.shorthand === true &&
          isRecord(node.value) &&
          node.value.type === "Identifier"
        ) {
          read(node.value, bound, true);
        } else {
          visit(node.value, bound);
        }
        return;
      }
      case "ArrowFunctionExpression":
      case "FunctionExpression": {
        visit(node.body, new Set([...bound, ...boundNames(node.params)]));
        return;
      }
      default: {
        for (const value of Object.values(node)) {
          visit(value, bound);
        }
      }
    }
  };
  visit(parsed.node, new Set());
  return reads.toSorted((one, other) => one.start - other.start);
};

/** A parsed expression's node: its type, where it stands, and its parts. */
export type ExpressionNode = JsonRecord & {
  readonly type: string;
  readonly start: number;
  readonly end: number;
};

export const isExpressionNode = (value: unknown): value is ExpressionNode =>
  isRecord(value) &&
  typeof value.type === "string" &&
  typeof value.start === "number" &&
  typeof value.end === "number";

interface Parsed {
  node: ExpressionNode;
  parenthesized: ReadonlySet<object>;
}

// As `shapes` below: by its text alone, which says all of it, and emptied
// when full. By characters too, as each letter typed in a long formula keeps
// one more, its nodes some forty times the size of its text.
const parsedBefore = new Map<string, Parsed | undefined>();
let charactersParsed = 0;

/**
 * `expression` as the format's parser reads it, with the nodes that stood
 * in parentheses; none where it doesn't parse, or before the parser loaded.
 * The same nodes each time, not to be changed: the canvas reads what every
 * step prepares again for each step after it.
 */
export const parsedExpression = (expression: string): Parsed | undefined => {
  if (parse === undefined) {
    return undefined;
  }
  if (!parsedBefore.has(expression)) {
    if (parsedBefore.size > 2000 || charactersParsed > 500_000) {
      parsedBefore.clear();
      charactersParsed = 0;
    }
    charactersParsed += expression.length;
    const parsed = parse(expression, "js");
    parsedBefore.set(
      expression,
      parsed.ok && isExpressionNode(parsed.node)
        ? { node: parsed.node, parenthesized: parsed.parenthesized }
        : undefined
    );
  }
  return parsedBefore.get(expression);
};

/** What a template (`` `${a} of ${b}` ``) puts among its words, each as it is written; none where `expression` isn't one. */
export const templateReads = (expression: string): string[] | undefined => {
  const node = parsedExpression(expression)?.node;
  return node?.type === "TemplateLiteral" && Array.isArray(node.expressions)
    ? node.expressions
        .filter((each) => isExpressionNode(each))
        .map(({ start, end }) => expression.slice(start, end))
    : undefined;
};

const loosened: Readonly<Record<string, string>> = { "===": "==", "!==": "!=" };

/** Whether `node` is `null` or `undefined`, which only `==` takes for one another. */
const isNone = (node: unknown): boolean =>
  isExpressionNode(node) &&
  ((node.type === "Literal" && node.value === null) ||
    (node.type === "Identifier" && node.name === "undefined"));

/** What a read or a call goes on from: `a` of `a.b`, `a.b` of `a.b()`. */
const chainedOn = ({ type, object, callee }: ExpressionNode): unknown => {
  if (type === "MemberExpression") {
    return object;
  }
  return type === "CallExpression" ? callee : undefined;
};

/**
 * Whether `node` goes on, without a `?.` of its own, from a chain with a
 * `?.` that ends in parentheses: `(a?.b).c` fails where `a` is missing,
 * which `a?.b.c` passes over.
 */
const isPastChain = (
  node: ExpressionNode,
  parenthesized: ReadonlySet<object>
): boolean => {
  let link = chainedOn(node);
  if (
    node.optional === true ||
    !isExpressionNode(link) ||
    !parenthesized.has(link)
  ) {
    return false;
  }
  while (isExpressionNode(link)) {
    if (link.optional === true) {
      return true;
    }
    link = chainedOn(link);
    // A chain that ended further in already fails there.
    if (isExpressionNode(link) && parenthesized.has(link)) {
      return false;
    }
  }
  return false;
};

/** What a parsed expression says apart from where it stands and how it is written. */
const shapeOfNode = ({
  node,
  parenthesized,
}: {
  readonly node: ExpressionNode;
  readonly parenthesized: ReadonlySet<object>;
}): string =>
  JSON.stringify(node, (key, value: unknown): unknown => {
    // Where it stands and how it is written: left out.
    if (["start", "end", "raw", "range"].includes(key)) {
      return undefined;
    }
    if (!isExpressionNode(value)) {
      return value;
    }
    if (isPastChain(value, parenthesized)) {
      return { ...value, pastChain: true };
    }
    return isNone(value.left) || isNone(value.right)
      ? value
      : {
          ...value,
          operator: loosened[String(value.operator)] ?? value.operator,
        };
  });

const shapes = new Map<string, string | undefined>();

/**
 * What tells whether two expressions say the same: alike however they are
 * spaced, quoted or put in parentheses that change nothing (`isPastChain`),
 * `===` read as `==` but where it asks for `null` or `undefined` alone. None
 * where it doesn't parse, or before the parser loaded.
 */
export const expressionShape = (expression: string): string | undefined => {
  if (parse === undefined) {
    return undefined;
  }
  if (!shapes.has(expression)) {
    if (shapes.size > 2000) {
      shapes.clear();
    }
    const parsed = parsedExpression(expression);
    shapes.set(
      expression,
      parsed === undefined ? undefined : shapeOfNode(parsed)
    );
  }
  return shapes.get(expression);
};

/** `expression` with its root reads of each key of `renamed` renamed. */
export const renamedIn = (
  expression: string,
  renamed: ReadonlyMap<string, string>
): string => {
  let next = "";
  let from = 0;
  for (const read of rootReads(expression)) {
    const to = renamed.get(read.name);
    if (to === undefined) {
      continue;
    }
    next += expression.slice(from, read.start);
    next += read.shorthand ? `${read.name}: ${to}` : to;
    from = read.end;
  }
  return next + expression.slice(from);
};

/** Whether `value` holds an expression (`{ "$expr": … }`) with a root read `reads` takes. */
export const mentions = (
  value: unknown,
  reads: (read: RootRead) => boolean
): boolean => {
  if (Array.isArray(value)) {
    return value.some((each) => mentions(each, reads));
  }
  if (!isRecord(value)) {
    return false;
  }
  const expression = own(value, "$expr");
  if (typeof expression === "string") {
    return rootReads(expression).some(reads);
  }
  return Object.values(value).some((each) => mentions(each, reads));
};
