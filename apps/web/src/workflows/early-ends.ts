import { isRecord } from "@grasp-os/shared/json";

import { calculationIn } from "./calculations.ts";
import { dataOf, stepDataAt } from "./step-data.ts";
import type { StepData } from "./step-data.ts";
import type { Called } from "./test-calls.ts";
import {
  documentOf,
  sourceOf,
  stepRecordsOf,
  templateReads,
} from "./workflow-edit.ts";

// The steps that finish a run early give back what its End does: the same
// details (the workflow's `returns`), each with a value of its own, as what
// End reads may not have run yet where they stand. So whatever changes what
// the workflow gives back, or adds such a step, leaves every one of them with
// those details: what it had, or what End gives where it can be read there. One
// still to choose is left out, and core lets no draft that lacks it run; a null
// is a value someone chose. Pure.

type JsonRecord = Record<string, unknown>;

const expressionOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value.$expr === "string" ? value.$expr : undefined;

/** The details `returns` names, each as it says it; none where it is one value. */
export const givenFields = (returns: unknown): JsonRecord | undefined =>
  isRecord(returns) && returns.kind === "object" && isRecord(returns.fields)
    ? returns.fields
    : undefined;

const detailsOf = (value: unknown): JsonRecord | undefined =>
  isRecord(value) && expressionOf(value) === undefined ? value : undefined;

/** Whether a detail of `type` may be left out. */
export const isOptional = (type: unknown): boolean =>
  isRecord(type) && (type.optional === true || Object.hasOwn(type, "default"));

/** The names of what early finish `result` must still be given, of `returns`; one value alone goes by "". */
export const unchosenIn = (result: unknown, returns: unknown): string[] => {
  const fields = givenFields(returns);
  if (result === undefined && fields === undefined) {
    return [""];
  }
  const details = result === undefined ? {} : detailsOf(result);
  // One value, or worked out as a whole, it has no details of its own to lack.
  return details === undefined
    ? []
    : Object.entries(fields ?? {}).flatMap(([name, type]) =>
        Object.hasOwn(details, name) || isOptional(type) ? [] : [name]
      );
};

/** Whether all `value` reads is there to be read among `data`: a pick, words with picks, a calculation. */
const isReadable = (value: unknown, data: readonly StepData[]): boolean => {
  if (Array.isArray(value)) {
    return value.every((each) => isReadable(each, data));
  }
  if (!isRecord(value)) {
    return true;
  }
  const source = expressionOf(value);
  if (source === undefined) {
    return Object.values(value).every((each) => isReadable(each, data));
  }
  const reads = (expression: string) => dataOf(data, expression);
  const parts = templateReads(source) ?? [source];
  return parts.every(
    (part) =>
      reads(part) !== undefined || calculationIn(part, reads) !== undefined
  );
};

/** What a detail starts as: `value`, what End gives, where it can be read there; else none. */
const startOf = (value: unknown, data: readonly StepData[]): unknown =>
  isReadable(value, data) ? value : undefined;

/** The details of End that only go by another name than in `was`: the new name of each, with the old. */
const renamedFrom = (
  now: JsonRecord,
  was: JsonRecord
): ReadonlyMap<string, string> => {
  const before = detailsOf(was.result) ?? {};
  const after = detailsOf(now.result) ?? {};
  const gone = Object.keys(before).filter(
    (name) => !Object.hasOwn(after, name)
  );
  const names = new Map<string, string>();
  for (const [name, value] of Object.entries(after)) {
    const old = gone.find(
      (each) =>
        ![...names.values()].includes(each) &&
        JSON.stringify(before[each]) === JSON.stringify(value)
    );
    if (!Object.hasOwn(before, name) && old !== undefined) {
      names.set(name, old);
    }
  }
  return names;
};

/**
 * `source` with each step that finishes the run early giving back what the
 * workflow says it does, `before` being the draft its End was changed from.
 * Nothing changes where they do already.
 */
export const withEarlyEnds = (
  source: string,
  before = source,
  called?: Called
): string => {
  const document = documentOf(source);
  const ends = stepRecordsOf(document).filter(({ type }) => type === "end");
  if (ends.length === 0) {
    return source;
  }
  const { returns, result: given } = document;
  const fields = givenFields(returns);
  const was = documentOf(before);
  const renamed = renamedFrom(document, was);
  const resultOf = (end: Readonly<JsonRecord>): unknown => {
    const data = stepDataAt(document, String(end.id), false, called);
    const { result } = end;
    if (fields === undefined) {
      // One value for one value: what it was given of details fits no more.
      const fits =
        result !== undefined && givenFields(was.returns) === undefined;
      return fits ? result : startOf(given, data);
    }
    const held = detailsOf(result);
    // Worked out as a whole, it is for whoever wrote it to change.
    if (
      held === undefined &&
      result !== undefined &&
      givenFields(was.returns) !== undefined
    ) {
      return result;
    }
    return Object.fromEntries(
      Object.keys(fields).flatMap((name) => {
        const own = [name, renamed.get(name)].find(
          (each) => each !== undefined && Object.hasOwn(held ?? {}, each)
        );
        const value =
          own === undefined
            ? startOf(detailsOf(given)?.[name], data)
            : held?.[own];
        return value === undefined ? [] : [[name, value]];
      })
    );
  };
  let isSame = true;
  for (const end of ends) {
    const next = returns === undefined ? undefined : resultOf(end);
    if (JSON.stringify(next) === JSON.stringify(end.result)) {
      continue;
    }
    isSame = false;
    if (next === undefined) {
      Reflect.deleteProperty(end, "result");
    } else {
      Reflect.set(end, "result", next);
    }
  }
  return isSame ? source : sourceOf(document);
};
