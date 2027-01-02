import { workflowBrainActions } from "@grasp-os/runtime/brain-operations";
import { memberName } from "@grasp-os/runtime/host";
import type { CompactDescriptor } from "@grasp-os/runtime/host";
import { decidersPattern } from "@grasp-os/shared/decisions";
import { functionPathMaxSegments } from "@grasp-os/shared/function-limits";
import { canonicalJson } from "@grasp-os/shared/json";
import { lazy } from "@grasp-os/shared/lazy";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { maxDefinitionSteps } from "@grasp-os/shared/workflow-resources";
import type { CatalogBindingKind } from "@grasp-os/shared/workflow-resources";
import {
  maxWorkflowParams,
  workflowParamNamePattern,
} from "@grasp-os/shared/workflows";

import type {
  Binding,
  Bindings,
  Expression,
  Param,
  Step,
  TryStep,
  WorkflowDocument,
} from "./schema.ts";

// workflow/1: a workflow as JSON, the stored form of a workflow on
// `@grasp-os/sdk/workflow`, in the App SDK's words: what starts a run is
// its `args`, what it ends with its `returns` (and its `result`), what it
// may reach its `bindings`, each kind by alias as an App's are. One
// step is one `ctx` call; a step's ID is an identifier, and an expression
// reads its result by it (`invoice.id`). The canvas draws it and the agent
// edits it step by step; what runs, is sealed and is exported is the
// TypeScript it generates (generate.ts). schema.ts defines it, as Zod
// schemas its types are inferred from; check.ts checks it.
//
// A step kind joins the format as its SDK call joins the run host: a new
// `type` in the union, nothing else changing.

/**
 * The format's published JSON Schema, by its versioned URL: every document
 * names it as its `$schema`, the common way (as a tsconfig.json or a
 * package.json does), so an editor checks it as it is written.
 */
export { workflowSchemaUrl } from "@grasp-os/shared/definition-formats";

export type {
  AppBinding,
  Binding,
  Bindings,
  CallStep,
  ConnectionCallStep,
  DecideStep,
  EndStep,
  EventFieldMatch,
  Expression,
  ForEachStep,
  GenerateStep,
  IfStep,
  Param,
  RaiseStep,
  RepeatStep,
  Retry,
  StateWrites,
  Step,
  TryStep,
  ValueStep,
  WaitForEventStep,
  WaitStep,
  WorkflowDocument,
} from "./schema.ts";

/** A JSON object of values, as `Value` holds one. */
export interface ValueRecord {
  readonly [key: string]: Value;
}

/**
 * The root an expression reads a run's reply addresses by:
 * `inbox.<alias>`, the address (the organization's inbox with `+` and a
 * token of its own, `acme+r-<token>@joingrasp.email`) of event
 * binding `<alias>`, whose contract takes email replies, as the run's
 * `ctx.inbox` has it. Typically a mail call's `replyTo`, and a later
 * `waitForEvent` on the same binding takes the reply. A string, or
 * `undefined` where the run has none: a deployment with no inbox set, or
 * one whose auth secret rotated since the run started.
 */
export const inboxRoot = "inbox";

/**
 * The roots an expression reads besides `args`, `params`, `run` and the
 * steps' results: the one list both the format's check (check.ts, which
 * says where each is in scope) and the compiler's typed check
 * (expression-scope.ts, which types each) read, so neither knows a root
 * the other doesn't. `inbox` and `state` are in scope everywhere, `error`
 * in a catch, `item` in a forEach, `current` in a repeat, and `output` in a step's `state`.
 */
export const expressionRoots = [
  inboxRoot,
  "state",
  "error",
  "item",
  "current",
  "output",
] as const;
export type ExpressionRoot = (typeof expressionRoots)[number];

/**
 * A value a step passes: JSON, any part of which may be an expression
 * (`{ "$expr": … }`, an object of that one key). A string is always text,
 * never interpolated. Declared, not inferred: its schema (schema.ts)
 * refers to itself.
 */
export type Value =
  | null
  | boolean
  | number
  | string
  | Expression
  | readonly Value[]
  | ValueRecord;

/** Whether `value` is a list of values. */
export const isValueList = (value: Value): value is readonly Value[] =>
  Array.isArray(value);

/**
 * A value's schema, as `v` declares it, in the compact form an SDK value
 * descriptor is written by hand in (`@grasp-os/runtime/host`'s
 * `descriptorFromCompact`): `{ "kind": "string", "max": 200 }` is
 * `v.string().max(200)`. A run's args, its returns, a model's answer, a
 * key of the state and a parameter are each declared so.
 */
