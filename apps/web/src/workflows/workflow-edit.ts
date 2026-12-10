import { isRecord } from "@grasp-os/shared/json";

// Edits a builder makes on the canvas to a draft's grasp-workflow/2 text:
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

/** The lists of steps each type of step holds, as the format's `stepListPaths`. */
export const stepListPaths: Readonly<Record<string, readonly string[]>> = {
  if: ["then", "else"],
  try: ["try", "catch/do"],
  forEach: ["do"],
};

/** The list path of each kind of a diagram's scope. */
export const scopePaths = {
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: "then",
  else: "else",
  try: "try",
  catch: "catch/do",
  each: "do",
} as const;

/** A step's ID, as the format's `stepIdPattern`. */
const stepIdPattern = /^[a-z][A-Za-z0-9]{0,63}$/u;

/**
 * The names a step can't take, as the format's `reservedStepIds`: the
 * language's reserved words, the expression roots and what the generated
 * code binds.
 */
const reservedStepIds: ReadonlySet<string> = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "arguments",
  "eval",
  "undefined",
  "async",
  "of",
  "args",
  "params",
  "run",
  "result",
  "ctx",
  "thrown",
  "defineWorkflow",
  "v",
  "caughtError",
  "itemsOf",
  "sensitiveParam",
  "inbox",
  "state",
  "error",
  "item",
  "output",
  "constructor",
  "prototype",
]);

