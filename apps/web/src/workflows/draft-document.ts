import { isRecord } from "@grasp-os/shared/json";
import {
  reservedStepIds,
  stepIdPattern,
  stepListPaths,
} from "@grasp-os/workflow-schema/format";

// A draft's workflow/1 document as the canvas reads it: its steps, its lists
// of steps and its expressions.
//
// It is walked as core walks it (workflows/steps.ts): by own keys and array
// indexes only, so no pointer token reaches a prototype; a list a step may
// hold but doesn't yet (an `if`'s first `else` step) is created. Every
// top-level key the text holds is kept, in its order. A step's ID never
// changes: it is the stable key expressions read it by.

export type JsonRecord = Record<string, unknown>;

const listPaths: ReadonlyMap<unknown, readonly string[]> = new Map(
  Object.entries(stepListPaths)
);

/** The paths of the lists of steps a step of `type` holds (the format's `stepListPaths`): none for a type the format doesn't have. */
export const listPathsOf = (type: unknown): readonly string[] =>
  listPaths.get(type) ?? [];

/** The list path of each kind of a diagram's scope. */
export const scopePaths = {
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: "then",
  else: "else",
  try: "try",
  catch: "catch/do",
  each: "do",
} as const;

const stepIdFormat = new RegExp(stepIdPattern, "u");

/** Whether `id` may name a step. */
export const isStepId = (id: string): boolean =>
  stepIdFormat.test(id) && !reservedStepIds.has(id);

/**
 * A list of steps: the workflow's own (`step` null, `/steps`), or one a
 * step holds, by the step's pointer and the list's path (`then`,
 * `catch/do`).
 */
export interface StepListAt {
  readonly step: string | null;
  readonly path: string;
}

/** A place in a list of steps: before the step at `index`, or at its end. */
export interface InsertAt extends StepListAt {
  readonly index: number;
}

/** The workflow's own list of steps. */
export const topSteps: StepListAt = { step: null, path: "steps" };

/** The JSON Pointer of the list `at` names. */
export const listPointerOf = (at: StepListAt): string =>
  at.step === null ? "/steps" : `${at.step}/${at.path}`;

/** Why an edit was refused: the text isn't a workflow, or names no such step. */
export class StepEditError extends Error {
  override name = "StepEditError";
}

const indexPattern = /^(?:0|[1-9]\d*)$/u;

const tokensOf = (pointer: string): string[] =>
  pointer
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));

export const own = (value: JsonRecord, key: string): unknown =>
  Object.hasOwn(value, key) ? value[key] : undefined;

export const childOf = (value: unknown, token: string): unknown => {
  if (Array.isArray(value)) {
    return indexPattern.test(token) ? value[Number(token)] : undefined;
  }
  return isRecord(value) ? own(value, token) : undefined;
};

/** The document `source` holds, or an error when it isn't a workflow. */
export const documentOf = (source: string): JsonRecord => {
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch {
    throw new StepEditError("The draft isn't JSON.");
  }
  if (!isRecord(document)) {
    throw new StepEditError("The draft isn't a workflow.");
  }
  return document;
};

/** The document `source` holds, or an empty one while it isn't a workflow, as while Grasp's chat writes it. */
export const documentOrEmpty = (source: string): JsonRecord => {
  try {
    return documentOf(source);
  } catch {
    return {};
  }
};

/** The words of an expression (`{"$expr": "…"}`), or none where `value` isn't one. */
export const expressionOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value.$expr === "string" ? value.$expr : undefined;

/** The text of `document`, as core writes it. */
export const sourceOf = (document: JsonRecord): string =>
  JSON.stringify(document, null, 2);

/** The value at `pointer` in `document`, by own keys and indexes. */
const at = (document: JsonRecord, pointer: string): unknown => {
  if (!pointer.startsWith("/")) {
    return undefined;
  }
  let value: unknown = document;
  for (const token of tokensOf(pointer)) {
    value = childOf(value, token);
  }
  return value;
};