export type Descriptor = CompactDescriptor;

/**
 * Whether `param` is sensitive: every parameter not marked
 * `sensitive: false`.
 */
export const isSensitive = (param: Param): boolean => param.sensitive !== false;

/**
 * The kinds of binding a workflow declares, each by alias under its key,
 * as an App's `bindings` are: `model` is the workflow's one model, whose
 * alias is `ai` (`ctx.ai`); `connectors`, `decisions` and `events` are the
 * catalog's connectors, decision contracts and event contracts; `files`
 * are the run's own files and `brain` the Brain, which a `call` step
 * reaches as `ctx.files.<alias>` and `ctx.brain.<alias>`; `apps` are Apps
 * whose queries and mutations it calls, each by the App's ID and each
 * function's stable ID (`AppBinding`); `teammates` are the Souls it asks
 * for a draft, each by its ID (`TeammateBinding`).
 */
const bindingKinds = [
  "model",
  "apps",
  "teammates",
  "connectors",
  "decisions",
  "events",
  "files",
  "brain",
] as const;
export type BindingKind = (typeof bindingKinds)[number];

/** The alias of the workflow's one `model` binding, as `ctx.ai`. */
export const aiAlias = "ai";

/**
 * The alias a `call` step names the Brain by with no `brain` binding
 * declared under it: the Brain's reads of what everyone in the company
 * may read, with no grant (GRA-2228), as `ctx.brain.brain.<action>`.
 * A binding declared under it, of any kind, wins.
 */
export const brainDefaultAlias = "brain";

/** A binding held by alias: its kind, its alias, and what the host binds. */
export interface AliasedBinding {
  readonly kind: Exclude<BindingKind, "model" | "apps" | "teammates">;
  readonly alias: string;
  readonly binding: CatalogBinding;
}

/** The bindings of one kind held by alias, each bound as `bound`. */
const held = (
  kind: AliasedBinding["kind"],
  entries: Readonly<Record<string, Binding>> | undefined,
  bound: CatalogBindingKind
): AliasedBinding[] =>
  Object.entries(entries ?? {}).map(([alias, binding]) => ({
    kind,
    alias,
    binding: { kind: bound, ...binding },
  }));

/**
 * Every binding `bindings` holds by alias, in the order of their kinds:
 * all but `model`, whose alias is fixed (`aiAlias`), and those by ID, which
 * bind nothing of the catalog (`idAliases`).
 */
export const aliasedBindings = (bindings: Bindings): AliasedBinding[] => [
  ...held("connectors", bindings.connectors, "connector"),
  ...held("decisions", bindings.decisions, "decision"),
  ...held("events", bindings.events, "event"),
  ...held("files", bindings.files, "files"),
  ...held("brain", bindings.brain, "brain"),
];

/**
 * The aliases `bindings` gives what it names by ID, never by a contract of
 * the catalog: its Apps and its Souls.
 */
export const idAliases = (
  bindings: Bindings
): { readonly kind: "apps" | "teammates"; readonly alias: string }[] =>
  (["apps", "teammates"] as const).flatMap((kind) =>
    Object.keys(bindings[kind] ?? {}).map((alias) => ({ kind, alias }))
  );

/**
 * A binding as the host binds it: its catalog kind, its contract and its
 * label. Every binding of every kind is one, by its alias (`bindingsOf`).
 */
export interface CatalogBinding {
  readonly kind: CatalogBindingKind;
  readonly contract: string;
  readonly title?: string;
}

/**
 * Every binding of `document`, by alias, as the host binds it: the
 * `model` binding as `ai`, a model. The check refuses one alias under two
 * kinds, so each alias is one binding.
 */
export const bindingsOf = (
  document: Pick<WorkflowDocument, "bindings">
): Readonly<Record<string, CatalogBinding>> => {
  const bindings = document.bindings ?? {};
  const bound = new Map<string, CatalogBinding>();
  if (bindings.model !== undefined) {
    bound.set(aiAlias, { kind: "model", ...bindings.model });
  }
  for (const { alias, binding } of aliasedBindings(bindings)) {
    bound.set(alias, binding);
  }
  return Object.fromEntries(bound);
};

/**
 * What a `call` step on a `files` binding does with the run's own
 * files, as `ctx.files.<alias>.<action>` names it: reads the text of a text
 * file or a PDF whole (`{ file }`: `{ file: <ref>, text }`), writes one (`{ name, type, text }`:
 * its ref), lists them (`{}`: refs) or deletes one (`{ file }`).
 */
