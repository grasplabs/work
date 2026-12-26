import { isRecord } from "@grasp-os/shared/json";

import {
  allSteps,
  ownFields,
  stepsIn,
  withExpressions,
} from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";
import {
  isExpressionNode,
  memberNameOf,
  parsedExpression,
} from "./expression-reads.ts";

// The codes a draft's Stop steps end the run with: each new or copied one gets
// its own, and what reads it in a copy follows.

/** The error label a step that stops the run stops it with. */
export const raisedCode = (step: JsonRecord): string | undefined => {
  const error = step.type === "raise" ? step.error : undefined;
  return isRecord(error) && typeof error.code === "string"
    ? error.code
    : undefined;
};

/** Every error label `document` has: those its steps stop with, and those a catch waits for, which a new one must not land in. */
export const errorCodesOf = (document: JsonRecord): Set<string> =>
  new Set(
    allSteps(document).flatMap((step) => {
      const caught = isRecord(step.catch) ? step.catch.code : undefined;
      return [raisedCode(step), caught].filter(
        (code): code is string => typeof code === "string"
      );
    })
  );

/** An error label from `base` that is none of `taken`: `base`, else numbered, as the format has each step stop with its own. */
export const newErrorCode = (
  base: string,
  taken: ReadonlySet<string>
): string => {
  if (!taken.has(base)) {
    return base;
  }
  // Room for its number within the longest label.
  const stem = base.replace(/\d+$/u, "").slice(0, 90);
  let count = 2;
  while (taken.has(`${stem}${String(count)}`)) {
    count += 1;
  }
  return `${stem}${String(count)}`;
};

const isErrorCode = (node: unknown): boolean =>
  isRecord(node) &&
  node.type === "MemberExpression" &&
  isRecord(node.object) &&
  node.object.type === "Identifier" &&
  node.object.name === "error" &&
  memberNameOf(node) === "code";

/** `expression` with each label it compares `error.code` with as `codes` has it. */
const comparedCodes = (
  expression: string,
  codes: ReadonlyMap<string, string>
): string => {
  const found: { start: number; end: number; code: string }[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const each of node) {
        visit(each);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    if (node.type === "BinaryExpression") {
      const { left, right } = node;
      const compared = isErrorCode(left) ? right : left;
      const code =
        (isErrorCode(left) || isErrorCode(right)) &&
        isExpressionNode(compared) &&
        typeof compared.value === "string"
          ? codes.get(compared.value)
          : undefined;
      if (code !== undefined && isExpressionNode(compared)) {
        found.push({ start: compared.start, end: compared.end, code });
      }
    }
    for (const each of Object.values(node)) {
      visit(each);
    }
  };
  visit(parsedExpression(expression)?.node);
  let next = expression;
  for (const { start, end, code } of found.toSorted(
    (one, other) => other.start - one.start
  )) {
    next = `${next.slice(0, start)}${JSON.stringify(code)}${next.slice(end)}`;
  }
  return next;
};

/**
 * Gives each step of `copy` that stops the run a label of its own, none of
 * `taken`. Where a try of the copy caught its own copy's stop by that label,
 * it catches the new one, so the copy handles its failures as the step it
 * was made from does; nothing outside the copy changes.
 */
export const freshCodes = (copy: JsonRecord, taken: Set<string>): void => {
  const steps = stepsIn([copy]);
  const fresh = new Map<JsonRecord, string>();
  const was = new Map<JsonRecord, string>();
  for (const step of steps) {
    const code = raisedCode(step);
    if (code !== undefined) {
      const next = newErrorCode(code, taken);
      taken.add(next);
      was.set(step, code);
      fresh.set(step, next);
    }
  }
  for (const step of steps) {
    if (!Array.isArray(step.try) || !isRecord(step.catch)) {
      continue;
    }
    const codes = new Map(
      stepsIn(step.try).flatMap((each): [string, string][] => {
        const code = was.get(each);
        const next = fresh.get(each);
        return code === undefined || next === undefined ? [] : [[code, next]];
      })
    );
    const { do: fallback, code, ...rules } = step.catch;
    Object.assign(
      step.catch,
      withExpressions(rules, (each) => comparedCodes(each, codes))
    );
    if (typeof code === "string") {
      step.catch.code = codes.get(code) ?? code;
    }
    // In place, as the steps it holds are renamed too.
    for (const each of Array.isArray(fallback) ? stepsIn(fallback) : []) {
      const { catch: caught, ...fields } = ownFields(each);
      const change = (text: string) => comparedCodes(text, codes);
      Object.assign(each, withExpressions(fields, change));
      // A try there keeps the steps of its own fallback.
      if (isRecord(each.catch)) {
        Object.assign(each.catch, withExpressions(caught, change));
      }
    }
  }
  for (const [step, code] of fresh) {
    step.error = { ...(isRecord(step.error) ? step.error : {}), code };
  }
};
