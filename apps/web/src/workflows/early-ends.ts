import { isRecord } from "@grasp-os/shared/json";

import { calculationIn } from "./calculations.ts";
import {
  documentOf,
  expressionOf,
  sourceOf,
  stepRecordsOf,
} from "./draft-document.ts";
import { templateReads } from "./expression-reads.ts";
import { dataOf, stepDataAt } from "./step-data.ts";
import type { StepData } from "./step-data.ts";
import type { Called } from "./test-calls.ts";

// The steps that finish a run early give back what its End does: the same
// details (the workflow's `returns`), each with a value of its own, as what
// End reads may not have run yet where they stand. So whatever changes what
// the workflow gives back, or adds such a step, leaves every one of them with
// those details: what it had, or what End gives where it can be read there. One
// still to choose is left out, and core lets no draft that lacks it run; a null
// is a value someone chose. Pure.

type JsonRecord = Record<string, unknown>;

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

/** The plainest value that fits a detail of `type`; none where it may be left out. */
const plainestOf = (type: unknown): unknown => {
  if (!isRecord(type) || isOptional(type)) {
    return undefined;
  }
  if (type.nullable === true) {
    return null;
  }
  switch (type.kind) {
    case "string": {
      return "";
    }
    case "number":
    case "integer": {
      return 0;
    }
    case "boolean": {
      return false;
    }
    case "enum": {
      return Array.isArray(type.values) ? type.values[0] : null;
    }
    case "array": {
      return [];
    }
    case "object": {
      return isRecord(type.fields)
        ? Object.fromEntries(
            Object.entries(type.fields).flatMap(([name, each]) => {
              const value = plainestOf(each);
              return value === undefined ? [] : [[name, value]];
            })
          )
        : {};
    }
    default: {
      return null;
    }
  }
};

/**
 * Whether `value`, given a detail said to be `was`, still fits it now it is
 * said to be `type`: of its kind, a null only where it may be one, a choice
 * still among the choices, each item of a list and each detail fitting.
 * With `complete` (for End), every required detail of a nested object must
 * also be present; a Finish step may hold a partly filled nested object while
 * its builder finishes it.
 * Worked out by a formula, it is its writer's to change.
 */
const stillFits = (
  value: unknown,
  was: unknown,
  type: unknown,
  complete = true
): boolean => {
  if (!isRecord(was) || !isRecord(type) || was.kind !== type.kind) {
    return false;
  }
  if (value === null) {
    return type.nullable === true;
  }
  if (expressionOf(value) !== undefined) {
    return true;
  }
  switch (type.kind) {
    case "enum": {
      return (
        typeof value !== "string" ||
        (Array.isArray(type.values) && type.values.includes(value))
      );
    }
    case "array": {
      return (
        !Array.isArray(value) ||
        value.every((each) => stillFits(each, was.item, type.item, complete))
      );
    }
    case "object": {
      const fields = givenFields(type) ?? {};
      const before = givenFields(was) ?? {};
      return (
        !isRecord(value) ||
        (Object.entries(value).every(
          ([name, each]) =>
            Object.hasOwn(fields, name) &&
            stillFits(each, before[name], fields[name], complete)
        ) &&
          (!complete ||
            Object.entries(fields).every(
              ([name, each]) => Object.hasOwn(value, name) || isOptional(each)
            )))
      );
    }
    default: {
      return true;
    }
  }
};

/** The fields renamed as they were edited: each new name with its old. */
export type Renames = ReadonlyMap<string, string>;

const noRenames: Renames = new Map();

/**
 * The name the field `name` had among `before`: its old one where it was
 * renamed, else its own, unless another field was renamed from that; none
 * where it is new.
 */
const formerName = (
  name: string,
  renames: Renames,
  before: Readonly<JsonRecord>
): string | undefined => {
  const renamed = renames.get(name);
  if (renamed !== undefined && Object.hasOwn(before, renamed)) {
    return renamed;
  }
  const taken = [...renames.values()].includes(name);
  return Object.hasOwn(before, name) && !taken ? name : undefined;
};

/**
 * End's result once the workflow returns `returns`, from what it returned
 * (`was`): each detail keeps its value while it still fits, by its name or
 * by the one it had (`renames`), else the plainest value that fits it, so
 * the workflow always reads; nothing where it returns nothing. Worked out
 * as a whole, it is for whoever wrote it to change. Its fields are changed
 * in a Finish step as in End: where no run comes to End, nobody sees this,
 * and each Finish step takes what it can read of it (`withEarlyEnds`).
 */
export const resultFor = (
  returns: unknown,
  was: { readonly returns?: unknown; readonly result?: unknown },
  renames: Renames = noRenames
): unknown => {
  const fields = givenFields(returns);
  if (fields === undefined) {
    return returns === undefined ? undefined : was.result;
  }
  if (expressionOf(was.result) !== undefined) {
    return was.result;
  }
  const before = givenFields(was.returns) ?? {};
  const held = detailsOf(was.result) ?? {};
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, type]) => {
      const own = formerName(name, renames, before);
      const value =
        own !== undefined &&
        Object.hasOwn(held, own) &&
        stillFits(held[own], before[own], type)
          ? held[own]
          : plainestOf(type);
      return value === undefined ? [] : [[name, value]];
    })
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

/**
 * `source` with each step that finishes the run early giving back what the
 * workflow says it does, `before` being the draft its End was changed from
 * and `renames` the fields renamed meanwhile. Each keeps a value while it
 * still fits, one worked out by a formula too; one that no longer does is
 * left out, still to choose. Nothing changes where they do already.
 */
export const withEarlyEnds = (
  source: string,
  before = source,
  called?: Called,
  renames: Renames = noRenames
): string => {
  const document = documentOf(source);
  const ends = stepRecordsOf(document).filter(({ type }) => type === "end");
  if (ends.length === 0) {
    return source;
  }
  const { returns, result: given } = document;
  const fields = givenFields(returns);
  const was = documentOf(before);
  const wasFields = givenFields(was.returns);
  const resultOf = (end: Readonly<JsonRecord>): unknown => {
    const data = stepDataAt(document, String(end.id), false, called);
    const { result } = end;
    if (fields === undefined) {
      // One value for one value: what it was given of details fits no more.
      const fits = result !== undefined && wasFields === undefined;
      return fits ? result : startOf(given, data);
    }
    const held = detailsOf(result);
    // Worked out as a whole, it is for whoever wrote it to change.
    if (held === undefined && result !== undefined && wasFields !== undefined) {
      return result;
    }
    return Object.fromEntries(
      Object.entries(fields).flatMap(([name, type]) => {
        const own = formerName(name, renames, wasFields ?? {});
        let value: unknown;
        if (
          own === undefined ||
          held === undefined ||
          !Object.hasOwn(held, own)
        ) {
          value = startOf(detailsOf(given)?.[name], data);
        } else if (
          expressionOf(held[own]) !== undefined ||
          stillFits(held[own], wasFields?.[own], type, false)
        ) {
          value = held[own];
        }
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
