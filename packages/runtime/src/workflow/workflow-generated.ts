import { platformLimits } from "@grasp-os/shared/platform-limits";
import { valueDepth } from "@grasp-os/shared/value-depth";

import { own as ownField } from "../common/expression-runtime.ts";
import { caughtError as caughtErrorOf } from "./workflow-caught.ts";
import { frozenData } from "./workflow-data.ts";
import { WorkflowError } from "./workflow-error.ts";
import type { CaughtError, Read } from "./workflow-steps.ts";

// What only the code generated from a workflow/1 document calls
// (@grasp-os/workflow-schema's generate.ts), from `@grasp-os/sdk/workflow`:
// no workflow is written against them.

/**
 * A field of a name a built-in prototype has as a function, as an
 * expression reads it (expression-runtime.ts, `own`): the value's own
 * field, never the method. Generated code imports it as `$own`.
 */
export const own: (value: unknown, name: string) => Read = ownField;

// Even the densest JSON array needs two bytes per entry (including the
// root), less one. Count shared branches each time they would be written.
const maxExpressionEntries = Math.floor(
  (platformLimits.stepPayloadBytes + 1) / 2
);

/**
 * Check each computed slot before the SDK walks it or sends it to the
 * host. A reduction can add a level per item even with a single literal.
 * Walk iteratively so even very deep data fails inside the step's catch.
 * Count the enclosing list when checking an item a loop collects.
 */
export const expressionValue = <Value>(value: Value, around = 0): Value => {
  let entries = 1;
  const pending: [unknown, number][] = [[value, around + 1]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [held, depth] = next;
    if (depth > valueDepth) {
      throw new RangeError(
        `A workflow value may nest at most ${valueDepth} levels.`
      );
    }
    if (typeof held === "object" && held !== null) {
      const children = Array.isArray(held) ? held : Object.values(held);
      entries += children.length;
      if (entries > maxExpressionEntries) {
        throw new RangeError("This workflow value has too many entries.");
      }
      for (const inner of children) {
        pending.push([inner, depth + 1]);
      }
    }
  }
  return value;
};

/**
 * `JSON.parse(text)` as an expression calls it: only text, never coerced
 * via `toString`. Check depth before recursively copying the result into
 * frozen data with no prototype, even when the expression reads only
 * one field of it. Generated code imports it as `$parse`.
 */
export const parse = (text: unknown): Read => {
  if (typeof text !== "string") {
    throw new TypeError("`JSON.parse` takes text.");
  }
  const value: unknown = JSON.parse(text);
  return frozenData(expressionValue(value));
};

// A date alone means UTC midnight. A time always has an explicit zone.
// Bound every field before doing arithmetic, including the offset.
const isoDate =
  /^(?<date>\d{4}-\d{2}-\d{2})(?:T(?<hour>[01]\d|2[0-3]):(?<minute>[0-5]\d)(?::(?<second>[0-5]\d)(?:\.(?<fraction>\d{1,9}))?)?(?:Z|(?<sign>[+-])(?<zoneHour>[01]\d|2[0-3]):(?<zoneMinute>[0-5]\d)))?$/u;

/** Generated as `$parseDate`. Never consult the host's clock, zone or text parser. */
export const parseDate = (text: unknown): number => {
  if (typeof text !== "string") {
    throw new TypeError("`Date.parse` takes text.");
  }
  const fields = isoDate.exec(text)?.groups;
  if (fields?.date === undefined) {
    return Number.NaN;
  }
  // setUTCFullYear keeps years 0000–0099 literal, unlike Date.UTC.
  const midnight = new Date(0);
  const { date } = fields;
  midnight.setUTCFullYear(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8))
  );
  if (!midnight.toISOString().startsWith(date)) {
    return Number.NaN;
  }
  const minutes = Number(fields.hour ?? 0) * 60 + Number(fields.minute ?? 0);
  const offset =
    Number(fields.zoneHour ?? 0) * 60 + Number(fields.zoneMinute ?? 0);
  const utcMinutes = minutes - (fields.sign === "-" ? -offset : offset);
  const millis = Number((fields.fraction ?? "").slice(0, 3).padEnd(3, "0"));
  return (
    midnight.getTime() +
    utcMinutes * 60_000 +
    Number(fields.second ?? 0) * 1000 +
    millis
  );
};

/**
 * What a catch reads as `error`: the failure it took, as frozen data with
 * no prototype (`CaughtError`), whatever was thrown.
 */
export const caughtError: (thrown: unknown) => CaughtError = caughtErrorOf;

/**
 * A loop's items: a list of at most the platform's 1,000, each as every
 * value an expression reads (`Read`), so an item read bare (`100 * item`)
 * compiles as its expression was checked. Anything else fails the run's
 * code with `workflow.collection_invalid`, never iterated (a string would
 * be, a character at a time): the loop's data, which a catch may take.
 */
const itemsOf = (items: unknown): readonly Read[] => {
  if (!Array.isArray(items)) {
    throw new WorkflowError(
      "workflow.collection_invalid",
      "A loop's items are a list."
    );
  }
  if (items.length > platformLimits.workflowCollectionItems) {
    throw new WorkflowError(
      "workflow.collection_invalid",
      `A loop takes at most ${platformLimits.workflowCollectionItems} items.`
    );
  }
  const list: readonly Read[] = items;
  return list;
};

/**
 * One counter per handler invocation. Replay visits the same prefix again
 * with a fresh counter. Retrying a step never advances the iterator.
 * Charge on demand, before even the item's while guard, so an early break
 * leaves the rest of the list uncharged.
 */
export const loopItems = () => {
  let visited = 0;
  const charge = (turn: number): void => {
    if (
      visited >= platformLimits.workflowLoopIterations ||
      turn >= platformLimits.workflowCollectionItems
    ) {
      throw new WorkflowError(
        "workflow.loop_limit",
        "Split the work into smaller runs."
      );
    }
    visited += 1;
  };
  const iterate = function* iterate(items: unknown): Generator<Read> {
    for (const [index, item] of itemsOf(items).entries()) {
      charge(index);
      yield item;
    }
  };
  return Object.assign(iterate, { repeat: charge });
};