/** The step at `pointer` in `document`, with its list and index there. */
export const stepAt = (
  document: JsonRecord,
  pointer: string
): { list: unknown[]; index: number; step: JsonRecord } => {
  const tokens = tokensOf(pointer);
  const last = tokens.at(-1) ?? "";
  if (!pointer.startsWith("/") || !indexPattern.test(last)) {
    throw new StepEditError(`No step at ${pointer}.`);
  }
  const list = at(document, pointer.slice(0, pointer.lastIndexOf("/")));
  const index = Number(last);
  const step: unknown = Array.isArray(list) ? list[index] : undefined;
  if (!Array.isArray(list) || !isRecord(step) || typeof step.id !== "string") {
    throw new StepEditError(`No step at ${pointer}.`);
  }
  return { list, index, step };
};

/**
 * The list `target` names in `document`, created empty when its step may
 * hold it and holds none yet.
 */
export const listAt = (document: JsonRecord, target: StepListAt): unknown[] => {
  if (target.step === null) {
    const steps = own(document, "steps") ?? [];
    if (!Array.isArray(steps)) {
      throw new StepEditError("The draft's steps aren't a list.");
    }
    document.steps = steps;
    return steps;
  }
  const { step } = stepAt(document, target.step);
  if (!listPathsOf(own(step, "type")).includes(target.path)) {
    throw new StepEditError(`No list ${target.path} in ${target.step}.`);
  }
  const [first = "", second] = target.path.split("/");
  let holder = step;
  let key = first;
  if (second !== undefined) {
    const inner = own(step, first) ?? {};
    if (!isRecord(inner)) {
      throw new StepEditError(`No list ${target.path} in ${target.step}.`);
    }
    step[first] = inner;
    holder = inner;
    key = second;
  }
  const list = own(holder, key) ?? [];
  if (!Array.isArray(list)) {
    throw new StepEditError(`No list ${target.path} in ${target.step}.`);
  }
  holder[key] = list;
  return list;
};

/** The lists of steps `step` holds. */
export const listsIn = (step: JsonRecord): unknown[][] => {
  const paths = listPathsOf(own(step, "type"));
  const lists: unknown[][] = [];
  for (const path of paths) {
    let list: unknown = step;
    for (const key of path.split("/")) {
      list = childOf(list, key);
    }
    if (Array.isArray(list)) {
      lists.push(list);
    }
  }
  return lists;
};

/** Every step in `list` and in the lists its steps hold, in order. */
export const stepsIn = (list: readonly unknown[]): JsonRecord[] =>
  list.flatMap((step) =>
    isRecord(step)
      ? [step, ...listsIn(step).flatMap((inner) => stepsIn(inner))]
      : []
  );

export const allSteps = (document: JsonRecord): JsonRecord[] => {
  const steps = own(document, "steps");
  return Array.isArray(steps) ? stepsIn(steps) : [];
};

/** Every step of `document`, those others hold too. */
export const stepRecordsOf = (
  document: JsonRecord
): readonly Readonly<JsonRecord>[] => allSteps(document);

/** The IDs every step of `document` has. */
export const stepIdsOf = (document: JsonRecord): Set<string> =>
  new Set(
    allSteps(document).flatMap((step) =>
      typeof step.id === "string" ? [step.id] : []
    )
  );

/**
 * A step ID from `base` that no step in `taken` has and the format
 * allows: `base` made an identifier, then numbered (`summary2`) when
 * taken or reserved.
 */
export const newStepId = (base: string, taken: ReadonlySet<string>): string => {
  const words = base
    .normalize("NFKD")
    .replaceAll(/[^A-Za-z0-9]+/gu, " ")
    // An identifier starts with a letter.
    .replace(/^[\d ]+/u, "")
    .trim()
    .split(" ")
    .filter((word) => word !== "");
  let stem = words
    .map((word, index) =>
      index === 0
        ? word.charAt(0).toLowerCase() + word.slice(1)
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join("")
    .replace(/^[^a-z]+/u, "")
    .replace(/\d+$/u, "")
    .slice(0, 56);
  if (stem === "") {
    stem = "step";
  }
  if (isStepId(stem) && !taken.has(stem)) {
    return stem;
  }
  for (let count = 2; ; count += 1) {
    const id = `${stem}${count}`;
    if (isStepId(id) && !taken.has(id)) {
      return id;
    }
  }
};

/** A step to insert: its fields, with an ID or not. */
export type NewStep = JsonRecord & { readonly type: string; id?: string };

/** What an insert or a duplicate answers: the next text, and the step it made. */
export interface Inserted {
  readonly source: string;
  readonly id: string;
  readonly pointer: string;
}

/** Every expression `value` holds. */
export const expressionsIn = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(expressionsIn);
  }
  if (!isRecord(value)) {
    return [];
  }
  const expression = own(value, "$expr");
  return typeof expression === "string"
    ? [expression]
    : Object.values(value).flatMap(expressionsIn);
};

