import type { parseExpression } from "@grasp-os/runtime/check";
import { isRecord } from "@grasp-os/shared/json";
import {
  reservedStepIds,
  stepIdPattern,
  stepListPaths,
} from "@grasp-os/workflow-schema/format";

// Edits a builder makes on the canvas to a draft's workflow/1 text:
// a step inserted into a list of steps, changed, duplicated or deleted.
// Pure: each takes the draft's text and answers the next text, which the
// draft saves as its next revision (`workflowResources.edit`), checked like
// any edit, so a step still to be filled in is saved with its problems.
//
// The document is walked as core walks it (workflow-steps.ts): by own keys
// and array indexes only, so no pointer token reaches a prototype; a list
// a step may hold but doesn't yet (an `if`'s first `else` step) is created.
// Every top-level key the text holds is kept, in its order. A step's ID
// never changes: it is the stable key expressions read it by.

type JsonRecord = Record<string, unknown>;

/** The paths of the lists of steps a step of `type` holds (the format's `stepListPaths`): none for a type the format doesn't have. */
export const listPathsOf = (type: unknown): readonly string[] =>
  Object.entries(stepListPaths).find(([each]) => each === type)?.[1] ?? [];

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

const own = (value: JsonRecord, key: string): unknown =>
  Object.hasOwn(value, key) ? value[key] : undefined;