export const filesActions = ["read", "write", "list", "delete"] as const;
export type FilesAction = (typeof filesActions)[number];

/** The Brain calls available to a workflow, as named under `ctx.brain.<alias>`. */
export const brainActions = workflowBrainActions;
export type BrainAction = (typeof brainActions)[number];

/**
 * What a `call` step asks of a Soul (`ctx.teammates.<alias>.<action>`): to
 * write a draft (`{ to, subject, task }`: `{ id, url }`), which waits on its
 * desk for its person.
 */
export const teammateActions = ["draft"] as const;
export type TeammateAction = (typeof teammateActions)[number];

export type StepType = Step["type"];

/** The step kinds that always give a result. */
const resultStepTypes: ReadonlySet<string> = new Set<StepType>([
  "call",
  "generate",
  "decide",
  "waitForEvent",
  "value",
]);

/** Which name a loop binds in its body, including in a draft. */
export const loopRoot = (type: unknown): "item" | "current" | undefined => {
  if (type === "repeat") {
    return "current";
  }
  return type === "forEach" ? "item" : undefined;
};

/** Whether later expressions can read the step by ID, including in a draft. */
export const stepHasResult = (step: {
  readonly type?: unknown;
  readonly collect?: unknown;
}): boolean =>
  (typeof step.type === "string" && resultStepTypes.has(step.type)) ||
  (loopRoot(step.type) !== undefined && step.collect !== undefined);

/** The longest value an event wait's match takes, as canonical JSON. */
export const maxMatchKeyLength = 512;

/** A value an event wait's match takes: text, a finite number or a boolean. */
export type MatchKey = string | number | boolean;

/**
 * Whether `value` is one an event wait's match takes (`MatchKey`), at most
 * `maxMatchKeyLength` characters as canonical JSON, its quotes and
 * escapes counted: what the format's schema takes as a literal, and what
 * the run host holds a recorded match to.
 */
export const isMatchKey = (value: unknown): value is MatchKey =>
  (typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))) &&
  canonicalJson(value).length <= maxMatchKeyLength;

/**
 * The format's bounds: what one workflow may hold. What it generates is
 * bounded besides by what a sealed build holds (`sealedBuildLimits`).
 */
export const formatLimits = {
  /** The document as text, in UTF-8 bytes. */
  bytes: 1024 * 1024,
  /** Steps in all, at every level. */
  steps: maxDefinitionSteps,
  /** Lists one inside another (`then`, `try`, `catch.do`, a loop's `do`). */
  depth: 8,
  /**
   * Levels of the whole document, its leaves included, measured without
   * recursion before its schema is applied, which recurses. The deepest
   * list's step is 24 levels in (3 a list: `catch`, `do`, the step), so a
   * value or a schema there still nests as deep as the SDK takes one (32).
   */
  documentDepth: 64,
  /** One expression's source. */
  expressionLength: 2048,
  idLength: 64,
  titleLength: 200,
  params: maxWorkflowParams,
  /** Bindings in all, every kind's. */
  bindings: 64,
  /** The keys one step keeps in its workflow's state, as the host seals them. */
  stateKeys: 64,
  /** An event wait's `match.field`, a JSON Pointer. */
  matchFieldLength: 256,
} as const;

/**
 * What a `forEach` is, to whoever writes one: the schema's description,
 * with what bounds it from the platform's limits: the steps one run takes
 * in all, every item's counted, and the items one list may hold.
 */
export const forEachDescription = lazy(
  () =>
    `Runs \`do\` for each of \`items\`, one item at a time, in order, with \`item\` in scope in its steps and in \`while\`. Optional \`collect\` reads \`item\` and results from \`do\` after each completed iteration. Later steps read the ordered list by the loop's ID. A run takes at most ${platformLimits.workflowSteps.toLocaleString("en")} steps in all, every step of every item counted, and fails with workflow.too_many_steps beyond that. Each list may hold ${platformLimits.workflowCollectionItems.toLocaleString("en")} items. Across all loops a run may visit ${platformLimits.workflowLoopIterations.toLocaleString("en")} items, including those tested by \`while\` or with all steps skipped. Beyond that it stops with workflow.loop_limit. Split larger lists across runs.`
);