/** The step that what is open is of. */
export const stepIdIn = (open: string): string => open.replace(/\/path$/u, "");

/** `step`'s own fields: without the steps it holds. */
export const ownFields = (step: JsonRecord): JsonRecord => {
  const paths = listPathsOf(own(step, "type"));
  const fields: JsonRecord = { ...step };
  for (const path of paths) {
    const [first = "", second] = path.split("/");
    if (second === undefined) {
      Reflect.deleteProperty(fields, first);
    } else if (isRecord(fields[first])) {
      const { [second]: _steps, ...rest } = fields[first];
      fields[first] = rest;
    }
  }
  return fields;
};

/** The step with ID `id` in `document`. */
export const stepWithId = (
  document: JsonRecord,
  id: string
): JsonRecord | undefined => allSteps(document).find((step) => step.id === id);

/** The steps that hold step `id`, from the outside in; with `inside`, that step too. */
export const stepAncestors = (
  document: JsonRecord,
  id: string,
  inside = false
): JsonRecord[] =>
  allSteps(document).filter(
    (step) =>
      (inside || step.id !== id) &&
      stepsIn([step]).some((each) => each.id === id)
  );

/** `value` with each of its expressions as `change` writes it. */
export const withExpressions = (
  value: unknown,
  change: (expression: string) => string
): unknown => {
  if (Array.isArray(value)) {
    return value.map((each) => withExpressions(each, change));
  }
  if (!isRecord(value)) {
    return value;
  }
  const expression = own(value, "$expr");
  if (typeof expression === "string") {
    return { ...value, $expr: change(expression) };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      withExpressions(each, change),
    ])
  );
};

/**
 * The pointer of the step with ID `id` in `source`'s workflow, wherever
 * it now stands: a change made again on a draft that moved finds its step
 * by its ID, never by where it stood. Refused when no step has it.
 */
export const pointerOf = (source: string, id: string): string => {
  const document = documentOf(source);
  const find = (list: unknown, here: string): string | undefined => {
    if (!Array.isArray(list)) {
      return undefined;
    }
    for (const [index, step] of list.entries()) {
      if (!isRecord(step)) {
        continue;
      }
      const pointer = `${here}/${String(index)}`;
      if (step.id === id) {
        return pointer;
      }
      const paths = listPathsOf(own(step, "type"));
      for (const path of paths) {
        let inner: unknown = step;
        for (const key of path.split("/")) {
          inner = childOf(inner, key);
        }
        const found = find(inner, `${pointer}/${path}`);
        if (found !== undefined) {
          return found;
        }
      }
    }
    return undefined;
  };
  const pointer = find(own(document, "steps"), "/steps");
  if (pointer === undefined) {
    throw new StepEditError(`No step ${id}.`);
  }
  return pointer;
};

/**
 * The step at `pointer` in `source`, its ID included; undefined when the
 * text isn't a workflow or names no step there.
 */
export const stepRecordAt = (
  source: string | JsonRecord,
  pointer: string
): Readonly<JsonRecord> | undefined => {
  let document: JsonRecord;
  try {
    document = typeof source === "string" ? documentOf(source) : source;
  } catch {
    return undefined;
  }
  const tokens = tokensOf(pointer);
  if (!pointer.startsWith("/") || !indexPattern.test(tokens.at(-1) ?? "")) {
    return undefined;
  }
  const step = at(document, pointer);
  return isRecord(step) && typeof step.id === "string" ? step : undefined;
};