const childOf = (value: unknown, token: string): unknown => {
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
const stepAt = (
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
const listAt = (document: JsonRecord, target: StepListAt): unknown[] => {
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
const listsIn = (step: JsonRecord): unknown[][] => {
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
const stepsIn = (list: readonly unknown[]): JsonRecord[] =>
  list.flatMap((step) =>
    isRecord(step)
      ? [step, ...listsIn(step).flatMap((inner) => stepsIn(inner))]
      : []
  );

const allSteps = (document: JsonRecord): JsonRecord[] => {
  const steps = own(document, "steps");
  return Array.isArray(steps) ? stepsIn(steps) : [];
};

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

/** The ID base of a new step of `type`: never a reserved word. */
const baseOf = (step: NewStep): string => {
  switch (step.type) {
    case "if": {
      return "branch";
    }
    case "try": {
      return "attempt";
    }
    case "forEach": {
      return "loop";
    }
    case "generate": {
      return "askAi";
    }
    case "decide": {
      return "approval";
    }
    case "raise": {
      return "stop";
    }
    case "call": {
      let name = "call";
      if (typeof step.action === "string") {
        name = step.action;
      } else if (typeof step.function === "string") {
        name = step.function;
      }
      return name.split(".").at(-1) ?? "call";
    }
    default: {
      return step.type;
    }
  }
};

/**
 * `source` with `step` inserted at `target` (at the list's end when the
 * index is past it), given a fresh ID unless it has one no step has.
 */
export const insertStep = (
  source: string,
  target: InsertAt,
  step: NewStep
): Inserted => {
  const document = documentOf(source);
  const list = listAt(document, target);
  const taken = stepIdsOf(document);
  const id =
    step.id !== undefined && isStepId(step.id) && !taken.has(step.id)
      ? step.id
      : newStepId(baseOf(step), taken);
  const { id: _id, ...fields } = step;
  const index = Math.max(0, Math.min(target.index, list.length));
  list.splice(index, 0, { id, ...fields });
  return {
    source: sourceOf(document),
    id,
    pointer: `${listPointerOf(target)}/${index}`,
  };
};

/** `source` without the step at `pointer`, and the steps it holds. */
export const deleteStep = (source: string, pointer: string): string => {
  const document = documentOf(source);
  const { list, index } = stepAt(document, pointer);
  list.splice(index, 1);
  return sourceOf(document);
};

/**
 * `source` with the step at `pointer` changed: each field of `fields` set,
 * or removed where it is undefined. Its ID stays, whatever `fields` say.
 */
export const updateStep = (
  source: string,
  pointer: string,
  fields: Readonly<Record<string, unknown>>
): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const next: JsonRecord = { ...step };
  for (const [key, value] of Object.entries(fields)) {
    if (key === "id") {
      continue;
    }
    if (value === undefined) {
      Reflect.deleteProperty(next, key);
    } else {
      next[key] = value;
    }
  }
  // The ID leads, as it did, and stays the step's own.
  list[index] = { ...next, id: step.id };
  return sourceOf(document);
};

/**
 * A name an expression reads at its root: where it stands, whether it is
 * an object's shorthand key too (`{ ask }`), and the member it is read by
 * right after, if one (`brief` of `ask.brief` or `ask["brief"]`).
 */
interface RootRead {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly shorthand: boolean;
  readonly member: string | undefined;
}

/** The name a member read reads (`.brief`, `["brief"]`), if a name. */
const memberNameOf = (node: JsonRecord): string | undefined => {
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
const rootReads = (expression: string): RootRead[] => {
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

/** `expression` with its root reads of each key of `renamed` renamed. */
const renamedIn = (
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
const mentions = (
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

/** `step`'s own fields: without the steps it holds. */
const ownFields = (step: JsonRecord): JsonRecord => {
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
const stepWithId = (document: JsonRecord, id: string): JsonRecord | undefined =>
  allSteps(document).find((step) => step.id === id);

/** What `referencingSteps` and `fieldReaders` name the workflow's result by: its pointer, which no step ID can be. */
export const workflowResult = "/result";

/**
 * The steps of `document` but `skipped` with an expression that has a
 * root read `reads` takes, by ID, then `workflowResult` when the
 * workflow's result has one.
 */
const readersWhere = (
  document: JsonRecord,
  reads: (read: RootRead) => boolean,
  skipped: ReadonlySet<JsonRecord>
): string[] => {
  const readers = allSteps(document)
    .filter((each) => !skipped.has(each) && mentions(ownFields(each), reads))
    .flatMap((each) => (typeof each.id === "string" ? [each.id] : []));
  if (mentions(own(document, "result"), reads)) {
    readers.push(workflowResult);
  }
  return readers;
};

/**
 * What reads step `stepId`, or a step it holds, by an expression: the
 * IDs of those steps outside it, then `workflowResult` when the
 * workflow's result does. What would break if it were deleted.
 */
export const referencingSteps = (source: string, stepId: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepId);
  if (step === undefined) {
    return [];
  }
  const inside = stepsIn([step]);
  const ids = new Set(
    inside.flatMap((each) => (typeof each.id === "string" ? [each.id] : []))
  );
  return readersWhere(document, ({ name }) => ids.has(name), new Set(inside));
};

/**
 * A retry may follow an ID to a new position, but may only overwrite
 * values the builder saw. Deleting a step also deletes all its children
 * and can break readers that weren't there when the builder agreed.
 */
export const requireSameTarget = (
  original: string,
  source: string,
  target:
    | { id: string; fields?: readonly string[] }
    | { id: null; fields: readonly string[] }
): void => {
  if (original === source) {
    return;
  }
  const { id, fields } = target;
  const record = (text: string): JsonRecord => {
    const document = documentOf(text);
    if (id === null) {
      return document;
    }
    const matches = allSteps(document).filter((step) => step.id === id);
    if (matches.length !== 1 || matches[0] === undefined) {
      throw new StepEditError("The step is missing or ambiguous.");
    }
    return matches[0];
  };
  const before = record(original);
  const now = record(source);
  const changed =
    fields === undefined
      ? JSON.stringify(before) !== JSON.stringify(now)
      : (id === null ? fields : ["type", ...fields]).some(
          (key) =>
            JSON.stringify(own(before, key)) !== JSON.stringify(own(now, key))
        );
  if (changed) {
    throw new StepEditError("The draft changed at the edit.");
  }
  if (id !== null && (fields === undefined || fields.includes("returns"))) {
    const seen = new Set(referencingSteps(original, id));
    if (referencingSteps(source, id).some((reader) => !seen.has(reader))) {
      throw new StepEditError("Another step now reads this step.");
    }
  }
};

/**
 * What reads field `field` of step `stepId`'s result by its name
 * (`ask.brief`): the IDs of those steps, then `workflowResult` when the
 * workflow's result does. What renaming or removing the field would break.
 */
export const fieldReaders = (
  source: string,
  stepId: string,
  field: string
): string[] =>
  readersWhere(
    documentOf(source),
    ({ name, member }) => name === stepId && member === field,
    new Set()
  );

/** `value` with every expression's reads of a key of `renamed` renamed. */
const renameReads = (
  value: unknown,
  renamed: ReadonlyMap<string, string>
): unknown => {
  if (Array.isArray(value)) {
    return value.map((each) => renameReads(each, renamed));
  }
  if (!isRecord(value)) {
    return value;
  }
  const expression = own(value, "$expr");
  if (typeof expression === "string") {
    return { ...value, $expr: renamedIn(expression, renamed) };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      renameReads(each, renamed),
    ])
  );
};

/**
 * `source` with a copy of the step at `pointer` right after it: every
 * step of the copy given a fresh ID, and the copy's own expressions read
 * its own steps by their new IDs.
 */
export const duplicateStep = (source: string, pointer: string): Inserted => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const copy = structuredClone(step);
  const taken = stepIdsOf(document);
  const renamed = new Map<string, string>();
  for (const each of stepsIn([copy])) {
    if (typeof each.id === "string") {
      const id = newStepId(each.id, taken);
      taken.add(id);
      renamed.set(each.id, id);
    }
  }
  const renameIds = (value: unknown): unknown => {
    if (!isRecord(value)) {
      return value;
    }
    const lists = listsIn(value);
    for (const inner of lists) {
      for (const [position, each] of inner.entries()) {
        inner[position] = renameIds(each);
      }
    }
    const id = typeof value.id === "string" ? renamed.get(value.id) : undefined;
    return id === undefined ? value : { ...value, id };
  };
  const fresh = renameReads(renameIds(copy), renamed);
  list.splice(index + 1, 0, fresh);
  const parent = pointer.slice(0, pointer.lastIndexOf("/"));
  return {
    source: sourceOf(document),
    id: renamed.get(String(step.id)) ?? String(step.id),
    pointer: `${parent}/${index + 1}`,
  };
};

/**
 * `source` with each of its top-level keys in `fields` set, or removed
 * where it is undefined: the workflow's `result` and `returns`, which go
 * together. Every other key stays, in its order.
 */
export const updateTop = (
  source: string,
  fields: Readonly<Partial<Record<"result" | "returns", unknown>>>
): string => {
  const document = documentOf(source);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      Reflect.deleteProperty(document, key);
    } else {
      document[key] = value;
    }
  }
  return sourceOf(document);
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

/** The IDs of the step with ID `id` and of every step it holds. */
export const stepIdsWithin = (source: string, id: string): string[] => {
  const step = stepWithId(documentOf(source), id);
  return step === undefined
    ? []
    : stepsIn([step]).flatMap((each) =>
        typeof each.id === "string" ? [each.id] : []
      );
};

/** What the action picker offers: a kind of step, or a call of a binding's member. */
export type ActionChoice =
  | {
      readonly kind:
        | "generate"
        | "if"
        | "forEach"
        | "try"
        | "decide"
        | "wait"
        | "waitForEvent"
        | "raise";
    }
  | {
      readonly kind: "connection";
      readonly alias: string;
      readonly action: string;
    }
  | {
      readonly kind: "app";
      readonly alias: string;
      readonly function: string;
      readonly path: string;
    };

/** The first alias `document` binds of `kind`. */
const firstAlias = (
  document: JsonRecord,
  kind: "decisions" | "events"
): string => {
  const bindings = own(document, "bindings");
  const held = isRecord(bindings) ? own(bindings, kind) : undefined;
  return isRecord(held) ? (Object.keys(held)[0] ?? "") : "";
};

/** An event type a step of `document` already waits for on `events`. */
const eventTypeOf = (
  document: JsonRecord,
  events: string
): string | undefined => {
  for (const step of allSteps(document)) {
    if (step.type === "waitForEvent" && step.events === events) {
      const raw: unknown = step.eventType;
      const type: unknown = Array.isArray(raw) ? raw[0] : raw;
      if (typeof type === "string" && type !== "") {
        return type;
      }
    }
  }
  return undefined;
};

/**
 * What `source`'s workflow lacks for a step of `choice` to pass: the
 * workflow's model (`model`), or a decision or an event source it declares;
 * none when it has what the step needs.
 */
export const lackFor = (
  source: string,
  choice: ActionChoice
): "model" | "decisions" | "events" | null => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return null;
  }
  const bindings = own(document, "bindings");
  const held = (kind: string) =>
    isRecord(bindings) && own(bindings, kind) !== undefined;
  if (choice.kind === "generate" && !held("model")) {
    return "model";
  }
  if (choice.kind === "decide" && firstAlias(document, "decisions") === "") {
    return "decisions";
  }
  if (choice.kind === "waitForEvent" && firstAlias(document, "events") === "") {
    return "events";
  }
  return null;
};

/**
 * The step at `pointer` in `source`, its ID included; undefined when the
 * text isn't a workflow or names no step there.
 */
export const stepRecordAt = (
  source: string,
  pointer: string
): Readonly<JsonRecord> | undefined => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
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

/**
 * Where an insert goes, by the IDs of the steps around it rather than an
 * index: the step that holds its list (null for the workflow's own), the
 * list's path, and the step it goes before or, at the list's end, after.
 * Made again on a draft that moved, it lands beside the same step.
 */
export interface InsertAnchor {
  readonly held: string | null;
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** `place` in `source`, anchored on its neighbours' IDs; undefined where no step holds its list. */
export const anchorOf = (
  source: string,
  place: InsertAt
): InsertAnchor | undefined => {
  const idAt = (pointer: string): string | null => {
    const id = stepRecordAt(source, pointer)?.id;
    return typeof id === "string" ? id : null;
  };
  const held = place.step === null ? null : idAt(place.step);
  if (place.step !== null && held === null) {
    return undefined;
  }
  const list = listPointerOf(place);
  return {
    held,
    path: place.path,
    before: idAt(`${list}/${place.index}`),
    after: place.index > 0 ? idAt(`${list}/${place.index - 1}`) : null,
  };
};

/**
 * The place `anchor` names in `source`, wherever its steps now stand:
 * before its step, else after the other, else the list's start. Refused
 * when the list's step is gone, or both neighbours left its list.
 */
export const insertAtOf = (source: string, anchor: InsertAnchor): InsertAt => {
  const list: StepListAt = {
    step: anchor.held === null ? null : pointerOf(source, anchor.held),
    path: anchor.path,
  };
  const indexOf = (id: string | null): number | undefined => {
    if (id === null) {
      return undefined;
    }
    const pointer = stepIdsOf(documentOf(source)).has(id)
      ? pointerOf(source, id)
      : "";
    const slash = pointer.lastIndexOf("/");
    return pointer.slice(0, slash) === listPointerOf(list)
      ? Number(pointer.slice(slash + 1))
      : undefined;
  };
  if (anchor.before === null && anchor.after === null) {
    return { ...list, index: 0 };
  }
  const before = indexOf(anchor.before);
  if (before !== undefined) {
    return { ...list, index: before };
  }
  const after = indexOf(anchor.after);
  if (after !== undefined) {
    return { ...list, index: after + 1 };
  }
  throw new StepEditError("The steps around the new one moved.");
};

/**
 * The step `choice` makes in `source`'s workflow, to fill in on its panel:
 * a branch with both its ways, a loop with no steps, a catch with none.
 * Where the workflow binds what the step needs, the first.
 */
export const stepFor = (source: string, choice: ActionChoice): NewStep => {
  const document = documentOf(source);
  switch (choice.kind) {
    case "generate": {
      return {
        type: "generate",
        instructions: "",
        input: {},
        // Named fields, so later steps read each by its name and its
        // panel edits them; one to start with.
        returns: { kind: "object", fields: { answer: { kind: "string" } } },
      };
    }
    case "if": {
      return {
        type: "if",
        condition: { $expr: "true" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [],
        else: [],
      };
    }
    case "forEach": {
      return { type: "forEach", items: { $expr: "[]" }, do: [] };
    }
    case "try": {
      return { type: "try", try: [], catch: { do: [] } };
    }
    case "decide": {
      return {
        type: "decide",
        decision: firstAlias(document, "decisions"),
        recipients: ["role:admin"],
        prompt: "Can this go ahead?",
        input: {},
        timeout: "1 day",
      };
    }
    case "wait": {
      return { type: "wait", for: "1 hour" };
    }
    case "waitForEvent": {
      const events = firstAlias(document, "events");
      return {
        type: "waitForEvent",
        events,
        eventType: eventTypeOf(document, events) ?? "event.received",
        timeout: "1 day",
      };
    }
    case "raise": {
      return {
        type: "raise",
        // The workflow's own namespace: never one of the platform's (`workflow.*`).
        error: { code: "run.stopped", message: "The run stopped here." },
      };
    }
    case "connection": {
      return {
        type: "call",
        connection: choice.alias,
        action: choice.action,
        args: {},
      };
    }
    case "app": {
      return {
        type: "call",
        app: choice.alias,
        function: choice.function,
        args: {},
      };
    }
    default: {
      return choice satisfies never;
    }
  }
};

/** A connection or an App the workflow may call, as the picker lists it. */
export interface CallableMember {
  readonly choice: ActionChoice & { kind: "connection" | "app" };
  /** The binding's title, else its alias. */
  readonly holder: string;
  /** The action or function, as its path reads. */
  readonly member: string;
  /** The binding's contract or App, which the catalog matches. */
  readonly contract: string;
}

/**
 * What `source`'s workflow may call: each App function its bindings
 * list, and each action its steps already call of each connector.
 */
export const callableMembers = (source: string): CallableMember[] => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return [];
  }
  const bindings = own(document, "bindings");
  if (!isRecord(bindings)) {
    return [];
  }
  const members: CallableMember[] = [];
  const connectors = own(bindings, "connectors");
  if (isRecord(connectors)) {
    const steps = allSteps(document);
    for (const [alias, binding] of Object.entries(connectors)) {
      const title =
        isRecord(binding) && typeof binding.title === "string"
          ? binding.title
          : alias;
      const contract =
        isRecord(binding) && typeof binding.contract === "string"
          ? binding.contract
          : "";
      const actions = [
        ...new Set(
          steps.flatMap((step) =>
            step.connection === alias && typeof step.action === "string"
              ? [step.action]
              : []
          )
        ),
      ];
      for (const action of actions) {
        members.push({
          choice: { kind: "connection", alias, action },
          holder: title,
          member: action,
          contract,
        });
      }
    }
  }
  const apps = own(bindings, "apps");
  if (isRecord(apps)) {
    for (const [alias, binding] of Object.entries(apps)) {
      if (!isRecord(binding) || !isRecord(binding.functions)) {
        continue;
      }
      const title = typeof binding.title === "string" ? binding.title : alias;
      for (const [id, path] of Object.entries(binding.functions)) {
        members.push({
          choice: {
            kind: "app",
            alias,
            function: id,
            path: typeof path === "string" ? path : id,
          },
          holder: title,
          member: typeof path === "string" ? path : id,
          contract: typeof binding.app === "string" ? binding.app : "",
        });
      }
    }
  }
  return members;
};

/** The contract of a workflow approval, which every release ships. */
export const approvalContract = "grasp/approval";

/** The contract of replies to a run's own mail, which every release ships. */
export const emailReplyContract = "grasp/email-reply";