/** The cursor, stopping rule and bounds of a repeat loop. */
export const repeatDescription = lazy(
  () =>
    `Runs \`do\` at least once with \`current\` set to \`initial\` (default null). After each turn, optional \`collect\` keeps one value, then \`until\` stops the loop when truthy. Otherwise \`next\` replaces \`current\`, or it stays unchanged if \`next\` is omitted. All three can read \`current\` and results from \`do\`. Later steps read the ordered collection by the loop's ID. Each invocation may run ${platformLimits.workflowCollectionItems.toLocaleString("en")} turns. All loops share ${platformLimits.workflowLoopIterations.toLocaleString("en")} iterations per run. Exceeding either limit fails with workflow.loop_limit. The run's ${platformLimits.workflowSteps.toLocaleString("en")}-step limit includes steps in every turn.`
);

/**
 * The steps that may keep state: those whose own recorded step is their
 * call's, which the host writes the state with. A decision, a wait, a
 * loop, an `if`, a `try` and a raise record no result of their own there.
 */
export const stateStepTypes = ["call", "generate"] as const;

/**
 * What a step's `state` is, to whoever writes one: the schema's
 * description. The 64 KB is the run host's cap on a workflow's state in
 * all (core's `workflowStateMaxBytes`), which only a run can reach: no
 * check of the document can.
 */
export const stateDescription = `What the step keeps in its workflow's state once it succeeded: \`{ "<key>": <value> }\`, each key one the workflow declares under its top-level \`state\`, and each value of that key's schema. A value is JSON, any part of which may be an expression; there \`output\` is this step's result. A literal value is checked against its key's schema as the workflow is; every value is checked again as the step records it, and one of another shape fails the step, keeping nothing. Every expression of the workflow reads the state as it was when the run started, as \`state.<key>\`, which is undefined until a run kept it: write \`state.<key> ?? <default>\`. Every version of the workflow keeps the same state, so a value kept under an older schema that doesn't fit this version's reads as undefined too, as a key never written. A step its \`if\` skips keeps nothing, and a replay never writes twice. A test run reads the workflow's state but doesn't change it. A workflow's state holds at most 64 KB in all, which only a run can reach: a step that would pass it fails with workflow.state_too_large, and since its call already answered, the run ends with workflow.failed_after_effect, as it does when a value isn't of its key's schema. Only a \`call\` or a \`generate\` step keeps state.`;

/** What a workflow's `state` declares, to whoever writes one. */
export const stateDeclarationDescription = `What the workflow keeps between its runs: \`{ "<key>": <descriptor> }\`, at most ${formatLimits.stateKeys} keys, each a letter then letters, digits and \`_\`, each with a value's schema as \`args\` has one, such as \`{ "kind": "number", "integer": true }\`. A \`call\` or \`generate\` step's \`state\` writes these keys alone, and every expression reads them as \`state.<key>\`.`;

/** What an event wait is, to whoever writes one: the schema's description. */
export const waitForEventDescription =
  "Waits for an event sent to the run: `events` names an event binding and `eventType` one or a list of the types its contract admits. To wait for a webhook event or a connection's event about this run's own thing (a payment for the invoice it sent, a reply to its mail, say), give `match: { field, equals }`: `field` a JSON Pointer into the event's data (`/invoice`), `equals` the text, number or boolean it must be, usually an expression (`{ $expr: \"send.invoice\" }`); Grasp matches it, and an event that came up to a day before the wait is taken first. An event wait names its `timeout`, at most a year, and its result is `{ timedOut: false, event: { id, type, source, subject?, time, data } }`, or `{ timedOut: true }` when no event came in time: a timeout is no failure, so read `<id>.timedOut` before `<id>.event.data`. To wait for a reply to the run's mail, give the mail `inbox.<events>` (the run's reply address for that binding, or `undefined` when it has none) as its reply-to address, then wait on the same binding. Any failure of an event wait fails the run; no `try` catches it: its permission revoked, the run's person no longer active, or a test run's wait limit. The run checks its permission again on every replay, so a catch would let a replay after a revocation take a path the run never took.";

/**
 * Who a decision asks: a person or a team by ID, or everyone with a role,
 * as the platform's deciders are (`@grasp-os/shared/decisions`).
 */
export const recipientPattern = decidersPattern.source;

/**
 * What a step ID may be: an identifier of ASCII letters and digits,
 * starting with a lower-case letter, so its result is a `const` of that
 * name in the generated code (`reservedStepIds` says which names it may
 * not take).
 */
export const stepIdPattern = "^[a-z][A-Za-z0-9]{0,63}$";