/** Whether `id` may name a step. */
export const isStepId = (id: string): boolean =>
  stepIdPattern.test(id) && !reservedStepIds.has(id);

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
  const type = own(step, "type");
  const paths = typeof type === "string" ? stepListPaths[type] : undefined;
  if (paths === undefined || !paths.includes(target.path)) {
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
  const type = own(step, "type");
  const paths = typeof type === "string" ? (stepListPaths[type] ?? []) : [];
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

/** A name an expression reads at its root: where it stands, and whether it is an object's shorthand key too (`{ ask }`). */
interface RootRead {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly shorthand: boolean;
}

const identifierChar = /[A-Za-z0-9_$]/u;
const identifierFirst = /[A-Za-z_$]/u;

/** The first character at or after `from` (`step` 1) or before it (`step` -1) that isn't white space. */
const nextSolid = (text: string, from: number, step: 1 | -1): string => {
  for (let index = from; index >= 0 && index < text.length; index += step) {
    const char = text.charAt(index);
    if (!/\s/u.test(char)) {
      return char;
    }
  }
  return "";
};

/** Where the number at `from` ends, its dots and digits past. */
const pastNumber = (expression: string, from: number): number => {
  let index = from;
  while (index < expression.length && /[\w.]/u.test(expression.charAt(index))) {
    index += 1;
  }
  return index;
};

/**
 * The name at `start` and whether it is read at the root: not a property
 * after `.`, nor a key of an object literal (`inBraces`: the innermost
 * bracket open is one).
 */
const readAt = (
  expression: string,
  start: number,
  inBraces: boolean
): RootRead & { root: boolean } => {
  let index = start;
  while (
    index < expression.length &&
    identifierChar.test(expression.charAt(index))
  ) {
    index += 1;
  }
  const before = nextSolid(expression, start - 1, -1);
  const after = nextSolid(expression, index, 1);
  const inObject = inBraces && (before === "{" || before === ",");
  return {
    name: expression.slice(start, index),
    start,
    end: index,
    shorthand: inObject && (after === "," || after === "}"),
    root: before !== "." && !(inObject && after === ":"),
  };
};

/**
 * The names `expression` reads at its root, as JavaScript reads it: never
 * a word in a string, a property after `.`, or an object literal's key.
 */
const rootReads = (expression: string): RootRead[] => {
  const reads: RootRead[] = [];
  // What each open bracket is: an object literal's `{`, or `(`, `[`, or a template's `${`.
  const open: string[] = [];
  let index = 0;
  const skipString = (quote: string) => {
    index += 1;
    while (index < expression.length) {
      const char = expression.charAt(index);
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (
        quote === "`" &&
        char === "$" &&
        expression.charAt(index + 1) === "{"
      ) {
        open.push("${");
        index += 2;
        return;
      }
      index += 1;
      if (char === quote) {
        return;
      }
    }
  };
  while (index < expression.length) {
    const char = expression.charAt(index);
    if (char === "'" || char === '"' || char === "`") {
      skipString(char);
      continue;
    }
    if (char === "{" || char === "(" || char === "[") {
      open.push(char);
      index += 1;
      continue;
    }
    if (char === "}" || char === ")" || char === "]") {
      const closed = open.pop();
      index += 1;
      if (closed === "${") {
        // Back in the template's words.
        index -= 1;
        skipString("`");
      }
      continue;
    }
    if (/\d/u.test(char)) {
      index = pastNumber(expression, index);
      continue;
    }
    if (!identifierFirst.test(char)) {
      index += 1;
      continue;
    }
    const read = readAt(expression, index, open.at(-1) === "{");
    index = read.end;
    if (read.root) {
      reads.push(read);
    }
  }
  return reads;
};

/** Whether an expression reads one of `ids` as a root name. */
const readsAny = (expression: string, ids: readonly string[]): boolean =>
  rootReads(expression).some(({ name }) => ids.includes(name));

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

/** Whether `value` holds an expression (`{ "$expr": … }`) that reads one of `ids`. */
const mentions = (value: unknown, ids: readonly string[]): boolean => {
  if (Array.isArray(value)) {
    return value.some((each) => mentions(each, ids));
  }
  if (!isRecord(value)) {
    return false;
  }
  const expression = own(value, "$expr");
  if (typeof expression === "string") {
    return readsAny(expression, ids);
  }
  return Object.values(value).some((each) => mentions(each, ids));
};

/** `step`'s own fields: without the steps it holds. */
const ownFields = (step: JsonRecord): JsonRecord => {
  const type = own(step, "type");
  const paths = typeof type === "string" ? (stepListPaths[type] ?? []) : [];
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

/**
 * What reads step `stepId`, or a step it holds, by an expression: the
 * IDs of those steps outside it, then `result` when the workflow's result
 * does. What would break if it were deleted.
 */
export const referencingSteps = (source: string, stepId: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepId);
  if (step === undefined) {
    return [];
  }
  const inside = stepsIn([step]);
  const ids = inside.flatMap((each) =>
    typeof each.id === "string" ? [each.id] : []
  );
  const gone = new Set(inside);
  const readers = allSteps(document)
    .filter((each) => !gone.has(each) && mentions(ownFields(each), ids))
    .flatMap((each) => (typeof each.id === "string" ? [each.id] : []));
  if (mentions(own(document, "result"), ids)) {
    readers.push("result");
  }
  return readers;
};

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
      const type = own(step, "type");
      const paths = typeof type === "string" ? (stepListPaths[type] ?? []) : [];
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

/** Where the step at `pointer` is: its list and index. */
export const placeOf = (pointer: string): InsertAt | undefined => {
  const slash = pointer.lastIndexOf("/");
  const index = pointer.slice(slash + 1);
  const listPointer = pointer.slice(0, slash);
  if (!indexPattern.test(index)) {
    return undefined;
  }
  if (listPointer === "/steps") {
    return { ...topSteps, index: Number(index) };
  }
  for (const path of ["catch/do", "then", "else", "try", "do"]) {
    if (listPointer.endsWith(`/${path}`)) {
      return {
        step: listPointer.slice(0, -path.length - 1),
        path,
        index: Number(index),
      };
    }
  }
  return undefined;
};

/** The pointer of the step `place` names. */
export const pointerAt = (place: InsertAt): string =>
  `${listPointerOf(place)}/${place.index}`;

/** What the action picker offers: a kind of step, or a call of a permission's member. */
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

/** The first alias `document` declares permissions of `kind` under. */
const firstAlias = (
  document: JsonRecord,
  kind: "decisions" | "events"
): string => {
  const permissions = own(document, "permissions");
  const held = isRecord(permissions) ? own(permissions, kind) : undefined;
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
 * workflow's model (`ai`), or a decision or an event source it declares;
 * none when it has what the step needs.
 */
export const lackFor = (
  source: string,
  choice: ActionChoice
): "ai" | "decisions" | "events" | null => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return null;
  }
  const permissions = own(document, "permissions");
  const held = (kind: string) =>
    isRecord(permissions) && own(permissions, kind) !== undefined;
  if (choice.kind === "generate" && !held("ai")) {
    return "ai";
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
 * The step `choice` makes in `source`'s workflow, to fill in on its panel:
 * a branch with both its ways, a loop with no steps, a catch with none.
 * Where the workflow declares a permission the step needs, the first.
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
  /** The permission's title, else its alias. */
  readonly holder: string;
  /** The action or function, as its path reads. */
  readonly member: string;
  /** The permission's contract or App, which the catalog matches. */
  readonly contract: string;
}

/**
 * What `source`'s workflow may call: each App function its permissions
 * list, and each action its steps already call of each connection.
 */
export const callableMembers = (source: string): CallableMember[] => {
  let document: JsonRecord;
  try {
    document = documentOf(source);
  } catch {
    return [];
  }
  const permissions = own(document, "permissions");
  if (!isRecord(permissions)) {
    return [];
  }
  const members: CallableMember[] = [];
  const connections = own(permissions, "connections");
  if (isRecord(connections)) {
    const steps = allSteps(document);
    for (const [alias, permission] of Object.entries(connections)) {
      const title =
        isRecord(permission) && typeof permission.title === "string"
          ? permission.title
          : alias;
      const contract =
        isRecord(permission) && typeof permission.contract === "string"
          ? permission.contract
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
  const apps = own(permissions, "apps");
  if (isRecord(apps)) {
    for (const [alias, permission] of Object.entries(apps)) {
      if (!isRecord(permission) || !isRecord(permission.functions)) {
        continue;
      }
      const title =
        typeof permission.title === "string" ? permission.title : alias;
      for (const [id, path] of Object.entries(permission.functions)) {
        members.push({
          choice: {
            kind: "app",
            alias,
            function: id,
            path: typeof path === "string" ? path : id,
          },
          holder: title,
          member: typeof path === "string" ? path : id,
          contract: typeof permission.app === "string" ? permission.app : "",
        });
      }
    }
  }
  return members;
};
