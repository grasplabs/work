import type { parseExpression } from "@grasp-os/runtime/check";
import { isRecord } from "@grasp-os/shared/json";
import {
  formatLimits,
  reservedStepIds,
  stepIdPattern,
  stepListPaths,
} from "@grasp-os/workflow-schema/format";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { numbered, recordName } from "./canvas/step-words.ts";
import type { Soul } from "./souls.ts";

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
    case "end": {
      return "finish";
    }
    case "value": {
      return "prepareData";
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

/**
 * The contract of the workflow's own model, which every release ships (core's
 * builtins/release-contracts.ts).
 */
export const modelContract = "grasp/model-step";

/**
 * The contract of a person's approval, which every release ships (core's
 * builtins/release-contracts.ts).
 */
export const approvalContract = "grasp/approval";

/**
 * The contract of replies to a run's own mail, which every release ships, and
 * the event it sends (core's builtins/release-contracts.ts).
 */
export const emailReplyContract = "grasp/email-reply";
export const emailReplyType = "grasp.email.reply";

/**
 * The contract of a run's own files, which every release ships (core's
 * builtins/release-contracts.ts).
 */
export const filesContract = "grasp/files";

/** The aliases `insertAction` gives the approval, the replies and the files it declares, numbered where taken. */
export const approvalAlias = "approval";
const repliesAlias = "replies";
const filesAlias = "runFiles";

/** Whether `binding` says its `contract` and nothing more, as `insertAction` declares one. */
const isBare = (binding: unknown, contract: string): boolean =>
  isRecord(binding) &&
  Object.keys(binding).length === 1 &&
  binding.contract === contract;

/** Whether `alias` is `base`, or `base` numbered. */
const isAliasOf = (alias: string, base: string): boolean =>
  alias.startsWith(base) && /^\d*$/u.test(alias.slice(base.length));

/** Every expression `value` holds. */
const expressionsIn = (value: unknown): string[] => {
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

/** Whether `expression` may read the reply address of `alias`: `inbox` with another's name is the one that can't. */
const readsInbox = (expression: string, alias: string): boolean =>
  [
    ...expression.matchAll(/\binbox\b(?:\s*(?:\?\s*)?\.\s*(?<name>[\w$]+))?/gu),
  ].some(({ groups }) => groups?.name === undefined || groups.name === alias);

/** Whether `step` calls through files binding `alias`, keeps a file in it or attaches files from it. */
const usesFiles = (step: JsonRecord, alias: string): boolean =>
  [step.files, step.into, step.from].includes(alias);

/**
 * Drops from `document` each declaration that was there for the steps in
 * `removed` alone, so a step added and deleted again leaves nothing to
 * approve at Publish: only one just as `insertAction` makes it, which says
 * nothing of its own. One nothing used before stays, as one with a title
 * or another name does: those are someone's own. An app's action, an App's
 * function and a Soul are dropped whatever they are called: each is there to
 * be called, and an admin would approve what no step calls any more.
 */
const dropLastUses = (
  document: JsonRecord,
  removed: readonly JsonRecord[]
): void => {
  const bindings = own(document, "bindings");
  if (!isRecord(bindings)) {
    return;
  }
  const { bindings: _bindings, ...rest } = document;
  const left = allSteps(document);
  const lost = (used: (step: JsonRecord) => boolean): boolean =>
    removed.some(used) && !left.some(used);
  if (
    isBare(bindings.model, modelContract) &&
    lost(({ type }) => type === "generate")
  ) {
    Reflect.deleteProperty(bindings, "model");
  }
  /** Drops the bare bindings of `kind` that `isLost`, and the kind with its last. */
  const drop = (
    kind: "decisions" | "events" | "files",
    base: string,
    contract: string,
    isLost: (alias: string) => boolean
  ): void => {
    const held = own(bindings, kind);
    if (!isRecord(held)) {
      return;
    }
    const gone = Object.keys(held).filter(
      (alias) =>
        isAliasOf(alias, base) && isBare(held[alias], contract) && isLost(alias)
    );
    for (const alias of gone) {
      Reflect.deleteProperty(held, alias);
    }
    if (gone.length > 0 && Object.keys(held).length === 0) {
      Reflect.deleteProperty(bindings, kind);
    }
  };
  drop("decisions", approvalAlias, approvalContract, (alias) =>
    lost(({ decision }) => decision === alias)
  );
  drop("files", filesAlias, filesContract, (alias) =>
    lost((step) => usesFiles(step, alias))
  );
  for (const [kind, key] of [
    ["connectors", "connection"],
    ["teammates", "teammate"],
  ] as const) {
    const held = own(bindings, kind);
    if (!isRecord(held)) {
      continue;
    }
    const gone = Object.keys(held).filter((alias) =>
      lost((step) => step[key] === alias)
    );
    for (const alias of gone) {
      Reflect.deleteProperty(held, alias);
    }
    if (gone.length > 0 && Object.keys(held).length === 0) {
      Reflect.deleteProperty(bindings, kind);
    }
  }
  const apps = own(bindings, "apps");
  if (isRecord(apps)) {
    for (const [alias, binding] of Object.entries(apps)) {
      const functions = isRecord(binding) ? binding.functions : undefined;
      if (!isRecord(functions)) {
        continue;
      }
      const gone = Object.keys(functions).filter((id) =>
        lost((step) => step.app === alias && step.function === id)
      );
      for (const id of gone) {
        Reflect.deleteProperty(functions, id);
      }
      if (gone.length > 0 && Object.keys(functions).length === 0) {
        Reflect.deleteProperty(apps, alias);
      }
    }
    if (Object.keys(apps).length === 0) {
      Reflect.deleteProperty(bindings, "apps");
    }
  }
  drop("events", repliesAlias, emailReplyContract, (alias) => {
    const reads = (value: unknown) =>
      expressionsIn(value).some((each) => readsInbox(each, alias));
    const waits = ({ events }: JsonRecord) => events === alias;
    return (
      (removed.some(waits) || reads(removed)) &&
      !(left.some(waits) || reads(rest))
    );
  });
  if (Object.keys(bindings).length === 0) {
    Reflect.deleteProperty(document, "bindings");
  }
};

/**
 * What the canvas opens the first path of choice `id` by: that path is the
 * choice's own step, which `id` opens as a whole. No step's ID, which holds
 * only letters and digits (as `START_ID`). What is asked of a delete takes it
 * for a step's ID: the path alone, its choice staying.
 */
export const firstPathOf = (id: string): string => `${id}/path`;

/** The step that what is open is of. */
export const stepIdIn = (open: string): string => open.replace(/\/path$/u, "");

/**
 * The next rule of the choice between named paths `step` is of, if any: alone
 * in the `else` of a branch with a named path, one too, and with no `if` of
 * its own (canvas-layout.ts `choiceOf`).
 */
const nextRuleOf = (step: JsonRecord): JsonRecord | undefined => {
  const no = own(step, "else");
  const next: unknown = Array.isArray(no) ? no[0] : undefined;
  return step.type === "if" &&
    step.case !== undefined &&
    Array.isArray(no) &&
    no.length === 1 &&
    isRecord(next) &&
    next.type === "if" &&
    next.case !== undefined &&
    next.if === undefined
    ? next
    : undefined;
};

/** Whether a named path comes after the one `step` is the rule of. */
export const hasNextPath = (step: Readonly<JsonRecord>): boolean =>
  nextRuleOf(step) !== undefined;

/** Whether step `id` is a later rule of a choice between named paths, drawn on its path's row. */
export const isLaterRule = (document: JsonRecord, id: unknown): boolean =>
  allSteps(document).some((step) => {
    const next = nextRuleOf(step);
    return next !== undefined && next.id === id;
  });

/** The steps that go as what `open` opens of `step` is deleted: it and all it holds; of a path of a choice, its own alone, as the paths after it stay. */
const goingWith = (
  document: JsonRecord,
  step: JsonRecord,
  open: unknown = step.id
): JsonRecord[] =>
  open !== step.id || isLaterRule(document, step.id)
    ? stepsIn([{ ...step, else: [] }]).map((each) =>
        each.id === step.id ? step : each
      )
    : stepsIn([step]);

/**
 * `source` without the step at `pointer`, the steps it holds, and what was
 * declared for them alone (`dropLastUses`). A later rule of a choice goes with
 * its own path: the paths after it take its place.
 */
export const deleteStep = (source: string, pointer: string): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const removed = goingWith(document, step);
  const stays: unknown = isLaterRule(document, step.id)
    ? own(step, "else")
    : undefined;
  list.splice(
    index,
    1,
    ...(Array.isArray(stays) ? stays.filter((each) => isRecord(each)) : [])
  );
  dropLastUses(document, removed);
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

/**
 * `expression` as the format's parser reads it, with the nodes that stood
 * in parentheses; none where it doesn't parse, or before the parser loaded.
 */
export const parsedExpression = (
  expression: string
): { node: ExpressionNode; parenthesized: ReadonlySet<object> } | undefined => {
  const parsed = parse?.(expression, "js");
  return parsed?.ok === true && isExpressionNode(parsed.node)
    ? { node: parsed.node, parenthesized: parsed.parenthesized }
    : undefined;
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

/** What a node says apart from where it stands and how it is written. */
const shapeOfNode = (node: ExpressionNode): string =>
  JSON.stringify(node, (key, value: unknown): unknown => {
    if (key === "operator" && (value === "===" || value === "!==")) {
      return value.slice(0, 2);
    }
    // Where it stands and how it is written: left out.
    const placed = ["start", "end", "raw", "range"].includes(key);
    return placed ? undefined : value;
  });

const shapes = new Map<string, string | undefined>();

/**
 * What tells whether two expressions say the same: alike however they are
 * spaced, quoted or put in parentheses, `===` read as `==`. None where it
 * doesn't parse, or before the parser loaded.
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
      parsed === undefined ? undefined : shapeOfNode(parsed.node)
    );
  }
  return shapes.get(expression);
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
 * What reads the step `open` opens, or a step it holds, by an expression: the
 * IDs of those steps outside it, then `workflowResult` when the
 * workflow's result does. What would break if it were deleted.
 */
export const referencingSteps = (source: string, open: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepIdIn(open));
  if (step === undefined) {
    return [];
  }
  const inside = goingWith(document, step, open);
  const ids = new Set(
    inside.flatMap((each) => (typeof each.id === "string" ? [each.id] : []))
  );
  return readersWhere(document, ({ name }) => ids.has(name), new Set(inside));
};

/**
 * The steps that give the run's own reply address of event binding
 * `alias` to what they call: whose mail a wait on it hears replies to.
 */
export const replyAddressSteps = (
  document: JsonRecord,
  alias: string
): JsonRecord[] =>
  parse === undefined
    ? []
    : allSteps(document).filter(
        (step) =>
          step.type === "call" &&
          mentions(
            ownFields(step),
            ({ name, member }) => name === "inbox" && member === alias
          )
      );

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
    const [step, ...more] = allSteps(document).filter(
      (each) => each.id === stepIdIn(id)
    );
    if (step === undefined || more.length > 0) {
      throw new StepEditError("The step is missing or ambiguous.");
    }
    if (id === step.id) {
      return step;
    }
    // A choice's first path: those after it are no part of it.
    const { else: _else, ...path } = step;
    return path;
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
  if (
    id !== null &&
    (fields === undefined ||
      fields.some((key) => key === "returns" || key === "value"))
  ) {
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

/** `value` with each of its expressions as `change` writes it. */
const withExpressions = (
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

/** The error label a step that stops the run stops it with. */
const raisedCode = (step: JsonRecord): string | undefined => {
  const error = step.type === "raise" ? step.error : undefined;
  return isRecord(error) && typeof error.code === "string"
    ? error.code
    : undefined;
};

/** Every error label `document` has: those its steps stop with, and those a catch waits for, which a new one must not land in. */
const errorCodesOf = (document: JsonRecord): Set<string> =>
  new Set(
    allSteps(document).flatMap((step) => {
      const caught = isRecord(step.catch) ? step.catch.code : undefined;
      return [raisedCode(step), caught].filter(
        (code): code is string => typeof code === "string"
      );
    })
  );

/** An error label from `base` that is none of `taken`: `base`, else numbered, as the format has each step stop with its own. */
const newErrorCode = (base: string, taken: ReadonlySet<string>): string => {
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
const freshCodes = (copy: JsonRecord, taken: Set<string>): void => {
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

/**
 * `source` with a copy of the step at `pointer` right after it: every
 * step of the copy given a fresh ID, and the copy's own expressions read
 * its own steps by their new IDs; a step of it that stops the run, a label
 * of its own (`freshCodes`); and each that has a title, the next of that name
 * no step has, so the two are told apart wherever they are moved.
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
  const names = new Set(allSteps(document).map(recordName));
  for (const each of stepsIn([copy])) {
    const { title } = each;
    if (typeof title === "string" && title.trim() !== "") {
      // A copy of "Review 2" is "Review 3", where "Review" is a step's name.
      const stem = title.replace(/ \d+$/u, "");
      const name = numbered(
        // Room for the number, however long a title is.
        (names.has(stem) ? stem : title).slice(0, formatLimits.titleLength - 5),
        names
      );
      names.add(name);
      each.title = name;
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
  freshCodes(copy, errorCodesOf(document));
  const fresh = withExpressions(renameIds(copy), (expression) =>
    renamedIn(expression, renamed)
  );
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
  fields: Readonly<Partial<Record<"args" | "result" | "returns", unknown>>>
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

/** `open` and the IDs of the other steps that go as what it opens is deleted; none once that is gone. */
export const stepIdsWithin = (source: string, open: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepIdIn(open));
  return step === undefined
    ? []
    : [
        open,
        ...goingWith(document, step, open).flatMap((each) =>
          typeof each.id === "string" && each.id !== step.id ? [each.id] : []
        ),
      ];
};

/** What a step does with the run's own files. */
export type FileAction = "read" | "write" | "list" | "delete";

/** What the action picker offers: a kind of step, or a call: of a binding's member, of the run's files, or of an action, a function or a Soul the workflow doesn't bind yet. */
export type ActionChoice =
  | {
      readonly kind:
        | "generate"
        | "recall"
        | "if"
        | "forEach"
        | "try"
        | "decide"
        | "wait"
        | "waitForEvent"
        | "end"
        | "value"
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
    }
  | {
      readonly kind: "files";
      readonly action: FileAction;
      /** What its step is called. */
      readonly called: string;
    }
  | {
      /** An app's action, by the contract core made of it (`prepareAction`). */
      readonly kind: "action";
      readonly contract: string;
      /** What core calls the binding. */
      readonly title: string;
      readonly action: string;
      readonly called: string;
      /** It answers a file, which the run then keeps. */
      readonly answersFile: boolean;
    }
  | {
      /** A function of a Grasp App. */
      readonly kind: "function";
      readonly app: string;
      /** The App's own title. */
      readonly title: string;
      readonly function: string;
      readonly path: string;
      readonly called: string;
    }
  | {
      /** A draft of a Soul's. */
      readonly kind: "teammate";
      readonly teammate: Pick<Soul, "teammateId" | "name">;
      readonly called: string;
    };

/** A call of what the workflow may not bind yet: its binding and its step are made together (`insertAction`). */
type NewCall = ActionChoice & {
  kind: "files" | "action" | "function" | "teammate";
};

/** The first alias `document` binds of `kind`. */
const firstAlias = (document: JsonRecord, kind: "decisions"): string => {
  const bindings = own(document, "bindings");
  const held = isRecord(bindings) ? own(bindings, kind) : undefined;
  return isRecord(held) ? (Object.keys(held)[0] ?? "") : "";
};

/** An event a wait may take: the binding it comes through, and its type. */
export interface EventChoice {
  readonly alias: string;
  readonly type: string;
  /** What the binding is called: its title, else its alias. */
  readonly holder: string;
  /** A reply to the run's own mail. */
  readonly reply: boolean;
}

/**
 * The events the draft is known to take: replies to the run's own mail
 * through each binding of that contract, and the types its steps already
 * wait for through any other. Never a type nothing says a binding admits.
 */
export const eventChoices = (document: JsonRecord): EventChoice[] => {
  const bindings = own(document, "bindings");
  const events = isRecord(bindings) ? own(bindings, "events") : undefined;
  if (!isRecord(events)) {
    return [];
  }
  const waits = allSteps(document).filter(
    (step) => step.type === "waitForEvent"
  );
  return Object.entries(events).flatMap(([alias, binding]) => {
    const reply = isRecord(binding) && binding.contract === emailReplyContract;
    const holder =
      isRecord(binding) && typeof binding.title === "string"
        ? binding.title
        : alias;
    const types = reply
      ? [emailReplyType]
      : waits
          .filter((step) => step.events === alias)
          .flatMap((step): unknown[] =>
            Array.isArray(step.eventType) ? step.eventType : [step.eventType]
          )
          .filter(
            (type): type is string => typeof type === "string" && type !== ""
          );
    return [...new Set(types)].map((type) => ({ alias, type, holder, reply }));
  });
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
  // A binding no step waits on says nothing of the types it admits.
  if (choice.kind === "waitForEvent" && eventChoices(document).length === 0) {
    return "events";
  }
  return null;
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

/** Every alias `document` binds, of any kind, and those that name the workflow's model and the Brain without one. */
const aliasesTaken = (document: JsonRecord): Set<string> => {
  const bindings = own(document, "bindings");
  return new Set([
    "ai",
    "brain",
    ...Object.values(isRecord(bindings) ? bindings : {}).flatMap((group) =>
      isRecord(group) ? Object.keys(group) : []
    ),
  ]);
};

/** The bindings of `kind` in `document`, made where there are none. */
const bindingsOf = (
  document: JsonRecord,
  kind: "connectors" | "files" | "apps" | "teammates"
): JsonRecord => {
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  document.bindings = bindings;
  const held = isRecord(bindings[kind]) ? bindings[kind] : {};
  bindings[kind] = held;
  return held;
};

/** The files binding of `document`, the first it has, else one declared now. */
const boundFiles = (document: JsonRecord): string => {
  const taken = aliasesTaken(document);
  const held = bindingsOf(document, "files");
  const [first] = Object.keys(held);
  if (first !== undefined) {
    return first;
  }
  const alias = newStepId(filesAlias, taken);
  held[alias] = { contract: filesContract };
  return alias;
};

/** What `document` calls `soul`, declared now where it isn't yet. */
const boundSoul = (
  document: JsonRecord,
  { teammateId, name }: Pick<Soul, "teammateId" | "name">
): string => {
  const taken = aliasesTaken(document);
  const held = bindingsOf(document, "teammates");
  const known = Object.keys(held).find((each) => {
    const binding = held[each];
    return isRecord(binding) && binding.teammate === teammateId;
  });
  if (known !== undefined) {
    return known;
  }
  const alias = newStepId(name, taken);
  held[alias] = { teammate: teammateId };
  return alias;
};

/**
 * A call of `choice`, its binding declared in `document` unless it has it
 * already: an action by its contract, a function by its App, a draft by its
 * Soul. A declaration asks for access and gives none: an admin approves it,
 * but a Soul's, which any colleague may give work.
 */
const bindCall = (document: JsonRecord, choice: NewCall): NewStep => {
  const title = choice.called.slice(0, formatLimits.titleLength);
  if (choice.kind === "files") {
    return {
      type: "call",
      title,
      files: boundFiles(document),
      action: choice.action,
      args: {},
    };
  }
  if (choice.kind === "teammate") {
    return {
      type: "call",
      title,
      teammate: boundSoul(document, choice.teammate),
      action: "draft",
      args: {},
    };
  }
  const taken = aliasesTaken(document);
  if (choice.kind === "action") {
    const held = bindingsOf(document, "connectors");
    let alias = Object.keys(held).find((each) => {
      const binding = held[each];
      return isRecord(binding) && binding.contract === choice.contract;
    });
    if (alias === undefined) {
      alias = newStepId(choice.title, taken);
      held[alias] = { contract: choice.contract, title: choice.title };
    }
    return {
      type: "call",
      title,
      connection: alias,
      action: choice.action,
      ...(choice.answersFile ? { into: boundFiles(document) } : {}),
      args: {},
    };
  }
  const held = bindingsOf(document, "apps");
  let alias = Object.keys(held).find((each) => {
    const binding = held[each];
    return isRecord(binding) && binding.app === choice.app;
  });
  alias ??= newStepId(choice.title, taken);
  const was = held[alias];
  const binding: JsonRecord = isRecord(was) ? was : { app: choice.app };
  held[alias] = {
    ...binding,
    functions: {
      ...(isRecord(binding.functions) ? binding.functions : {}),
      [choice.function]: choice.path,
    },
  };
  return {
    type: "call",
    title,
    app: alias,
    function: choice.function,
    args: {},
  };
};

/** `source` with step `id` asking `soul` instead; the one it asked goes with its last step. */
export const askSoul = (
  source: string,
  id: string,
  soul: Pick<Soul, "teammateId" | "name">
): string => {
  const document = documentOf(source);
  const step = stepWithId(document, id);
  if (step?.teammate === undefined) {
    throw new StepEditError("The step no longer asks a Soul.");
  }
  const was = { ...step };
  step.teammate = boundSoul(document, soul);
  dropLastUses(document, [was]);
  return sourceOf(document);
};

/** The ID of the Soul step `step` of `document` asks, where it asks one it declares. */
export const soulAsked = (
  step: Readonly<JsonRecord>,
  document: Readonly<JsonRecord>
): string | undefined => {
  const { bindings } = document;
  const held = isRecord(bindings) ? bindings.teammates : undefined;
  const binding =
    isRecord(held) && typeof step.teammate === "string"
      ? own(held, step.teammate)
      : undefined;
  return isRecord(binding) && typeof binding.teammate === "string"
    ? binding.teammate
    : undefined;
};

/** Whether `value` is details by name, no expression in their place. */
const isDetails = (value: unknown): boolean =>
  isRecord(value) && own(value, "$expr") === undefined;

/** Whether `args` attach a file of the run, as an action that takes files is given each (`{ file: <its ID> }`). */
const attachesFiles = (args: unknown): boolean => {
  const held = isRecord(args) ? own(args, "attachments") : undefined;
  return (
    Array.isArray(held) &&
    held.length > 0 &&
    held.every(
      (each) =>
        isRecord(each) && Object.keys(each).length === 1 && "file" in each
    )
  );
};

/**
 * `source` with step `id`'s call given the run's files to attach from once
 * it attaches one, declared where the workflow hasn't, and none once it
 * attaches none. Nothing else of it changes.
 */
export const withAttachedFiles = (source: string, id: string): string => {
  const document = documentOf(source);
  const step = stepWithId(document, id);
  if (step?.type !== "call" || step.connection === undefined) {
    return source;
  }
  const { args } = step;
  if (step.from === undefined && attachesFiles(args)) {
    step.from = boundFiles(document);
    return sourceOf(document);
  }
  const held = isRecord(args) ? own(args, "attachments") : undefined;
  const none =
    (args === undefined || isDetails(args)) &&
    (held === undefined || (Array.isArray(held) && held.length === 0));
  if (step.from === undefined || !none) {
    return source;
  }
  const was = { ...step };
  Reflect.deleteProperty(step, "from");
  dropLastUses(document, [was]);
  return sourceOf(document);
};

/**
 * The step `choice` makes in `source`'s workflow, to fill in on its panel:
 * a branch with both its ways, a loop with no steps, a catch with none.
 * Where the workflow binds what the step needs, the first. Its words are in
 * the builder's language, and the draft's own from then on.
 */
export const stepFor = (
  source: string,
  choice: Exclude<ActionChoice, NewCall>,
  i18n: I18n
): NewStep => {
  const document = documentOf(source);
  switch (choice.kind) {
    case "recall": {
      return {
        type: "call",
        brain: "brain",
        action: "recall",
        args: { question: "", budget: { tokens: 1500 } },
      };
    }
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
        prompt: i18n._(msg`Can this go ahead?`),
        input: {},
        timeout: "1 day",
      };
    }
    case "wait": {
      return { type: "wait", for: "1 hour" };
    }
    case "waitForEvent": {
      const choices = eventChoices(document);
      const event = choices.find(({ reply }) => reply) ?? choices[0];
      return {
        type: "waitForEvent",
        events: event?.alias ?? "",
        eventType: event?.type ?? emailReplyType,
        timeout: "1 day",
      };
    }
    case "end": {
      // What it gives back is what the workflow says it does (early-ends.ts).
      return { type: "end" };
    }
    case "value": {
      return { type: "value", value: {} };
    }
    case "raise": {
      return {
        type: "raise",
        // The workflow's own namespace: never one of the platform's (`workflow.*`).
        error: {
          code: newErrorCode("run.stopped", errorCodesOf(document)),
          message: i18n._(msg`The run stopped here.`),
        },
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

/** Prepare a draft declaration, never an approval, together with the step that needs it. */
export const insertAction = (
  source: string,
  target: InsertAt,
  choice: ActionChoice,
  i18n: I18n
): Inserted => {
  const lack = lackFor(source, choice);
  const document = documentOf(source);
  const bindings = isRecord(document.bindings) ? document.bindings : {};
  if (lack !== null) {
    const taken = aliasesTaken(document);
    if (lack === "model") {
      bindings.model = { contract: modelContract };
    } else if (lack === "decisions") {
      bindings.decisions = {
        [newStepId(approvalAlias, taken)]: { contract: approvalContract },
      };
    } else {
      bindings.events = {
        ...(isRecord(bindings.events) ? bindings.events : {}),
        [newStepId(repliesAlias, taken)]: { contract: emailReplyContract },
      };
    }
    document.bindings = bindings;
  }
  // A call's binding and its step are one edit, so neither is there alone.
  const step =
    choice.kind === "files" ||
    choice.kind === "action" ||
    choice.kind === "function" ||
    choice.kind === "teammate"
      ? bindCall(document, choice)
      : stepFor(sourceOf(document), choice, i18n);
  return insertStep(sourceOf(document), target, step);
};

/** The side of another step a moved one goes to, right beside it. */
export type MoveSide = "before" | "after";

/** Where a step moves from and to in their one list; refused where they are no longer in one. */
const movedIn = (
  document: JsonRecord,
  id: string,
  beside: string,
  side?: MoveSide
) => {
  const source = sourceOf(document);
  const from = stepAt(document, pointerOf(source, id));
  const to = stepAt(document, pointerOf(source, beside));
  if (from.list !== to.list) {
    throw new StepEditError("The steps have moved to separate branches.");
  }
  const earlier = to.index < from.index;
  const usual: MoveSide = earlier ? "before" : "after";
  // Its place once it is out of the list, which moves up those after it.
  const index =
    (earlier ? to.index : to.index - 1) + ((side ?? usual) === "after" ? 1 : 0);
  return { from, to: { ...to, index }, side: usual };
};

/** The side of `beside` that step `id` goes to when it takes its place in `source`: past it, from where it stands. */
export const sideOf = (source: string, id: string, beside: string): MoveSide =>
  movedIn(documentOf(source), id, beside).side;

/** A step that reads another's result, by their IDs: it runs after it. */
export interface RunsAfter {
  readonly reader: string;
  readonly read: string;
}

/**
 * What keeps step `id` from moving to where `beside` is: of the steps it
 * would pass, one it reads, or that reads it, themselves or by a step they
 * hold. What a step in a branch, a loop or a try gives is read in there
 * alone (the check's `workflow.unreadable`), so none outside reads it. Every
 * other move only changes the order they run in.
 */
export const keptInOrder = (
  source: string,
  id: string,
  beside: string,
  side?: MoveSide
): RunsAfter | undefined => {
  const { from, to } = movedIn(documentOf(source), id, beside, side);
  const earlier = to.index < from.index;
  const passed = from.list
    .slice(
      Math.min(from.index + 1, to.index),
      Math.max(from.index, to.index + 1)
    )
    .filter((step) => isRecord(step));
  for (const step of passed) {
    const [first, then] = earlier ? [step, from.step] : [from.step, step];
    const reader = stepsIn([then]).find((each) =>
      mentions(ownFields(each), ({ name }) => name === first.id)
    );
    if (reader !== undefined) {
      return { reader: String(reader.id), read: String(first.id) };
    }
  }
  return undefined;
};

/** Move a whole step, including its branches, inside its own list, to the place of `beside` or right on the given `side` of it; refused where it would run before what it reads (`keptInOrder`). */
export const moveStep = (
  source: string,
  id: string,
  beside: string,
  side?: MoveSide
): string => {
  if (keptInOrder(source, id, beside, side) !== undefined) {
    throw new StepEditError("A step would run before one it reads.");
  }
  const document = documentOf(source);
  const { from, to } = movedIn(document, id, beside, side);
  if (to.index === from.index) {
    return source;
  }
  from.list.splice(from.index, 1);
  from.list.splice(to.index, 0, from.step);
  return sourceOf(document);
};

/** The rules of the choice between named paths that `step` opens, in the order a run asks them: itself, then each later one. */
const rulesFrom = (step: JsonRecord): JsonRecord[] => {
  const next = nextRuleOf(step);
  return next === undefined ? [step] : [step, ...rulesFrom(next)];
};

/**
 * `source` with a new path right before the Otherwise of the choice step `id`
 * opens, and the ID of its rule. No run takes it until its builder gives it a
 * rule, so every run goes as it did. A branch between Yes and No becomes a
 * choice between named paths: its Yes the first, its No the Otherwise, under
 * the name it had.
 */
export const addPath = (
  source: string,
  id: string,
  i18n: I18n
): { source: string; id: string } => {
  const document = documentOf(source);
  const { step } = stepAt(document, pointerOf(source, id));
  if (step.type !== "if") {
    throw new StepEditError(`${id} has no paths.`);
  }
  if (step.case === undefined) {
    // With no title it would be called as its first path is.
    step.title = recordName(step);
    step.case = i18n._(msg`Yes`);
  }
  const rules = rulesFrom(step);
  const last = rules.at(-1) ?? step;
  const path = i18n._(
    msg({ message: "Path", context: "one of the ways a workflow may go" })
  );
  const names = new Set([
    ...allSteps(document).flatMap((each) =>
      typeof each.case === "string"
        ? [recordName(each), each.case]
        : [recordName(each)]
    ),
    // Numbered by its place: after two paths comes Path 3, whatever they are called.
    ...rules.slice(1).map((_rule, index) => `${path} ${String(index + 2)}`),
  ]);
  const made = newStepId("path", stepIdsOf(document));
  last.else = [
    {
      id: made,
      type: "if",
      case: numbered(path, names),
      condition: { $expr: "false" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: own(last, "else") ?? [],
    },
  ];
  return { source: sourceOf(document), id: made };
};

/** The path of rule `step` under the ID, the title and the `if` of `holder`. */
const heldAs = (step: JsonRecord, holder: JsonRecord): JsonRecord => {
  const { id: _id, title: _title, if: _if, ...path } = step;
  const { id, title, if: guard } = holder;
  return { id, title, if: guard, ...path };
};

/**
 * `source` with path `from` of the choice step `id` opens moved to be path
 * `to`, both counted from 0 without the Otherwise, which stays last. A path
 * goes with its name, its rule and its steps. The choice's own ID, title and
 * `if` stay on its first rule, so a path that becomes the first trades them
 * with the one that was.
 */
export const movePath = (
  source: string,
  id: string,
  from: number,
  to: number
): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointerOf(source, id));
  if (step.case === undefined || isLaterRule(document, id)) {
    throw new StepEditError(`${id} opens no choice between named paths.`);
  }
  const rules = rulesFrom(step);
  const moved = rules[from];
  if (moved === undefined || rules[to] === undefined) {
    throw new StepEditError("The paths changed since they were shown.");
  }
  if (from === to) {
    return source;
  }
  const order = rules.toSpliced(from, 1).toSpliced(to, 0, moved);
  const [first = step] = order;
  let no = own(rules.at(-1) ?? step, "else");
  let opens = step;
  for (const rule of order.toReversed()) {
    let path = rule;
    if (rule === first) {
      path = heldAs(rule, step);
    } else if (rule === step) {
      path = heldAs(rule, first);
    }
    opens = { ...path, else: no };
    no = [opens];
  }
  list[index] = opens;
  return sourceOf(document);
};

/**
 * `source` without the first path of the choice step `id` opens, its steps and
 * what was declared for them alone. The path after it becomes the first, under
 * the choice's own ID, title and `if`; the others and the Otherwise stay.
 * Refused where no path comes after it: a choice keeps one.
 */
export const deleteFirstPath = (source: string, id: string): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointerOf(source, id));
  const next = nextRuleOf(step);
  if (next === undefined || isLaterRule(document, id)) {
    throw new StepEditError(`${id} opens no choice between several paths.`);
  }
  const removed = goingWith(document, step, firstPathOf(id));
  list[index] = heldAs(next, step);
  dropLastUses(document, removed);
  return sourceOf(document);
};

/** Whether a run always ends at `step`: a Stop or an early finish with no rule of its own, or a branch each way of which comes to one. */
const alwaysStops = (step: JsonRecord): boolean => {
  if (own(step, "if") !== undefined) {
    return false;
  }
  return (
    step.type === "raise" ||
    step.type === "end" ||
    (step.type === "if" &&
      (["then", "else"] as const).every((way) => {
        const list = own(step, way);
        return (
          Array.isArray(list) &&
          list.some((each) => isRecord(each) && alwaysStops(each))
        );
      }))
  );
};

/** Whether no run of `document` comes to its End: one of its own steps always ends it before. */
export const endsBefore = (document: JsonRecord): boolean => {
  const steps = own(document, "steps");
  return (
    Array.isArray(steps) &&
    steps.some((each) => isRecord(each) && alwaysStops(each))
  );
};

/**
 * The steps of `document` that never run, those they hold too, by ID, each
 * with the step before it in its list that always stops the run. What
 * follows a try whose steps stop still runs: that is what it is for.
 */
export const neverRuns = (
  document: JsonRecord
): ReadonlyMap<string, Readonly<JsonRecord>> => {
  const never = new Map<string, Readonly<JsonRecord>>();
  const go = (list: readonly unknown[]): void => {
    let stop: JsonRecord | undefined;
    for (const step of list.filter((each) => isRecord(each))) {
      if (stop !== undefined) {
        for (const each of stepsIn([step])) {
          never.set(String(each.id), stop);
        }
        continue;
      }
      for (const inner of listsIn(step)) {
        go(inner);
      }
      stop = alwaysStops(step) ? step : undefined;
    }
  };
  const steps = own(document, "steps");
  go(Array.isArray(steps) ? steps : []);
  return never;
};

/** What always stops the run (a Stop, or a branch each way of which does) that `after` leaves a step behind which `before` didn't, if it does. */
export const strandedBy = (
  before: string,
  after: string
): Readonly<JsonRecord> | undefined => {
  const already = neverRuns(documentOf(before));
  return [...neverRuns(documentOf(after))].find(
    ([id]) => !already.has(id)
  )?.[1];
};

/** What a rule may ask of a person's answer. */
const answers = ["approved", "declined", "unanswered", "answered"] as const;

export type Answer = (typeof answers)[number];

/** A person's answer, read only once it is known to have come. */
const answering =
  (not: string, said: string) =>
  (id: string, link: string): string[] => {
    const yes = `${not}${id}.approved`;
    const exact = `${id}.approved === ${said}`;
    return [
      `${id}${link}timedOut === false && ${yes}`,
      ...[yes, exact].flatMap((answer) => [
        `!${id}.timedOut && ${answer}`,
        `${id}.timedOut === false && ${answer}`,
      ]),
      exact,
      `${id}${link}approved === ${said}`,
      // Alone, `!` also holds for an answer that never came: not declined.
      ...(not === "" ? [yes, `${id}${link}approved`] : []),
    ];
  };

/**
 * Each way a rule asks what came of step `id`, the one this page writes
 * first; `link` reads a step its own condition may skip (`?.`).
 */
export const answerWays: Record<
  Answer,
  (id: string, link: string) => string[]
> = {
  approved: answering("", "true"),
  declined: answering("!", "false"),
  unanswered: (id, link) => [
    `${id}${link}timedOut`,
    `${id}.timedOut`,
    `${id}${link}timedOut === true`,
    `${id}.timedOut === true`,
  ],
  answered: (id, link) => [
    `${id}${link}timedOut === false`,
    `${id}.timedOut === false`,
    `!${id}.timedOut`,
  ],
};

/** That what came of `step`, which asks for approval, is `answer`. */
const answerText = (step: JsonRecord, answer: Answer): string => {
  // A step its own condition skips is null, and approves nothing.
  const link = step.if === undefined ? "." : "?.";
  const [text = ""] = answerWays[answer](String(step.id), link);
  return text;
};

/** That `step`, which asks for approval, was approved in time. */
const approvedText = (step: JsonRecord): string => answerText(step, "approved");

/** A branch called `title` on no answer to `step` in time: Yes where none came, No for what `declined` does. */
const noReplyBranch = (
  document: JsonRecord,
  step: JsonRecord,
  title: string,
  declined: readonly unknown[]
): JsonRecord => ({
  id: newStepId("noReply", stepIdsOf(document)),
  type: "if",
  title,
  condition: { $expr: answerText(step, "unanswered") },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: [...declined],
});

/**
 * `source` with a branch called `title` right after the step with ID `id`,
 * which asks for approval: Yes once it was approved in time, No for a
 * refusal or no answer. Plain steps of the draft, both ways empty: what
 * follows still runs either way, until its builder moves it into one. With
 * `noReply`, its No holds a branch of that title, which tells no answer
 * from a refusal.
 */
export const branchOnAnswer = (
  source: string,
  id: string,
  title: string,
  noReply?: string
): Inserted => {
  const document = documentOf(source);
  const pointer = pointerOf(source, id);
  const { list, index, step } = stepAt(document, pointer);
  if (step.type !== "decide") {
    throw new StepEditError(`${id} asks nobody.`);
  }
  const made = newStepId("approved", stepIdsOf(document));
  list.splice(index + 1, 0, {
    id: made,
    type: "if",
    title,
    condition: { $expr: approvedText(step) },
    // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
    then: [],
    else:
      noReply === undefined ? [] : [noReplyBranch(document, step, noReply, [])],
  });
  return {
    source: sourceOf(document),
    id: made,
    pointer: `${pointer.slice(0, pointer.lastIndexOf("/"))}/${index + 1}`,
  };
};

/** What a builder saw before moving steps: which follow, and where they would go. */
export interface Seen {
  readonly steps: readonly string[];
  /** The step they follow, as far as it decides when they would run. */
  readonly target: string;
}

/** What runs right after a step, and what keeps it there. */
export interface Following {
  /** The steps after it in its own list, by ID, in order. */
  readonly steps: readonly {
    readonly id: string;
    readonly title: string | undefined;
    /** Whether it never runs on a yes and without one alike: by its own rule, or as what runs before it ended the run for one of them. */
    readonly ruled: boolean;
  }[];
  /** Whether a branch that reads whether it was approved follows, here or past what holds it: one on the comment, or on whether anyone answered, isn't one. */
  readonly branched: boolean;
  /** Whether steps past the branches and loops that hold it run on a yes and without one alike. */
  readonly goesOn: boolean;
  /** The branch on a yes right after a step that asks for approval, by ID, if one is there: what follows goes under it, never it under another. */
  readonly into: string | undefined;
  /** Whether what follows, past `into`, may go under Yes: all of it runs whatever the result says, and nothing outside reads it. */
  readonly movable: boolean;
  /** What reads their results from outside them, by ID, or `workflowResult`: they can't move under a way, which may not run. */
  readonly readers: readonly string[];
  /** The calls that change something and that no answer to a step that asks for approval holds back, by ID (`unheldOf`): none for any other step. */
  readonly unheld: readonly string[];
  readonly seen: Seen;
}

/** What may come of asking for approval: a yes, a no, or nobody in time. */
type Outcome = "yes" | "no" | "unanswered";

const everyOutcome: readonly Outcome[] = ["yes", "no", "unanswered"];

const outcomesOf: Record<Answer, readonly Outcome[]> = {
  approved: ["yes"],
  declined: ["no"],
  unanswered: ["unanswered"],
  answered: ["yes", "no"],
};

/** The outcomes of step `id` that `text` holds for, where it is one of the ways one is asked for; none where it says anything else. */
const askedFor = (text: string, id: string): readonly Outcome[] | undefined => {
  const shape = expressionShape(text);
  const answer = answers.find((each) =>
    [".", "?."]
      .flatMap((link) => answerWays[each](id, link))
      .some((way) => expressionShape(way) === shape)
  );
  return answer === undefined ? undefined : outcomesOf[answer];
};

/** The parts of `text` that must all hold: itself, where it joins none with "and". */
const partsOf = (text: string): string[] => {
  const node = parsedExpression(text)?.node;
  return node?.type === "LogicalExpression" &&
    node.operator === "&&" &&
    isExpressionNode(node.left) &&
    isExpressionNode(node.right)
    ? [node.left, node.right].flatMap(({ start, end }) =>
        partsOf(text.slice(start, end))
      )
    : [text];
};

/**
 * Of `from`, the outcomes of step `id` after which `condition` may come out
 * as `holds`. Only the ways a rule asks for an answer tell them apart, alone
 * or as one of the things that must all hold: with anything else, such as a
 * comment, either may happen after each.
 */
const mayBe = (
  condition: unknown,
  holds: boolean,
  id: string,
  from: readonly Outcome[]
): readonly Outcome[] => {
  if (condition === undefined) {
    return holds ? from : [];
  }
  const text =
    isRecord(condition) && typeof condition.$expr === "string"
      ? condition.$expr
      : "";
  const asked = askedFor(text, id);
  if (asked !== undefined) {
    return from.filter((outcome) => asked.includes(outcome) === holds);
  }
  return holds
    ? from.filter((outcome) =>
        partsOf(text).every(
          (part) => askedFor(part, id)?.includes(outcome) !== false
        )
      )
    : from;
};

/** An outcome ended by a Stop, with its error code where known. */
interface Raised {
  readonly outcome: Outcome;
  readonly code: string | undefined;
}

/** What comes of a list of steps: those that may run on a yes and without one alike, the calls among them and in what they hold, the outcomes it may (and surely may) be left with, and those a Stop ends it for, which a Try around it may catch. */
interface Walked {
  readonly loose: ReadonlySet<JsonRecord>;
  readonly calls: readonly JsonRecord[];
  readonly left: readonly Outcome[];
  readonly sure: readonly Outcome[];
  readonly stopped: readonly Raised[];
  readonly sureStopped: readonly Raised[];
}

/** The outcomes in any of `lists`, each once. */
const anyOf = (...lists: readonly (readonly Outcome[])[]): readonly Outcome[] =>
  everyOutcome.filter((outcome) =>
    lists.some((list) => list.includes(outcome))
  );

/** The stopped outcomes in any of `lists`, each `(outcome, code)` once. */
const allRaised = (
  ...lists: readonly (readonly Raised[])[]
): readonly Raised[] => {
  const seen = new Set<string>();
  const out: Raised[] = [];
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.outcome}:${item.code ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
};

/** Splits `stopped` into what a Try's `catch` matching `wanted` takes vs leaves for an outer Try. */
const partitionRaised = (
  stopped: readonly Raised[],
  wanted: string | undefined
): { matched: readonly Raised[]; unmatched: readonly Raised[] } => {
  if (wanted === undefined) {
    return { matched: stopped, unmatched: [] };
  }
  const matched: Raised[] = [];
  const unmatched: Raised[] = [];
  for (const item of stopped) {
    if (item.code === undefined || item.code === wanted) {
      matched.push(item);
    } else {
      unmatched.push(item);
    }
  }
  return { matched, unmatched };
};

/** What a Try's `catch` takes from its `try`'s Stops: only matching error codes, keeping `when`-guarded catches out of `sure` (so Publish stays silent where `when` can't be proved). */
const catchPlan = (
  step: JsonRecord,
  stopped: readonly Raised[],
  sureStopped: readonly Raised[]
) => {
  const catchObj = own(step, "catch");
  const wanted =
    isRecord(catchObj) && typeof catchObj.code === "string"
      ? catchObj.code
      : undefined;
  const hasWhen = isRecord(catchObj) && catchObj.when !== undefined;
  const caught = childOf(catchObj, "do");
  const may = partitionRaised(stopped, wanted);
  const sure = partitionRaised(sureStopped, wanted);
  return {
    steps: Array.isArray(caught) ? caught : [],
    matchedOutcomes: anyOf(may.matched.map(({ outcome }) => outcome)),
    sureMatchedOutcomes: hasWhen
      ? []
      : anyOf(sure.matched.map(({ outcome }) => outcome)),
    uncaught: allRaised(may.unmatched, ...(hasWhen ? [may.matched] : [])),
    sureUncaught: sure.unmatched,
  };
};

/**
 * Goes through `steps` as a run may from the outcomes `from` of step `id`,
 * by their own rules (`mayBe`), the ways of branches, Try/catch and what
 * stops the run. A branch on the answer is what its ways hold; any other step
 * is itself.
 */
const walk = (
  steps: readonly unknown[],
  id: string,
  from: readonly Outcome[],
  sureFrom: readonly Outcome[] = from
): Walked => {
  const loose = new Set<JsonRecord>();
  const calls: JsonRecord[] = [];
  let left = from;
  let sure = sureFrom;
  let stopped: readonly Raised[] = [];
  let sureStopped: readonly Raised[] = [];
  for (const each of steps.filter((step) => isRecord(step))) {
    const runs = mayBe(each.if, true, id, left);
    const sureRuns = mayBe(each.if, true, id, sure);
    const either = runs.includes("yes") && runs.length > 1;
    const sureEither = sureRuns.includes("yes") && sureRuns.length > 1;
    const skips = mayBe(each.if, false, id, left);
    const sureSkips = mayBe(each.if, false, id, sure);
    if (each.type === "raise" || each.type === "end") {
      // An early finish is the run's own return: no Try takes it back.
      if (each.type === "raise") {
        const code = raisedCode(each);
        stopped = allRaised(
          stopped,
          runs.map((outcome) => ({ outcome, code }))
        );
        sureStopped = allRaised(
          sureStopped,
          sureRuns.map((outcome) => ({ outcome, code }))
        );
      }
      left = skips;
      sure = sureSkips;
      continue;
    }
    if (each.type === "try") {
      const tried = own(each, "try");
      const inner = walk(Array.isArray(tried) ? tried : [], id, runs, sureRuns);
      const plan = catchPlan(each, inner.stopped, inner.sureStopped);
      const caught = walk(
        plan.steps,
        id,
        plan.matchedOutcomes,
        plan.sureMatchedOutcomes
      );
      calls.push(...inner.calls, ...caught.calls);
      const onIt = mentions(each, ({ name }) => name === id);
      if (onIt ? inner.loose.size > 0 || caught.loose.size > 0 : either) {
        loose.add(each);
      }
      left = anyOf(skips, inner.left, caught.left);
      sure = anyOf(sureSkips, inner.sure, caught.sure);
      stopped = allRaised(stopped, plan.uncaught, caught.stopped);
      sureStopped = allRaised(
        sureStopped,
        plan.sureUncaught,
        caught.sureStopped
      );
      continue;
    }
    if (each.type !== "if") {
      if (either) {
        loose.add(each);
      }
      if (sureEither && each.type === "call") {
        calls.push(each);
      }
      const held = own(each, "do");
      calls.push(
        ...walk(Array.isArray(held) ? held : [], id, runs, sureRuns).calls
      );
      continue;
    }
    const ways = (["then", "else"] as const).map((way) => {
      const list = own(each, way);
      return walk(
        Array.isArray(list) ? list : [],
        id,
        mayBe(each.condition, way === "then", id, runs),
        mayBe(each.condition, way === "then", id, sureRuns)
      );
    });
    calls.push(...ways.flatMap((way) => way.calls));
    const onIt = mentions(each.condition, ({ name }) => name === id);
    if (onIt ? ways.some((way) => way.loose.size > 0) : either) {
      loose.add(each);
    }
    left = anyOf(skips, ...ways.map((way) => way.left));
    sure = anyOf(sureSkips, ...ways.map((way) => way.sure));
    stopped = allRaised(stopped, ...ways.map((way) => way.stopped));
    sureStopped = allRaised(sureStopped, ...ways.map((way) => way.sureStopped));
  }
  return { loose, calls, left, sure, stopped, sureStopped };
};

/** What the result of step `id` may reach among `steps`, by root name: itself, each step that reads it or runs by it, and so on. */
const reachedBy = (
  steps: readonly JsonRecord[],
  id: string
): ReadonlySet<string> => {
  const names = new Set([id]);
  let before = 0;
  while (names.size > before) {
    before = names.size;
    for (const each of steps) {
      if (mentions(ownFields(each), ({ name }) => names.has(name))) {
        for (const held of stepsIn([each])) {
          names.add(String(held.id));
          if (held.state !== undefined) {
            names.add("state");
          }
        }
      }
    }
  }
  return names;
};

/** Whether `step` ends the run, or holds a step that does. */
const mayStop = (step: JsonRecord): boolean =>
  stepsIn([step]).some(({ type }) => type === "raise" || type === "end");

/** What decides whether `step`, or what it holds, runs. */
const guardsOf = (step: JsonRecord): unknown[] => [
  step.if,
  ...(step.type === "if" ? [step.condition] : []),
  ...(step.type === "forEach" ? [step.items, step.while] : []),
];

/** Whether call `step` only reads: the run's files or the Brain, whose actions are known by name. */
const onlyReads = (step: JsonRecord): boolean =>
  step.brain !== undefined ||
  (step.files !== undefined &&
    (step.action === "read" || step.action === "list"));

/**
 * Of `calls`, which may run on a yes to step `id` and without one alike, those
 * its answer surely doesn't hold back, so Publish may say so. `later` is all
 * that follows the step, `apart` what of it a run also comes to without
 * asking. Left out is a call that:
 * - only reads, or is given the answer itself: it records what was said;
 * - runs by something else that may come from the answer, such as a choice
 *   made in a comment, or comes after a stop that does;
 * - runs by a rule of its own where the question may not have been asked:
 *   the two may be each other's opposite.
 */
const unheldOf = (
  document: JsonRecord,
  id: string,
  calls: readonly JsonRecord[],
  later: readonly JsonRecord[],
  apart: readonly JsonRecord[]
): string[] => {
  const steps = stepsIn(later);
  const names = reachedBy(allSteps(document), id);
  const reached = ({ name }: RootRead): boolean => names.has(name);
  /** Whether it reads the answer in a way `mayBe` can't tell a yes by. */
  const unclear = (guard: unknown): boolean => {
    const text = isRecord(guard) ? guard.$expr : undefined;
    return (
      typeof text === "string" &&
      askedFor(text, id) === undefined &&
      partsOf(text).some(
        (part) =>
          askedFor(part, id) === undefined && rootReads(part).some(reached)
      )
    );
  };
  const isUnclear = (step: JsonRecord): boolean => guardsOf(step).some(unclear);
  // `walk` takes no stop out of a loop.
  const stop = steps.findIndex(
    (step) =>
      (isUnclear(step) && mayStop(step)) ||
      (step.type === "forEach" &&
        stepsIn([step]).some(
          (each) => mayStop(each) && mentions(guardsOf(each), reached)
        ))
  );
  const holders = [
    ...steps.filter(isUnclear),
    ...stepsIn(apart).filter(
      (step) => step.type === "if" || step.if !== undefined
    ),
  ];
  const left = new Set(holders.flatMap((step) => stepsIn([step])));
  return calls
    .filter(
      (call) =>
        !left.has(call) &&
        (stop === -1 || steps.indexOf(call) < stop) &&
        !onlyReads(call) &&
        !mentions(
          call.args,
          ({ name, member }) => name === id && member !== "payload"
        )
    )
    .map((call) => String(call.id));
};

/** What follows the steps that hold the one at `pointer`. */
interface Past {
  readonly steps: readonly JsonRecord[];
  /** What of them a run also comes to where a rule around the step passed it by. */
  readonly apart: readonly JsonRecord[];
  readonly calls: readonly JsonRecord[];
  /** Whether any run on a yes and without one alike. */
  readonly goesOn: boolean;
}

/** Goes on from what comes of the rest of the step's own list (`here`), from the innermost holder out. */
const pastOf = (document: JsonRecord, pointer: string, here: Walked): Past => {
  const { id } = stepAt(document, pointer).step;
  const steps: JsonRecord[] = [];
  const apart: JsonRecord[] = [];
  const calls: JsonRecord[] = [];
  let { left, sure, stopped, sureStopped } = here;
  let goesOn = false;
  let skipped = false;
  for (const { index: end, groups } of [
    ...pointer.matchAll(/\/(?<place>\d+)(?=\/)/gu),
  ].toReversed()) {
    const place = `/${groups?.place ?? ""}`;
    const holder = stepAt(document, `${pointer.slice(0, end)}${place}`);
    // A Try goes on after a Stop among the steps it tries, unless its catch skips that code or ends the run.
    if (pointer.startsWith("/try/", end + place.length)) {
      const plan = catchPlan(holder.step, stopped, sureStopped);
      const then = walk(
        plan.steps,
        String(id),
        plan.matchedOutcomes,
        plan.sureMatchedOutcomes
      );
      calls.push(...then.calls);
      left = anyOf(left, then.left);
      sure = anyOf(sure, then.sure);
      stopped = allRaised(plan.uncaught, then.stopped);
      sureStopped = allRaised(plan.sureUncaught, then.sureStopped);
    }
    const outer = holder.list
      .slice(holder.index + 1)
      .filter((each) => isRecord(each));
    const found = walk(outer, String(id), left, sure);
    ({ left, sure } = found);
    stopped = allRaised(stopped, found.stopped);
    sureStopped = allRaised(sureStopped, found.sureStopped);
    goesOn ||= found.loose.size > 0;
    steps.push(...outer);
    calls.push(...found.calls);
    skipped ||= holder.step.type === "if" || holder.step.if !== undefined;
    if (skipped) {
      apart.push(...outer);
    }
  }
  return { steps, apart, calls, goesOn };
};

const followingIn = (document: JsonRecord, id: string): Following => {
  const pointer = pointerOf(sourceOf(document), id);
  const { list, index, step } = stepAt(document, pointer);
  const after = list.slice(index + 1).filter((each) => isRecord(each));
  const inside = stepsIn(after);
  const ids = new Set(
    inside.flatMap((each) => (typeof each.id === "string" ? [each.id] : []))
  );
  const reads = ({ name }: RootRead): boolean => name === id;
  const branches = (each: JsonRecord): boolean =>
    each.type === "if" && mentions(each.condition, reads);
  /** Whether it asks anything of the result: whether anyone answered, too. */
  const asks = (each: JsonRecord): boolean =>
    mentions(each.if, reads) || branches(each);
  // A branch's own two ways stand for a yes and a no.
  const start: readonly Outcome[] =
    step.type === "if"
      ? (["then", "else"] as const).flatMap((way) => {
          const held = own(step, way);
          const from = way === "then" ? "yes" : "no";
          return walk(Array.isArray(held) ? held : [], id, [from]).left;
        })
      : everyOutcome;
  const here = walk(after, id, start);
  const past = pastOf(document, pointer, here);
  // What a run also comes to where the step was skipped.
  const apart = step.if === undefined ? past.apart : [...after, ...past.steps];
  const [first] = after;
  const into =
    step.type === "decide" &&
    first?.type === "if" &&
    first.if === undefined &&
    isRecord(first.condition) &&
    first.condition.$expr === approvedText(step)
      ? String(first.id)
      : undefined;
  const moves = into === undefined ? after : after.slice(1);
  const readers = readersWhere(
    document,
    ({ name }) => ids.has(name),
    new Set(inside)
  );
  return {
    steps: after.map((each) => ({
      id: String(each.id),
      title: typeof each.title === "string" ? each.title : undefined,
      ruled: !here.loose.has(each),
    })),
    branched: [...after, ...past.steps].some(
      (each) =>
        each.type === "if" &&
        mentions(
          each.condition,
          (read) => reads(read) && read.member === "approved"
        )
    ),
    goesOn: past.goesOn,
    into,
    movable:
      moves.length > 0 &&
      moves.every((each) => here.loose.has(each) && !asks(each)) &&
      readers.length === 0,
    readers,
    unheld:
      step.type === "decide"
        ? unheldOf(
            document,
            id,
            [...here.calls, ...past.calls],
            [...after, ...past.steps],
            apart
          )
        : [],
    seen: {
      steps: after.map((each) => String(each.id)),
      target: JSON.stringify([
        step.type,
        step.if,
        ...(step.type === "if" ? [step.condition, step.then] : [into ?? null]),
      ]),
    },
  };
};

/** What follows step `id` in `source` (`Following`). */
export const followingSteps = (source: string, id: string): Following =>
  followingIn(documentOf(source), id);

/** Where the branch on a yes right after step `id`, which asks for approval, stands, where nothing in its No tells no answer from a refusal yet; none otherwise. */
const undividedNo = (document: JsonRecord, id: string): string | undefined => {
  const { into } = followingIn(document, id);
  if (into === undefined) {
    return undefined;
  }
  const pointer = pointerOf(sourceOf(document), into);
  const no = own(stepAt(document, pointer).step, "else");
  const divided =
    Array.isArray(no) &&
    no.some(
      (each) =>
        isRecord(each) &&
        each.type === "if" &&
        mentions(
          each.condition,
          ({ name, member }) => name === id && member === "timedOut"
        )
    );
  return divided ? undefined : pointer;
};

/** Whether no answer to step `id` may get a way of its own (`partNoReply`): it has a time limit, and a refusal goes the same way now. */
export const mayPartNoReply = (source: string, id: string): boolean => {
  const document = documentOf(source);
  const { step } = stepAt(document, pointerOf(source, id));
  return (
    typeof step.timeout === "string" && undividedNo(document, id) !== undefined
  );
};

/**
 * `source` with no answer to step `id` told from a refusal, by a branch
 * called `title` in the No of the branch on its yes. What that No held is
 * what a refusal does, as before; no answer starts with nothing to do.
 */
export const partNoReply = (
  source: string,
  id: string,
  title: string
): Inserted => {
  const document = documentOf(source);
  const branch = undividedNo(document, id);
  if (branch === undefined) {
    throw new StepEditError("The steps changed since they were shown.");
  }
  const { step } = stepAt(document, pointerOf(source, id));
  const no = listAt(document, { step: branch, path: "else" });
  const made = noReplyBranch(document, step, title, no);
  no.splice(0, no.length, made);
  return {
    source: sourceOf(document),
    id: String(made.id),
    pointer: `${branch}/else/0`,
  };
};

/**
 * `source` with the steps that follow step `id` put under Yes: of the
 * branch it is, or, for a step that asks for approval, of the branch on its
 * yes right after it, at its end, or else of one called `title` added there
 * (`branchOnAnswer`). They keep their order and
 * their IDs, and what they read stays before them. `seen` is what their
 * builder saw: refused when others follow by now, when the step they'd go
 * under decides otherwise or holds something, as after someone else's
 * write, or when something outside reads them, as they may not have run.
 */
export const underYes = (
  source: string,
  id: string,
  seen: Seen,
  title: string
): Inserted => {
  const before = followingSteps(source, id);
  if (
    seen.steps.length === 0 ||
    JSON.stringify(before.seen) !== JSON.stringify(seen)
  ) {
    throw new StepEditError("The steps changed since they were shown.");
  }
  if (!before.movable) {
    throw new StepEditError(
      "Some act on the answer, or what they give is read outside them."
    );
  }
  const asks = stepRecordAt(source, pointerOf(source, id))?.type === "decide";
  const held = asks ? before.into : id;
  const branch =
    held === undefined
      ? branchOnAnswer(source, id, title)
      : { source, id: held, pointer: pointerOf(source, held) };
  const document = documentOf(branch.source);
  const { list, index } = stepAt(document, branch.pointer);
  const yes = listAt(document, { step: branch.pointer, path: "then" });
  yes.push(...list.splice(index + 1));
  return { ...branch, source: sourceOf(document) };
};