/**
 * The names a step can't take: JavaScript's reserved words and the
 * globals an expression may not shadow, the expression roots and the
 * names the generated code binds (`ctx`, `thrown`, its imports and
 * helpers; a nested loop's list is `$$<id>` and a retry's guard
 * `<id>Retries`, which no ID can shadow), and the names no expression may
 * read (`constructor`, `prototype`, `__proto__`).
 */
export const reservedStepIds: ReadonlySet<string> = new Set([
  // ECMAScript's reserved words, strict mode's and modules' included,
  // lower-case and so able to match the pattern.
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
  // What the generated code and its expressions bind.
  "args",
  "params",
  "run",
  "ctx",
  "thrown",
  "defineWorkflow",
  "v",
  "caughtError",
  "itemsOf",
  "sensitiveParam",
  ...expressionRoots,
  // What no expression reads.
  "constructor",
  "prototype",
]);

/**
 * A parameter's name: an identifier, so code reads it as `params.<name>`.
 * Like a step's ID and a binding's alias, a stable key, never changed
 * once made: a parameter is renamed by its `label`.
 */
export const paramNamePattern = workflowParamNamePattern.source;

/**
 * A connection's action, as `ctx.connections.<alias>.<action>` calls it:
 * dotted segments (`mail.send`), each a member of the one before, each a
 * letter, then letters, digits, `_` or `-` (`send-mail` is `sendMail`).
 * As many segments as a tool's name has: the mirror rule names one by its
 * whole path (`drives.items.workbook.tables.rows.itemAt.range.update`), so
 * only the action's length bounds them.
 */
export const actionPattern =
  "^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\\.[A-Za-z][A-Za-z0-9_-]{0,63})*$";

/**
 * An App function's path, as its App's definition names it and an App
 * calls it (`notes.create`): 2 to 4 dotted segments, each a letter, then
 * letters, digits and `_`, so `__proto__` is never one. The hint
 * `ctx.apps.<alias>.<path>` reads by.
 */
export const functionPathPattern = `^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*){1,${functionPathMaxSegments - 1}}$`;

/**
 * The lists of steps a step of each type may hold, each by the path it is
 * under: an `if`'s `then` and `else`, a `try`'s `try` and its catch's
 * `catch/do`, a loop's `do`. The one list of them, for every tool
 * that walks or edits a document's steps.
 */
export const stepListPaths: Readonly<Record<StepType, readonly string[]>> = {
  call: [],
  generate: [],
  decide: [],
  wait: [],
  waitForEvent: [],
  if: ["then", "else"],
  try: ["try", "catch/do"],
  raise: [],
  end: [],
  value: [],
  forEach: ["do"],
  repeat: ["do"],
};

/** The steps `step` holds under list path `path`, if it holds that list. */
const stepListAt = (step: Step, path: string): readonly Step[] | undefined => {
  if (step.type === "if") {
    return path === "then" ? step.then : step.else;
  }
  if (step.type === "try") {
    return path === "try" ? step.try : step.catch.do;
  }
  if (step.type === "forEach" || step.type === "repeat") {
    return step.do;
  }
  return undefined;
};

/** The lists of steps `step` holds, each by its path (`stepListPaths`). */
export const stepListsOf = (
  step: Step
): readonly { readonly path: string; readonly steps: readonly Step[] }[] =>
  stepListPaths[step.type].flatMap((path) => {
    const steps = stepListAt(step, path);
    return steps === undefined ? [] : [{ path, steps }];
  });

/** Every step of `steps`, in order, nested ones included, with its pointer. */
export const eachStep = (
  steps: readonly Step[],
  pointer = "/steps"
): { readonly step: Step; readonly pointer: string }[] =>
  steps.flatMap((step, index) => {
    const at = `${pointer}/${index}`;
    return [
      { step, pointer: at },
      ...stepListsOf(step).flatMap((list) =>
        eachStep(list.steps, `${at}/${list.path}`)
      ),
    ];
  });

/**
 * The name the generated code gives a retrying try's guard (`<try>Retries`),
 * which the check keeps from any step's ID: the two would be one name in
 * one scope.
 */
export const retriesOf = (id: string): string => `${id}Retries`;

/**
 * Whether a try retries through a guard (`retriesOf`): it retries, and its
 * catch's `when` or its retry's own decides which failures, so a retry
 * runs only for a failure its catch would take.
 */
export const retriesByGuard = (step: TryStep): boolean =>
  step.catch.retry !== undefined &&
  (step.catch.when !== undefined || step.catch.retry.when !== undefined);

/**
 * The name the generated code gives the guard of a try inside a retrying
 * one whose catch takes a failure by its `when` (`<try>Takes`): whether
 * it takes a failure, which the isolate alone can say. A call in its list
 * retries only when it doesn't: the innermost catch that takes a failure
 * has it before any retry further out.
 */
export const takesOf = (id: string): string => `${id}Takes`;

/**
 * Whether a try, inside a retrying one when `retrying`, takes a failure
 * through a guard (`takesOf`): it doesn't retry itself, and its catch's
 * `when` decides. A catch with no `when` the host decides by its code.
 */
export const takesByGuard = (step: TryStep, retrying: boolean): boolean =>
  retrying && step.catch.retry === undefined && step.catch.when !== undefined;

/**
 * The names the generated code gives the tries' guards of `steps`
 * (`retriesOf`, `takesOf`), inside a retrying try when `retrying`: the
 * check keeps them from every step's ID, as one scope would hold both.
 */
export const guardNamesOf = (
  steps: readonly Step[],
  retrying = false
): string[] =>
  steps.flatMap((step) => {
    const names: string[] = [];
    let inner = retrying;
    if (step.type === "try") {
      if (retriesByGuard(step)) {
        names.push(retriesOf(step.id));
      }
      if (takesByGuard(step, retrying)) {
        names.push(takesOf(step.id));
      }
      inner = retrying || step.catch.retry !== undefined;
    }
    return [
      ...names,
      ...stepListsOf(step).flatMap((list) =>
        // Only a try's own list is what its retry covers; its catch's
        // steps stand where the try does.
        guardNamesOf(list.steps, list.path === "try" ? inner : retrying)
      ),
    ];
  });

/**
 * A connector contract's group, all of it between the connector's name,
 * which has no dot, and the major: `gmail.users.messages` of
 * `google-workspace.gmail.users.messages@1`.
 */
const contractGroup = /^[^.@]+\.(?<group>[^@]+)@[^@]*$/u;

/** A dotted action as a path of members (`memberName` of each part). */
const memberPath = (action: string): string =>
  action
    .split(".")
    .map((part) => memberName(part))
    .join(".");

/**
 * Each connection's actions, by alias, each by the member path a call
 * reads it by (`memberName` of each dotted part): the action as its
 * contract names it, without the group every operation of the contract
 * starts with (`gmail.users.messages.send` of
 * `google-workspace.gmail.users.messages@1` is `send`), as an
 * App's connection lists it, so `ctx.connections.mail.send` reads as an
 * App's call does. Where two of a connection's actions would read alike
 * so (`mail.readX` and `read-x`), or one as a member of the other
 * (`mail.notes` and `notes.add` of a contract of group `mail`: `notes`
 * and `notes.add`), each keeps its whole name, a path of members
 * (`ctx.connections.crm.notes.add`); the check refuses two whose whole
 * names read alike, or nest. The host always gets the action itself.
 */
export const memberPathsOf = (
  document: WorkflowDocument
): ReadonlyMap<string, ReadonlyMap<string, string>> => {
  const actions = new Map<string, Set<string>>();
  for (const { step } of eachStep(document.steps)) {
    if (step.type === "call" && "connection" in step) {
      const called = actions.get(step.connection) ?? new Set<string>();
      called.add(step.action);
      actions.set(step.connection, called);
    }
  }
  return new Map(
    [...actions].map(([alias, called]) => {
      const contract = document.bindings?.connectors?.[alias]?.contract ?? "";
      const group = contractGroup.exec(contract)?.groups?.group;
      const prefix = group === undefined ? undefined : `${group}.`;
      const stripped = [...called].map(
        (action) =>
          [
            action,
            memberPath(
              prefix !== undefined && action.startsWith(prefix)
                ? action.slice(prefix.length)
                : action
            ),
          ] as const
      );
      const members = stripped.map(([, member]) => member);
      const alike = members.some((member, index) =>
        members.some(
          (other, at) =>
            at !== index && (other === member || other.startsWith(`${member}.`))
        )
      );
      return [
        alias,
        new Map(
          stripped.map(([action, member]) => [
            action,
            alike ? memberPath(action) : member,
          ])
        ),
      ] as const;
    })
  );
};

const pointerEscape = /[~/]/gu;

/** `pointer` with `token` appended, escaped (RFC 6901). */
export const pointerJoin = (pointer: string, token: string | number): string =>
  `${pointer}/${String(token).replaceAll(pointerEscape, (char) =>
    char === "~" ? "~0" : "~1"
  )}`;
