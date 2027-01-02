import type { ValueDescriptor, ValueSchema } from "@grasp-os/runtime/app";
import { checkExpression } from "@grasp-os/runtime/check";
import type {
  ExpressionErrorCode,
  ExpressionRead,
  RuntimeName,
} from "@grasp-os/runtime/check";
import {
  knownErrorProblemOf,
  CompactDescriptorError,
  descriptorFromCompact,
  readValueSchema,
} from "@grasp-os/runtime/host";
import { canonicalJson, isPlainObject } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { sealedBuildLimits } from "@grasp-os/shared/sealed-builds";
import { passedBound, plainDataBounds } from "@grasp-os/shared/value-bounds";
import { durationMs } from "@grasp-os/shared/workflow-durations";
import { maxCandidateFixtures } from "@grasp-os/shared/workflow-resources";
import type { z } from "zod";

import {
  aiAlias,
  aliasedBindings,
  bindingsOf,
  brainDefaultAlias,
  eachStep,
  expressionRoots,
  formatLimits,
  inboxRoot,
  isSensitive,
  isValueList,
  memberPathsOf,
  pointerJoin,
  stepHasResult,
  guardNamesOf,
  idAliases,
} from "./format.ts";
import type {
  CatalogBinding,
  Descriptor,
  ExpressionRoot,
  StateWrites,
  Step,
  Value,
  WorkflowDocument,
} from "./format.ts";
import { workflowSchema } from "./schema.ts";
import type { Rule } from "./schema.ts";

// Checking a workflow in workflow/1: first its depth, without
// recursion, then against its Zod schema (schema.ts), each refusal a
// problem with the code and remedy its rule declares, then for what no
// schema says, and nothing more:
//
// - step IDs unique in the workflow, each step's engine names its own;
// - every expression checked where it stands (`@grasp-os/runtime/check`): it reads
//   only the results of steps that ran before it, in its own list or a
//   list around it (exactly what JavaScript's block scope gives the
//   generated `const`s) and that have one (`stepHasResult`), declared
//   parameters that aren't sensitive, `error` only in a catch,
//   `inbox.<alias>` only of a declared event binding (whether its
//   contract takes email replies is publication's to check, against the
//   catalog), and `output` (the step's own result) only in a step's
//   `state`; `state` it reads anywhere, a key no run kept yet
//   `undefined`;
// - each binding's alias once, whatever its kind, and never `ai` but
//   for the workflow's one model;
// - at most one `try` whose catch retries around any step, so the host
//   knows which policy a failure is retried by;
// - `state` only on a step that keeps it (`stateStepTypes`), writing only
//   keys the workflow declares, a literal value of its key's schema (an
//   expression's value the generated code checks as the step records
//   it); what the state holds in all is the run host's cap (64 KB), which
//   only a run can reach;
// - a sensitive parameter only as a whole argument of a connector call,
//   which the host fills in and the run's code never sees;
// - each step's binding declared, of the kind the step calls;
// - a raise's code the workflow's own, never in a platform namespace;
// - every value's schema (args, returns, answers, state, parameters) a
//   compact descriptor the SDK reads (`descriptorFromCompact`), defaults
//   included;
// - lists nested at most `formatLimits.depth` deep, and at most
//   `formatLimits.steps` steps in all;
// - what it generates within what a sealed build holds
//   (`sealedBuildLimits`): each expression's code and pointer, their
//   number, and every duration at most a year.
//
// What it answers is what the generator needs (generate.ts): the document,
// each expression's code, each sensitive placeholder and each generate
// step's answer descriptor, by JSON Pointer.

/** Why a value's schema was refused. */
type SchemaProblemCode =
  | "schema.invalid"
  | "schema.invalid_default"
  | "schema.too_large";

/** Why a workflow was refused, stable for whoever fixes it. */
export type ProblemCode =
  | ExpressionErrorCode
  | SchemaProblemCode
  | "workflow.too_deep"
  | "workflow.too_large"
  | "workflow.version"
  | "workflow.unknown_property"
  | "workflow.missing_property"
  | "workflow.wrong_type"
  | "workflow.unknown_step_type"
  | "workflow.not_allowed"
  | "workflow.out_of_bounds"
  | "workflow.invalid_id"
  | "workflow.reserved_id"
  | "workflow.invalid_name"
  | "workflow.invalid_alias"
  | "workflow.invalid_event_type"
  | "workflow.invalid_duration"
  | "workflow.invalid_contract"
  | "workflow.wait_kind"
  | "workflow.call_kind"
  | "workflow.unknown_action"
  | "workflow.state_not_allowed"
  | "workflow.invalid_state_key"
  | "workflow.undeclared_state_key"
  | "workflow.state_type"
  | "workflow.result_type"
  | "workflow.invalid"
  | "workflow.duplicate_id"
  | "workflow.duplicate"
  | "workflow.too_many_steps"
  | "workflow.lists_too_deep"
  | "workflow.unknown_binding"
  | "workflow.binding_kind"
  | "workflow.duplicate_alias"
  | "workflow.too_many_bindings"
  | "workflow.retry_nested"
  | "workflow.unreadable"
  | "workflow.sensitive"
  | "workflow.expression_too_long"
  | "workflow.pointer_too_long"
  | "workflow.arguments_too_deep"
  | "workflow.too_many_expressions"
  | "workflow.duration_too_long"
  | "workflow.reserved_error_code"
  | "workflow.invalid_error"
  | "end.missing_result";

/** A problem with a workflow: what, where it is, and how to fix it. */
export interface Problem {
  readonly code: ProblemCode;
  readonly pointer: string;
  readonly message: string;
  readonly remedy: string;
}

/** An expression that passed every check. */
export interface CheckedCode {
  /** Its source, as written. */
  readonly source: string;
  /** Its code to emit. */
  readonly code: string;
  /** The helpers its code calls, which the module imports. */
  readonly uses: ReadonlySet<RuntimeName>;
}

/** A workflow that passed every check, and what generating it takes. */
export interface CheckedWorkflow {
  /** The exact canonical JSON parsed for generation and stored by a version. */
  readonly text: string;
  readonly document: WorkflowDocument;
  /** Each expression, by the pointer of its `{ $expr }`. */
  readonly expressions: ReadonlyMap<string, CheckedCode>;
  /** Each sensitive parameter a connector call passes, by its pointer. */
  readonly placeholders: ReadonlyMap<string, string>;
  /** Each generate step's answer, as an SDK descriptor, by its step's pointer. */
  readonly answers: ReadonlyMap<string, ValueDescriptor>;
  /**
   * What a caller relies on, as SDK descriptors: what starts a run (an
   * empty object when the document declares no `args`), what it ends
   * with (null when it declares no `returns`), and each parameter's value,
   * its default in it.
   */
  readonly contract: {
    readonly args: ValueDescriptor;
    readonly returns: ValueDescriptor;
    readonly params: ReadonlyMap<string, ValueDescriptor>;
  };
  /**
   * Each declared key of the state, as an SDK descriptor: what the
   * generated code and the host hold a kept value to, as this check holds
   * a literal one.
   */
  readonly state: ReadonlyMap<string, ValueDescriptor>;
  /** Every root its expressions read: what the generated handler binds. */
  readonly roots: ReadonlySet<string>;
  /** The roots each expression reads, by the pointer of its `{ $expr }`. */
  readonly reads: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * What its early ends still lack of the result they must give: always
   * empty but for a draft's check, which draws it so it can be filled in.
   */
  readonly incomplete: readonly Problem[];
}

export type CheckResult =
  | { readonly ok: true; readonly workflow: CheckedWorkflow }
  | { readonly ok: false; readonly problems: readonly Problem[] };

/** Most problems reported: the rest are the same kind of news. */
const maxProblems = 50;

const join = (pointer: string, ...parts: (string | number)[]): string => {
  let joined = pointer;
  for (const part of parts) {
    joined = pointerJoin(joined, part);
  }
  return joined;
};

const isExpression = (value: unknown): value is { $expr: string } =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.hasOwn(value, "$expr");

const sensitivePattern = /^\s*params\.(?<name>[a-z][A-Za-z0-9]*)\s*$/u;

/** A schema issue, as Zod reports one, with the value it is about. */
type Issue = z.core.$ZodIssue;

/** Whether `params`, a refusal's, is the rule it refused by (schema.ts). */
const isRule = (params: unknown): params is Rule =>
  typeof params === "object" &&
  params !== null &&
  "code" in params &&
  "remedy" in params &&
  typeof params.remedy === "string";

/**
 * Why a descriptor was refused, by the code `descriptorFromCompact` (or the
 * compact form's schema, `compactDescriptorZod`) refused it with.
 */
const descriptorProblemOf = (
  code: unknown
): { code: SchemaProblemCode; remedy: string } => {
  if (
    code === "definition.invalid_default" ||
    code === "definition.default_with_optional"
  ) {
    return {
      code: "schema.invalid_default",
      remedy: "Give a default the schema itself accepts.",
    };
  }
  if (code === "definition.too_large") {
    return {
      code: "schema.too_large",
      remedy: "Nest it less deep, or declare less: split it up.",
    };
  }
  return {
    code: "schema.invalid",
    remedy:
      'Write it as `v` declares it, e.g. `{ "kind": "string", "max": 200 }` for `v.string().max(200)`.',
  };
};

/** A Zod issue's path as a JSON Pointer. */
const pointerOf = (path: readonly PropertyKey[]): string =>
  join("", ...path.map(String));

/** What a bound's remedy says, by what is bounded and which way. */
const boundRemedy = ({ code, origin }: Issue & { origin?: string }): string => {
  if (origin === "string") {
    return code === "too_big"
      ? "Shorten it to the length the message gives."
      : "Give it some text.";
  }
  if (origin === "array") {
    return code === "too_big"
      ? "Keep it to the number of items the message gives."
      : "Give at least the number of items the message gives.";
  }
  return "Give a number in the range the message gives.";
};

/**
 * Whether `issues`, a union member's, refuse the value's own type at its
 * place: the member is for values of another type, so not the one meant.
 */
const refusesType = (issues: readonly Issue[]): boolean =>
  issues.some(
    (issue) =>
      issue.path.length === 0 &&
      (issue.code === "invalid_type" ||
        (issue.code === "invalid_union" && issue.errors.every(refusesType)))
  );

/**
 * The problems `issue`, under `at`, says: a rule's by its code and remedy
 * (schema.ts, `Rule`), a descriptor's by its own code, and Zod's own by
 * what they are. Of a union (a value: an expression, a scalar, a list or
 * an object), those of the member of the value's own type.
 */
const problemsOf = (issue: Issue, at: readonly PropertyKey[]): Problem[] => {
  const path = [...at, ...issue.path];
  const said = (
    code: ProblemCode,
    remedy: string,
    message = issue.message,
    pointer = pointerOf(path)
  ): Problem[] => [{ code, pointer, message, remedy }];
  // What holds a value that isn't there names it as missing.
  const missing = (): Problem[] => {
    const key = String(path.at(-1));
    return said(
      "workflow.missing_property",
      `Add \`${key}\`.`,
      `\`${key}\` is missing.`,
      pointerOf(path.slice(0, -1))
    );
  };
  const wrongType = (): Problem[] =>
    said("workflow.wrong_type", "Give a value of the type the message names.");
  if (issue.code === "custom") {
    if (isRule(issue.params)) {
      return said(issue.params.code, issue.params.remedy);
    }
    const { code, remedy } = descriptorProblemOf(issue.params?.code);
    return said(code, remedy);
  }
  const isMissing =
    issue.input === undefined && typeof path.at(-1) === "string";
  if (issue.code === "invalid_type") {
    return isMissing ? missing() : wrongType();
  }
  if (issue.code === "unrecognized_keys") {
    return issue.keys.flatMap((key) =>
      said(
        "workflow.unknown_property",
        "Remove it, or name it as the format does.",
        `\`${key}\` isn't a property here.`,
        pointerOf([...path, key])
      )
    );
  }
  if (issue.code === "too_big" || issue.code === "too_small") {
    return said("workflow.out_of_bounds", boundRemedy(issue));
  }
  if (issue.code === "invalid_value") {
    return said(
      "workflow.not_allowed",
      "Use one of the values the format allows here."
    );
  }
  if (issue.code === "invalid_key") {
    return issue.issues.flatMap((inner) => problemsOf(inner, path));
  }
  if (issue.code === "invalid_union" && issue.discriminator !== undefined) {
    // A descriptor's `kind`, which tells its kinds apart: none, or none of
    // them.
    return isPlainObject(issue.input) &&
      Object.hasOwn(issue.input, issue.discriminator)
      ? said(
          "workflow.not_allowed",
          "Use one of the values the format allows here."
        )
      : missing();
  }
  if (issue.code === "invalid_union") {
    if (isMissing) {
      return missing();
    }
    const meant = issue.errors.filter((member) => !refusesType(member));
    return meant.length === 1
      ? (meant[0] ?? []).flatMap((inner) => problemsOf(inner, path))
      : wrongType();
  }
  return said("workflow.invalid", "Write it as the format describes it.");
};

/** After the depth check, before Zod records can silently drop a key. */
const unsupportedField = (value: unknown): string[] | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  if (Object.hasOwn(value, "__proto__")) {
    return ["__proto__"];
  }
  for (const [key, member] of Object.entries(value)) {
    const path = unsupportedField(member);
    if (path !== undefined) {
      return [key, ...path];
    }
  }
  return undefined;
};

/**
 * What is wrong with `json`'s shape: too deep or too large to be applied
 * a schema to (Zod recurses), or what its schema refuses, the first
 * problem at each place.
 */
const shapeProblems = (json: unknown): Problem[] => {
  const passed = passedBound([json], {
    depth: formatLimits.documentDepth,
    size: plainDataBounds.size,
  });
  if (passed === "depth") {
    return [
      {
        code: "workflow.too_deep",
        pointer: "",
        message: `A workflow nests at most ${formatLimits.documentDepth} levels deep.`,
        remedy:
          "Flatten its values, or move a deep value into the run's input.",
      },
    ];
  }
  if (passed !== undefined) {
    return [
      {
        code: "workflow.too_large",
        pointer: "",
        message: "Not a workflow document: too large, or not JSON.",
        remedy: "Send the workflow as parsed JSON.",
      },
    ];
  }
  const path = unsupportedField(json);
  if (path !== undefined) {
    return [
      {
        code: "workflow.unknown_property",
        pointer: pointerOf(path),
        message: "A workflow cannot hold a field named `__proto__`.",
        remedy: "Rename or remove the field.",
      },
    ];
  }
  const parsed = workflowSchema.safeParse(json, { reportInput: true });
  const problems = new Map<string, Problem>();
  for (const problem of (parsed.error?.issues ?? []).flatMap((issue) =>
    problemsOf(issue, [])
  )) {
    if (!problems.has(problem.pointer)) {
      problems.set(problem.pointer, problem);
    }
  }
  return [...problems.values()];
};

interface Walk {
  readonly document: WorkflowDocument;
  /** Every binding, by alias, as the host binds it. */
  readonly bindings: Readonly<Record<string, CatalogBinding>>;
  /** Every step's ID, nested ones included: an expression's roots. */
  readonly stepIds: ReadonlySet<string>;
  /** The steps with a result, by ID. */
  readonly resultSteps: ReadonlySet<string>;
  readonly params: ReadonlySet<string>;
  readonly sensitive: ReadonlySet<string>;
  readonly ids: Set<string>;
  /**
   * Each raise's code: a run fails with the raise its code names, so one
   * code is one raise (a run's trace marks that raise).
   */
  readonly raises: Set<string>;
  /**
   * Each connection's actions by the member path a call reads them by
   * (`memberPathsOf`, as the generated code does), so no two read alike.
   */
  readonly members: Map<string, Map<string, string>>;
  /** `memberPathsOf` the document: each connection's actions' member paths. */
  readonly memberPaths: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly problems: Problem[];
  /** What early ends still lack (`CheckedWorkflow.incomplete`). */
  readonly incomplete: Problem[];
  readonly expressions: Map<string, CheckedCode>;
  readonly placeholders: Map<string, string>;
  readonly answers: Map<string, ValueDescriptor>;
  /** How many array and object literals each expression nests, by pointer. */
  readonly literals: Map<string, number>;
  /** Every root an expression reads, anywhere. */
  readonly roots: Set<string>;
  /** The roots each expression reads, by pointer. */
  readonly reads: Map<string, ReadonlySet<string>>;
  /** Each declared key of the state, by its compiled schema. */
  readonly state: Map<string, ValueSchema<unknown, unknown>>;
  /** What a run ends with, compiled: none when its schema was refused. */
  returns: ValueSchema<unknown, unknown> | undefined;
  count: number;
}

/**
 * Where an expression stands: the steps that ran, a catch's error, a
 * loop's item, a step's own result in its `state`, and whether a `try`
 * around it retries.
 */
interface Place {
  readonly steps: ReadonlySet<string>;
  readonly error: boolean;
  readonly item: boolean;
  readonly current: boolean;
  readonly output: boolean;
  readonly retrying: boolean;
}

const problem = (
  walk: Walk,
  pointer: string,
  code: ProblemCode,
  message: string,
  remedy: string
): void => {
  walk.problems.push({ code, pointer, message, remedy });
};

/**
 * Why `read` may not be read where it stands, if it may not: a step that
 * has no result, or didn't run before it in its list or a list around it,
 * or a parameter not declared or sensitive, or an inbox of no event
 * binding.
 */
const refusalOf = (
  walk: Walk,
  read: ExpressionRead,
  place: Place
): { message: string; remedy: string } | undefined => {
  const [first] = read.path;
  if (walk.stepIds.has(read.root)) {
    if (!walk.resultSteps.has(read.root)) {
      return {
        message: `\`${read.root}\` has no result to read. Use a call, generate, decide, waitForEvent or value step, or a forEach or repeat with collect.`,
        remedy: "Read the result of a step that has one.",
      };
    }
    if (!place.steps.has(read.root)) {
      return {
        message: `\`${read.root}\` reads only a step that ran before it, in its own list or a list around it.`,
        remedy: "Read a step earlier in its list, or in a list around it.",
      };
    }
  }
  if (read.root === inboxRoot) {
    const binding =
      typeof first === "string" && Object.hasOwn(walk.bindings, first)
        ? walk.bindings[first]
        : undefined;
    if (binding?.kind !== "event") {
      return {
        message:
          "`inbox.<alias>` reads the reply address of a declared event binding.",
        remedy: "Name an event binding the workflow declares.",
      };
    }
  }
  if (
    read.root === "params" &&
    (typeof first !== "string" || !walk.params.has(first))
  ) {
    return {
      message:
        "`params.<name>` reads a declared parameter that isn't sensitive.",
      remedy:
        "Declare the parameter with `sensitive: false`, or pass a sensitive one whole as a connection call's argument.",
    };
  }
  return undefined;
};

const checkExpressionAt = (
  walk: Walk,
  expression: { $expr: string },
  pointer: string,
  place: Place
): void => {
  const at = join(pointer, "$expr");
  // Its pointer, as the host seals it: long keys around it make it long.
  if (pointer.length > sealedBuildLimits.pointerLength) {
    problem(
      walk,
      at,
      "workflow.pointer_too_long",
      `Its place is further in than the ${sealedBuildLimits.pointerLength} characters of pointer a sealed expression has.`,
      "Shorten the keys of the objects around it."
    );
    return;
  }
  const inScope: Readonly<Record<ExpressionRoot, boolean>> = {
    inbox: true,
    state: true,
    error: place.error,
    item: place.item,
    current: place.current,
    output: place.output,
  };
  const checked = checkExpression(expression.$expr, {
    roots: [
      ...expressionRoots.filter((root) => inScope[root]),
      ...walk.stepIds,
    ],
  });
  if (!checked.ok) {
    for (const { code, message, fix } of checked.errors) {
      problem(walk, at, code, message, fix);
    }
    return;
  }
  walk.literals.set(pointer, checked.literalDepth);
  const readRoots = new Set<string>();
  for (const read of checked.reads) {
    walk.roots.add(read.root);
    readRoots.add(read.root);
  }
  walk.reads.set(pointer, readRoots);
  const refusals = new Map(
    checked.reads.flatMap((read) => {
      const refusal = refusalOf(walk, read, place);
      return refusal === undefined ? [] : [[refusal.message, refusal]];
    })
  );
  for (const { message, remedy } of refusals.values()) {
    problem(walk, at, "workflow.unreadable", message, remedy);
  }
  // Its code as the host seals it: the source of a long chain of reads
  // lowers to code several times as long.
  if (checked.code.length > sealedBuildLimits.expressionLength) {
    problem(
      walk,
      at,
      "workflow.expression_too_long",
      `Its code would be longer than the ${sealedBuildLimits.expressionLength} characters a sealed expression has.`,
      "Shorten it, or split it across steps."
    );
    return;
  }
  if (refusals.size === 0) {
    walk.expressions.set(pointer, {
      source: checked.source,
      code: checked.code,
      uses: checked.uses,
    });
  }
};

/**
 * Checks the expressions in `value`; a sensitive parameter is allowed as a
 * whole value only where `sensitive` says (a connector call's arguments).
 */
const checkValue = (
  walk: Walk,
  value: Value | undefined,
  pointer: string,
  place: Place,
  sensitive: boolean
): void => {
  if (value === undefined || value === null || typeof value !== "object") {
    return;
  }
  if (isExpression(value)) {
    const named = sensitivePattern.exec(value.$expr)?.groups?.name;
    if (named !== undefined && walk.sensitive.has(named)) {
      if (sensitive) {
        walk.placeholders.set(pointer, named);
      } else {
        problem(
          walk,
          join(pointer, "$expr"),
          "workflow.sensitive",
          `\`params.${named}\` is sensitive: only a connection call's argument may pass it, as a whole value.`,
          "Pass it whole as a connection call's argument, or declare the parameter with `sensitive: false`."
        );
      }
      return;
    }
    checkExpressionAt(walk, value, pointer, place);
    return;
  }
  if (isValueList(value)) {
    for (const [index, item] of value.entries()) {
      checkValue(walk, item, join(pointer, index), place, sensitive);
    }
    return;
  }
  const fields: Readonly<Record<string, Value>> = value;
  for (const [key, item] of Object.entries(fields)) {
    checkValue(walk, item, join(pointer, key), place, sensitive);
  }
};

/**
 * How many objects and arrays `value`, at `pointer`, nests at least: an
 * expression as many as its own literals nest (what it reads may nest
 * more, which only the run knows). Measured without recursion.
 */
const nestingOf = (
  walk: Walk,
  value: Value,
  pointer: string,
  countLeaves: boolean
): number => {
  let deepest = 0;
  const pending: [Value, number, string][] = [[value, 0, pointer]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [held, level, at] = next;
    if (countLeaves) {
      deepest = Math.max(deepest, level + 1);
    }
    if (isExpression(held)) {
      deepest = Math.max(deepest, level + (walk.literals.get(at) ?? 0));
    } else if (held !== null && typeof held === "object") {
      deepest = Math.max(deepest, level + 1);
      for (const [key, item] of Object.entries(held)) {
        pending.push([item, level + 1, join(at, key)]);
      }
    }
  }
  return deepest;
};

/**
 * Refuses a call's part `value` at `pointer`, inside `around` objects
 * of the call, nested deeper than the host takes a call's arguments; with
 * `around` 2, a value nested deeper than the host takes one (`valueDepth`):
 * a decision's input, a state value. After its expressions are checked,
 * whose literals it counts.
 */
const checkCallDepth = (
  walk: Walk,
  value: Value | undefined,
  pointer: string,
  around: number,
  measure: "containers" | "levels" = "containers"
): void => {
  const most = sealedBuildLimits.callDepth - around;
  if (
    value !== undefined &&
    nestingOf(walk, value, pointer, measure === "levels") > most
  ) {
    problem(
      walk,
      pointer,
      "workflow.arguments_too_deep",
      measure === "levels"
        ? `A workflow value here can have at most ${most} levels, including its last value.`
        : `Nests deeper than the ${most} objects and lists a call takes here.`,
      "Flatten it: its lists and objects, and those its expressions write."
    );
  }
};

/** Refuses `duration` at `pointer` past what the engine sleeps. */
const checkDuration = (
  walk: Walk,
  duration: string | undefined,
  pointer: string
): void => {
  const ms = duration === undefined ? undefined : durationMs(duration);
  if (ms !== undefined && ms > sealedBuildLimits.deadlineMs) {
    problem(
      walk,
      pointer,
      "workflow.duration_too_long",
      "Longer than a year.",
      "Give a duration of at most 365 days (52 weeks)."
    );
  }
};

/** What the Brain's alias binds when no binding is declared under it. */
const brainByDefault: CatalogBinding = { kind: "brain", contract: "" };

/**
 * The binding `alias`, at `pointer`, names, if it is of one of
 * `kinds`; `under` says where the step's kind is declared.
 */
const bindingFor = (
  walk: Walk,
  alias: string,
  kinds: readonly CatalogBinding["kind"][],
  under: string,
  pointer: string
): CatalogBinding | undefined => {
  const declared = Object.hasOwn(walk.bindings, alias)
    ? walk.bindings[alias]
    : undefined;
  // An App's binding or a Soul's is none `bindingsOf` returns, but holds its
  // alias all the same: none of these steps calls it. (One a binding shares
  // is refused as a duplicate alias already.)
  const byId =
    declared === undefined
      ? idAliases(walk.document.bindings ?? {}).find(
          (held) => held.alias === alias
        )
      : undefined;
  if (byId !== undefined) {
    problem(
      walk,
      pointer,
      "workflow.binding_kind",
      `\`${alias}\` is ${byId.kind === "apps" ? "an App" : "a Soul"} binding; this step calls ${kinds.join(" or ")}.`,
      `Name a binding under \`bindings.${under}\`.`
    );
    return undefined;
  }
  // The Brain's reads, by its own alias, need no declaration: a binding
  // declared under it, of any kind, wins.
  const binding =
    declared === undefined &&
    alias === brainDefaultAlias &&
    kinds.includes("brain")
      ? brainByDefault
      : declared;
  if (binding === undefined) {
    problem(
      walk,
      pointer,
      "workflow.unknown_binding",
      `No binding is named \`${alias}\`.`,
      `Declare it under \`bindings.${under}\`, or name one that is.`
    );
    return undefined;
  }
  if (!kinds.includes(binding.kind)) {
    problem(
      walk,
      pointer,
      "workflow.binding_kind",
      `\`${alias}\` is a ${binding.kind} binding; this step calls ${kinds.join(" or ")}.`,
      `Name a binding under \`bindings.${under}\`.`
    );
    return undefined;
  }
  return binding;
};

/** What a workflow that declares no `args` takes: an object of no fields. */
const noArgs: Descriptor = { kind: "object", fields: {} };

/** What a workflow that declares no `returns` ends with: null. */
const noReturns: Descriptor = { kind: "null" };

/** `descriptor` at `pointer` as the SDK's schema, or its problem reported. */
const compiledSchema = (
  walk: Walk,
  descriptor: Descriptor,
  pointer: string
): ValueSchema<unknown, unknown> | undefined => {
  try {
    return readValueSchema(descriptorFromCompact(descriptor));
  } catch (error) {
    if (!(error instanceof CompactDescriptorError)) {
      throw error;
    }
    const { code, remedy } = descriptorProblemOf(error.code);
    problem(walk, join(pointer, ...error.path), code, error.message, remedy);
    return undefined;
  }
};

const checkSchema = (
  walk: Walk,
  descriptor: Descriptor,
  pointer: string
): ValueDescriptor | undefined =>
  compiledSchema(walk, descriptor, pointer)?.descriptor;

/** Whether `value` holds no expression anywhere: JSON as written. */
const isLiteral = (value: Value): value is Value & Json => {
  if (value === null || typeof value !== "object") {
    return true;
  }
  if (isExpression(value)) {
    return false;
  }
  const items: readonly Value[] = isValueList(value)
    ? value
    : Object.values(value);
  return items.every(isLiteral);
};

/**
 * Why `value`, a literal, isn't of `schema`, if it isn't: the first issue
 * the SDK's validator finds, where in the value it is.
 */
const unfitOf = (
  schema: ValueSchema<unknown, unknown>,
  value: Json,
  at: readonly (string | number)[] = []
): string | undefined => {
  const result = schema["~standard"].validate(value);
  if (result instanceof Promise || result.issues === undefined) {
    return undefined;
  }
  const [issue] = result.issues;
  const path = [...at, ...(issue?.path ?? [])].join(".");
  return `${path === "" ? "" : `\`${path}\`: `}${issue?.message ?? "not of its schema"}`;
};

/**
 * Checks what a step keeps in its state: each value where the step
 * stands, its own result in scope as `output`.
 */
const checkState = (
  walk: Walk,
  state: StateWrites | undefined,
  pointer: string,
  place: Place
): void => {
  for (const [key, value] of Object.entries(state ?? {})) {
    const at = join(pointer, "state", key);
    const schema = walk.state.get(key);
    const declared = Object.hasOwn(walk.document.state ?? {}, key);
    if (!declared) {
      problem(
        walk,
        at,
        "workflow.undeclared_state_key",
        `The workflow keeps no \`${key}\` in its state.`,
        "Declare it under the workflow's `state`, with its schema, or write a key that is."
      );
      continue;
    }
    const unfit =
      schema !== undefined && isLiteral(value)
        ? unfitOf(schema, value)
        : undefined;
    if (unfit !== undefined) {
      problem(
        walk,
        at,
        "workflow.state_type",
        `Not of \`${key}\`'s schema: ${unfit}`,
        `Write a value of the schema the workflow's \`state\` declares for \`${key}\`, or change that schema.`
      );
      continue;
    }
    checkValue(walk, value, at, { ...place, output: true }, false);
    // Held as a value is: no deeper than one the host takes.
    checkCallDepth(walk, value, at, 2);
  }
};

/**
 * A raise's error must be one `KnownError` builds, by `KnownError`'s own rules:
 * its code in no platform namespace (`connect.*`, `workflow.*`, ...),
 * which a catch reads as the platform's, its message and details within
 * their bounds. One it can't build would throw a `TypeError` in the run
 * instead of the declared error, which no catch of its code takes.
 */
const checkRaise = (
  walk: Walk,
  step: Extract<Step, { type: "raise" }>,
  pointer: string
): void => {
  const { code, message, details } = step.error;
  const invalid = knownErrorProblemOf(code, message, details);
  if (invalid?.part === "code") {
    problem(
      walk,
      join(pointer, "error", "code"),
      "workflow.reserved_error_code",
      "A raise names an error code in one of the platform's namespaces.",
      "Name the workflow's own code, such as `invoice.rejected`."
    );
  } else if (invalid !== undefined) {
    problem(
      walk,
      join(pointer, "error", invalid.part),
      "workflow.invalid_error",
      `A raise's error ${invalid.reason}`,
      invalid.part === "message"
        ? "Shorten the message: it is counted in UTF-16 code units, so an emoji counts as two."
        : "Keep only what a catch needs to decide, as plain JSON."
    );
  }
  if (walk.raises.has(code)) {
    problem(
      walk,
      join(pointer, "error", "code"),
      "workflow.duplicate",
      `Another raise names \`${code}\`: a run that fails with \`${code}\` could be either.`,
      "Give each raise its own code."
    );
  }
  walk.raises.add(code);
};

/**
 * A call of an App's function: its App declared under `bindings.apps`,
 * and the function one that binding lists by its ID, so a run calls
 * only what the document declares and an admin may grant.
 */
const checkAppCall = (
  walk: Walk,
  step: Extract<Step, { type: "call"; app: string }>,
  pointer: string
): void => {
  const apps = walk.document.bindings?.apps ?? {};
  const declared = Object.hasOwn(apps, step.app) ? apps[step.app] : undefined;
  if (declared === undefined) {
    problem(
      walk,
      join(pointer, "app"),
      "workflow.unknown_binding",
      `No App binding is named \`${step.app}\`.`,
      "Declare the App under `bindings.apps`, or name one that is."
    );
    return;
  }
  if (!Object.hasOwn(declared.functions, step.function)) {
    problem(
      walk,
      join(pointer, "function"),
      "workflow.unknown_binding",
      `\`${step.app}\` lists no function \`${step.function}\`.`,
      `List the function by its ID under \`bindings.apps.${step.app}.functions\`.`
    );
  }
};

/** A Soul's draft: the Soul declared under `bindings.teammates`. */
const checkTeammateCall = (
  walk: Walk,
  step: Extract<Step, { type: "call"; teammate: string }>,
  pointer: string
): void => {
  if (!Object.hasOwn(walk.document.bindings?.teammates ?? {}, step.teammate)) {
    problem(
      walk,
      join(pointer, "teammate"),
      "workflow.unknown_binding",
      `No Soul binding is named \`${step.teammate}\`.`,
      "Declare the Soul under `bindings.teammates`, or name one that is."
    );
  }
};

/**
 * Refuses two functions of one App binding whose paths are one
 * member, or one a member of the other (`notes` and `notes.create`), as
 * `ctx.apps.<alias>` reads them: each function is one member; two App
 * bindings of one App, whose functions would then be two members of
 * one grant; and more functions in all than a test run answers.
 */
const checkAppMembers = (walk: Walk): void => {
  const apps = walk.document.bindings?.apps ?? {};
  const aliasOf = new Map<string, string>();
  // What a test run answers: each binding of every other kind (`model` and
  // the Souls among them), and each App function, so a workflow that
  // publishes can always be test-run.
  const bound =
    Object.keys(walk.bindings).length +
    Object.keys(walk.document.bindings?.teammates ?? {}).length;
  let count = bound;
  for (const [alias, { app, functions }] of Object.entries(apps)) {
    count += Object.keys(functions).length;
    const first = aliasOf.get(app);
    if (first === undefined) {
      aliasOf.set(app, alias);
    } else {
      problem(
        walk,
        join("/bindings/apps", alias, "app"),
        "workflow.duplicate",
        `\`${first}\` names this App already.`,
        `List every function of the App under \`${first}\`.`
      );
    }
  }
  // Past it on the other bindings alone, `checkAliases` says so.
  if (count > maxCandidateFixtures && bound <= maxCandidateFixtures) {
    problem(
      walk,
      "/bindings/apps",
      "workflow.out_of_bounds",
      `A workflow holds at most ${maxCandidateFixtures} bindings and App functions in all, as a test run answers them.`,
      "Call fewer functions, or split the work across workflows."
    );
  }
  for (const [alias, { functions }] of Object.entries(apps)) {
    const seen = new Set<string>();
    for (const [id, path] of Object.entries(functions)) {
      const clashes = [...seen].some(
        (other) =>
          other === path ||
          other.startsWith(`${path}.`) ||
          path.startsWith(`${other}.`)
      );
      if (clashes) {
        problem(
          walk,
          join("/bindings/apps", alias, "functions", id),
          "workflow.duplicate",
          `Two of \`${alias}\`'s functions would be the same member, \`${path}\`.`,
          "List each function once, by its own path."
        );
      }
      seen.add(path);
    }
  }
};

const checkCall = (
  walk: Walk,
  step: Extract<Step, { type: "call" }>,
  pointer: string,
  place: Place
): void => {
  const connection = "connection" in step;
  if (connection) {
    bindingFor(
      walk,
      step.connection,
      ["connector"],
      "connectors",
      join(pointer, "connection")
    );
    const member =
      walk.memberPaths.get(step.connection)?.get(step.action) ?? step.action;
    const actions =
      walk.members.get(step.connection) ?? new Map<string, string>();
    const other = actions.get(member);
    if (other !== undefined && other !== step.action) {
      problem(
        walk,
        join(pointer, "action"),
        "workflow.duplicate",
        `\`${step.action}\` and \`${other}\` read as the same member of \`${step.connection}\`.`,
        "Call one of them only, or through a connection of its own."
      );
    }
    // A member is a function or holds others, never both: `notes` and
    // `notes.add` can't both be members of one connection.
    const nesting = [...actions].find(
      ([path]) => path.startsWith(`${member}.`) || member.startsWith(`${path}.`)
    );
    if (nesting !== undefined) {
      problem(
        walk,
        join(pointer, "action"),
        "workflow.duplicate",
        `\`${step.action}\` and \`${nesting[1]}\` read as a member of \`${step.connection}\` and a member of that member.`,
        "Call one of them only, or through a connection of its own."
      );
    }
    actions.set(member, step.action);
    walk.members.set(step.connection, actions);
    // Where a read keeps its file and where a write's attachments come
    // from: each a files binding of the workflow's. Whether the action
    // answers or takes files is its contract's, checked as it publishes.
    for (const key of ["into", "from"] as const) {
      const files = step[key];
      if (files !== undefined) {
        bindingFor(walk, files, ["files"], "files", join(pointer, key));
      }
    }
  } else if ("files" in step) {
    bindingFor(walk, step.files, ["files"], "files", join(pointer, "files"));
  } else if ("brain" in step) {
    bindingFor(walk, step.brain, ["brain"], "brain", join(pointer, "brain"));
  } else if ("app" in step) {
    checkAppCall(walk, step, pointer);
  } else {
    checkTeammateCall(walk, step, pointer);
  }
  checkDuration(walk, step.timeout, join(pointer, "timeout"));
  checkValue(walk, step.args, join(pointer, "args"), place, connection);
  // A file a read keeps could hold a sensitive parameter it passed, and the
  // run reads a kept file whole: no read that passes one keeps a file.
  const args = join(pointer, "args");
  if (
    connection &&
    step.into !== undefined &&
    [...walk.placeholders.keys()].some(
      (at) => at === args || at.startsWith(`${args}/`)
    )
  ) {
    problem(
      walk,
      join(pointer, "into"),
      "workflow.sensitive",
      "A call that passes a sensitive parameter keeps no file: the file could hold it.",
      "Leave `into` out, or pass the call no sensitive parameter."
    );
  }
  checkCallDepth(walk, step.args, join(pointer, "args"), 0);
  checkState(walk, step.state, pointer, place);
};

const checkGenerate = (
  walk: Walk,
  step: Extract<Step, { type: "generate" }>,
  pointer: string,
  place: Place
): void => {
  if (walk.document.bindings?.model === undefined) {
    problem(
      walk,
      pointer,
      "workflow.unknown_binding",
      "A generate step asks the workflow's model, and it declares none.",
      "Declare its model under `bindings.model`."
    );
  }
  checkDuration(walk, step.timeout, join(pointer, "timeout"));
  checkValue(
    walk,
    step.instructions,
    join(pointer, "instructions"),
    place,
    false
  );
  checkValue(walk, step.input, join(pointer, "input"), place, false);
  // A model call sends `{ instructions, input }`: one object around each.
  checkCallDepth(walk, step.instructions, join(pointer, "instructions"), 1);
  checkCallDepth(walk, step.input, join(pointer, "input"), 1);
  const answer = checkSchema(walk, step.returns, join(pointer, "returns"));
  if (answer !== undefined) {
    walk.answers.set(pointer, answer);
  }
  checkState(walk, step.state, pointer, place);
};

/** A part of a result: its key, its schema and what stands there, if anything. */
type ResultPart = readonly [string | number, ValueDescriptor, Value?];

/**
 * The parts of `value`, of `descriptor`, each checked on its own: an
 * object's fields, and the items of a list or record that holds an
 * expression. None where a run alone can tell what fits.
 */
const partsOf = (descriptor: ValueDescriptor, value: Value): ResultPart[] => {
  if (value === null || typeof value !== "object") {
    return [];
  }
  if (isValueList(value)) {
    return descriptor.kind === "array"
      ? value.map((item: Value, index) => [index, descriptor.item, item])
      : [];
  }
  const given: Readonly<Record<string, Value>> = value;
  if (descriptor.kind === "object") {
    return Object.entries(descriptor.fields).map(([name, field]) => [
      name,
      field,
      Object.hasOwn(given, name) ? given[name] : undefined,
    ]);
  }
  return descriptor.kind === "record"
    ? Object.entries(given).map(([name, item]) => [
        name,
        descriptor.value,
        item,
      ])
    : [];
};

/**
 * Why what `value` writes out, at `path` of a result, isn't of
 * `descriptor`, if it isn't: each part of it that holds no expression, as
 * an expression's value is only known at run time. A required field it
 * lacks goes to `lacks` where that is given.
 */
const unfitPartOf = (
  descriptor: ValueDescriptor,
  value: Value,
  path: readonly (string | number)[],
  lacks?: (path: readonly (string | number)[]) => void
): string | undefined => {
  if (isExpression(value)) {
    return undefined;
  }
  const fields =
    descriptor.kind === "object" && isPlainObject(value)
      ? descriptor.fields
      : undefined;
  if (fields === undefined && isLiteral(value)) {
    const schema = readValueSchema(descriptor);
    return unfitOf(schema, value, path);
  }
  const unknown =
    fields === undefined
      ? undefined
      : Object.keys(value ?? {}).find((name) => !Object.hasOwn(fields, name));
  if (unknown !== undefined) {
    return `\`${[...path, unknown].join(".")}\` isn't one of its fields.`;
  }
  for (const [key, part, held] of partsOf(descriptor, value)) {
    const at = [...path, key];
    if (held !== undefined) {
      const unfit = unfitPartOf(part, held, at, lacks);
      if (unfit !== undefined) {
        return unfit;
      }
    } else if (part.presence === "required") {
      if (lacks === undefined) {
        return `\`${at.join(".")}\` is missing.`;
      }
      lacks(at);
    }
  }
  return undefined;
};

/**
 * What a run ends with, `result` at `pointer`: what it writes out must fit
 * `returns` before any step can run. An expression's value is checked at
 * run time.
 */
const checkResult = (
  walk: Walk,
  result: Value,
  pointer: string,
  place: Place,
  lacks?: (path: readonly (string | number)[]) => void
): void => {
  const unfit =
    walk.returns === undefined
      ? undefined
      : unfitPartOf(walk.returns.descriptor, result, [], lacks);
  if (unfit !== undefined) {
    problem(
      walk,
      pointer,
      "workflow.result_type",
      `The result doesn't match \`returns\`: ${unfit}`,
      "Change the result or its declared schema."
    );
  }
  checkValue(walk, result, pointer, place, false);
};

/**
 * An early end gives a result only where the workflow declares one. What it
 * still lacks of it leaves the workflow incomplete (`CheckedWorkflow`).
 */
const checkEnd = (
  walk: Walk,
  step: Extract<Step, { type: "end" }>,
  pointer: string,
  place: Place
): void => {
  const at = join(pointer, "result");
  if (walk.document.returns === undefined) {
    if (step.result !== undefined) {
      problem(
        walk,
        at,
        "workflow.not_allowed",
        "The workflow declares no `returns`, so it ends with no result.",
        "Remove `result`, or declare `returns` and the workflow's own `result`."
      );
    }
    return;
  }
  const lacks = (path: readonly (string | number)[]): void => {
    walk.incomplete.push({
      code: "end.missing_result",
      pointer: join(at, ...path),
      message: `\`${step.id}\` needs \`${["result", ...path].join(".")}\`.`,
      remedy: "Give it a value of the shape `returns` declares.",
    });
  };
  if (step.result === undefined) {
    lacks([]);
  } else {
    checkResult(walk, step.result, at, place, lacks);
  }
};

/** A list of steps' checks, as `checkSteps` makes them (lists nest). */
type ListCheck = (
  steps: readonly Step[],
  pointer: string,
  place: Place
) => ReadonlySet<string>;

const checkTry = (
  walk: Walk,
  step: Extract<Step, { type: "try" }>,
  pointer: string,
  place: Place,
  list: ListCheck
): void => {
  const retries = step.catch.retry !== undefined;
  if (retries && place.retrying) {
    problem(
      walk,
      join(pointer, "catch", "retry"),
      "workflow.retry_nested",
      "A try that retries stands inside another that retries: a failure would have two policies.",
      "Retry in one of them only, the inner or the outer."
    );
  }
  list(step.try, join(pointer, "try"), {
    ...place,
    retrying: place.retrying || retries,
  });
  const caught: Place = { ...place, error: true };
  const at = join(pointer, "catch");
  if (step.catch.when !== undefined) {
    checkExpressionAt(walk, step.catch.when, join(at, "when"), caught);
  }
  if (step.catch.retry !== undefined) {
    checkDuration(walk, step.catch.retry.delay, join(at, "retry", "delay"));
  }
  if (step.catch.retry?.when !== undefined) {
    checkExpressionAt(
      walk,
      step.catch.retry.when,
      join(at, "retry", "when"),
      caught
    );
  }
  if (step.catch.do !== undefined) {
    list(step.catch.do, join(at, "do"), caught);
  }
};

const checkLoop = (
  walk: Walk,
  step: Extract<Step, { type: "forEach" | "repeat" }>,
  pointer: string,
  place: Place,
  list: ListCheck
): void => {
  const inside: Place =
    step.type === "repeat"
      ? { ...place, current: true }
      : { ...place, item: true };
  if (step.type === "forEach") {
    checkExpressionAt(walk, step.items, join(pointer, "items"), place);
    if (step.while !== undefined) {
      checkExpressionAt(walk, step.while, join(pointer, "while"), inside);
    }
  } else if (step.initial !== undefined) {
    const at = join(pointer, "initial");
    checkValue(walk, step.initial, at, place, false);
    checkCallDepth(walk, step.initial, at, 2, "levels");
  }
  const afterDo = {
    ...inside,
    steps: list(step.do, join(pointer, "do"), inside),
  };
  if (step.type === "repeat") {
    checkExpressionAt(walk, step.until, join(pointer, "until"), afterDo);
    if (step.next !== undefined) {
      const at = join(pointer, "next");
      checkValue(walk, step.next, at, afterDo, false);
      checkCallDepth(walk, step.next, at, 2, "levels");
    }
  }
  if (step.collect !== undefined) {
    const at = join(pointer, "collect");
    checkValue(walk, step.collect, at, afterDo, false);
    // The list adds one level to a value. Unlike the host's call
    // template, expressionValue counts the leaf as a level too.
    checkCallDepth(walk, step.collect, at, 3, "levels");
  }
};

const checkStep = (
  walk: Walk,
  step: Step,
  pointer: string,
  place: Place,
  list: ListCheck
): void => {
  if (walk.ids.has(step.id)) {
    problem(
      walk,
      join(pointer, "id"),
      "workflow.duplicate_id",
      `Two steps are \`${step.id}\`.`,
      "Give each step an ID of its own."
    );
  }
  walk.ids.add(step.id);
  if (step.if !== undefined) {
    checkExpressionAt(walk, step.if, join(pointer, "if"), place);
  }
  switch (step.type) {
    case "call": {
      checkCall(walk, step, pointer, place);
      break;
    }
    case "generate": {
      checkGenerate(walk, step, pointer, place);
      break;
    }
    case "decide": {
      // The schema holds the recipients' and prompt's literals to their
      // shapes; what an expression gives the host holds as it decides.
      bindingFor(
        walk,
        step.decision,
        ["decision"],
        "decisions",
        join(pointer, "decision")
      );
      for (const field of ["recipients", "prompt", "input"] as const) {
        checkValue(walk, step[field], join(pointer, field), place, false);
      }
      // Held as a value is: no deeper than one the host takes.
      checkCallDepth(walk, step.input, join(pointer, "input"), 2);
      checkDuration(walk, step.timeout, join(pointer, "timeout"));
      break;
    }
    case "wait": {
      if ("until" in step) {
        checkExpressionAt(walk, step.until, join(pointer, "until"), place);
      } else {
        checkDuration(walk, step.for, join(pointer, "for"));
      }
      break;
    }
    case "waitForEvent": {
      // Whether its contract admits each type is publication's to check,
      // against the catalog, as every binding's contract is.
      bindingFor(
        walk,
        step.events,
        ["event"],
        "events",
        join(pointer, "events")
      );
      if (step.match !== undefined) {
        checkValue(
          walk,
          step.match.equals,
          join(pointer, "match", "equals"),
          place,
          false
        );
      }
      checkDuration(walk, step.timeout, join(pointer, "timeout"));
      break;
    }
    case "if": {
      checkExpressionAt(
        walk,
        step.condition,
        join(pointer, "condition"),
        place
      );
      list(step.then, join(pointer, "then"), place);
      if (step.else !== undefined) {
        list(step.else, join(pointer, "else"), place);
      }
      break;
    }
    case "try": {
      checkTry(walk, step, pointer, place, list);
      break;
    }
    case "forEach":
    case "repeat": {
      checkLoop(walk, step, pointer, place, list);
      break;
    }
    case "raise": {
      checkRaise(walk, step, pointer);
      break;
    }
    case "end": {
      checkEnd(walk, step, pointer, place);
      break;
    }
    case "value": {
      const at = join(pointer, "value");
      checkValue(walk, step.value, at, place, false);
      // Held as a value is: no deeper than one the host takes.
      checkCallDepth(walk, step.value, at, 2);
      break;
    }
    default: {
      step satisfies never;
    }
  }
};

/**
 * Checks a list of steps: each sees the steps of the lists around it that
 * ran before it, and its own list's before it; never one nested in an
 * earlier step's lists, which may not have run.
 */
const checkSteps = (
  walk: Walk,
  steps: readonly Step[],
  pointer: string,
  place: Place,
  depth: number
): ReadonlySet<string> => {
  if (depth > formatLimits.depth) {
    problem(
      walk,
      pointer,
      "workflow.lists_too_deep",
      `Lists nest at most ${formatLimits.depth} deep.`,
      "Move the inner steps out to a list further out."
    );
    return place.steps;
  }
  // Passed as it is, not copied for each step: `checkStep` runs to its end
  // before the next step adds to it, nothing keeps it, and a nested list
  // copies it for its own.
  const ran = new Set(place.steps);
  for (const [index, step] of steps.entries()) {
    walk.count += 1;
    checkStep(
      walk,
      step,
      join(pointer, index),
      { ...place, steps: ran },
      (inner, at, around) => checkSteps(walk, inner, at, around, depth + 1)
    );
    if (stepHasResult(step)) {
      ran.add(step.id);
    }
  }
  return ran;
};

/**
 * Refuses a step whose ID is the name the generated code gives a try's
 * guard (`guardNamesOf`: its retry's, or whether it takes a failure
 * before a retry further out): the two would be one name in one scope.
 */
const checkGuardNames = (walk: Walk): void => {
  const taken = new Set(guardNamesOf(walk.document.steps));
  for (const { step, pointer } of eachStep(walk.document.steps)) {
    if (taken.has(step.id)) {
      problem(
        walk,
        join(pointer, "id"),
        "workflow.duplicate_id",
        `\`${step.id}\` is the name of a try's guard.`,
        "Give the step another ID."
      );
    }
  }
};

/**
 * Refuses an alias declared under two kinds, and `ai` under any kind but
 * the workflow's one model: each alias is one member of `ctx` and one
 * binding of the run.
 */
const checkAliases = (walk: Walk): void => {
  const bindings = walk.document.bindings ?? {};
  const seen = new Set<string>(bindings.model === undefined ? [] : [aiAlias]);
  const aliased = aliasedBindings(bindings);
  // The schema bounds each kind; the run binds them all together, and the
  // host looks up no more contracts than this for one document.
  const count =
    aliased.length + Object.keys(bindings.teammates ?? {}).length + seen.size;
  if (count > formatLimits.bindings) {
    problem(
      walk,
      "/bindings",
      "workflow.too_many_bindings",
      `The workflow declares ${count} bindings, every kind's together (\`model\` is one); at most ${formatLimits.bindings} are allowed.`,
      "Drop the bindings its steps don't use, or split the workflow."
    );
  }
  for (const { kind, alias } of [...idAliases(bindings), ...aliased]) {
    if (seen.has(alias) || alias === aiAlias) {
      problem(
        walk,
        join("/bindings", kind, alias),
        "workflow.duplicate_alias",
        `\`${alias}\` names another binding already${alias === aiAlias ? ": `ai` is the workflow's model" : ""}.`,
        "Give each binding an alias of its own."
      );
    }
    seen.add(alias);
  }
};

/**
 * Whether `descriptor` holds a value anywhere in it: a default, a literal,
 * an enum's values or a number its bounds pin (`min` equal to `max`), any
 * of which would put a value in the document.
 */
const holdsValue = (descriptor: ValueDescriptor): boolean => {
  const pending = [descriptor];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const pinned =
      next.kind === "number" && next.min !== undefined && next.min === next.max;
    if (
      next.presence === "default" ||
      next.kind === "literal" ||
      next.kind === "enum" ||
      pinned
    ) {
      return true;
    }
    if (next.kind === "object") {
      pending.push(...Object.values(next.fields));
    } else if (next.kind === "array") {
      pending.push(next.item);
    } else if (next.kind === "record") {
      pending.push(next.value);
    } else if (next.kind === "union") {
      pending.push(...next.members);
    }
  }
  return false;
};

/**
 * Every step's ID in `document`, nested ones included, and those of the
 * steps with a result: one walk of its steps.
 */
const stepIdsOf = (
  document: WorkflowDocument
): Pick<Walk, "stepIds" | "resultSteps"> => {
  const stepIds = new Set<string>();
  const resultSteps = new Set<string>();
  for (const { step } of eachStep(document.steps)) {
    stepIds.add(step.id);
    if (stepHasResult(step)) {
      resultSteps.add(step.id);
    }
  }
  return { stepIds, resultSteps };
};

/** Each parameter's type, as an SDK descriptor; a sensitive one's holds no value. */
const checkParams = (walk: Walk): Map<string, ValueDescriptor> => {
  const paramDescriptors = new Map<string, ValueDescriptor>();
  for (const [name, param] of Object.entries(walk.document.params ?? {})) {
    const descriptor = checkSchema(
      walk,
      param.type,
      join("/params", name, "type")
    );
    if (
      descriptor !== undefined &&
      isSensitive(param) &&
      holdsValue(descriptor)
    ) {
      problem(
        walk,
        join("/params", name, "type"),
        "workflow.sensitive",
        "A sensitive parameter's type holds a value: a default, a literal or an enum's values.",
        "Leave its type without a default, a literal or an enum, so its value is set only where parameter values are kept; or declare it with `sensitive: false`."
      );
    } else if (descriptor !== undefined) {
      paramDescriptors.set(name, descriptor);
    }
  }
  return paramDescriptors;
};

/**
 * Checks `json`, a workflow's document as parsed JSON. What an early end
 * still lacks refuses it, but as a `draft`, which passes with that beside
 * it (`CheckedWorkflow.incomplete`) for whoever asks to refuse.
 */
export const checkWorkflow = (
  json: unknown,
  { draft = false }: { readonly draft?: boolean } = {}
): CheckResult => {
  const shape = shapeProblems(json);
  if (shape.length > 0) {
    return { ok: false, problems: shape.slice(0, maxProblems) };
  }
  // SAFETY: the schema accepted this JSON without transforms. Generate
  // from the same key order and number representation a version reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const text = canonicalJson(json as Json);
  // SAFETY: canonical JSON preserves the shape accepted by workflowSchema.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const document = JSON.parse(text) as WorkflowDocument;
  const params = document.params ?? {};
  const walk: Walk = {
    document,
    bindings: bindingsOf(document),
    ...stepIdsOf(document),
    params: new Set(
      Object.entries(params)
        .filter(([, param]) => !isSensitive(param))
        .map(([name]) => name)
    ),
    sensitive: new Set(
      Object.entries(params)
        .filter(([, param]) => isSensitive(param))
        .map(([name]) => name)
    ),
    ids: new Set(),
    raises: new Set(),
    members: new Map(),
    memberPaths: memberPathsOf(document),
    problems: [],
    incomplete: [],
    expressions: new Map(),
    placeholders: new Map(),
    answers: new Map(),
    literals: new Map(),
    roots: new Set(),
    reads: new Map(),
    state: new Map(),
    returns: undefined,
    count: 0,
  };
  const paramDescriptors = checkParams(walk);
  checkAliases(walk);
  checkAppMembers(walk);
  checkGuardNames(walk);
  const args = checkSchema(walk, document.args ?? noArgs, "/args");
  for (const [key, schema] of Object.entries(document.state ?? {})) {
    const compiled = compiledSchema(walk, schema, join("/state", key));
    if (compiled !== undefined) {
      walk.state.set(key, compiled);
    }
  }
  const top: Place = {
    steps: new Set(),
    error: false,
    item: false,
    current: false,
    output: false,
    retrying: false,
  };
  // Before the steps: an early end's result is held to it too.
  walk.returns = compiledSchema(
    walk,
    document.returns ?? noReturns,
    document.returns === undefined ? "" : "/returns"
  );
  const steps = checkSteps(walk, document.steps, "/steps", top, 1);
  if (walk.count > formatLimits.steps) {
    problem(
      walk,
      "/steps",
      "workflow.too_many_steps",
      `A workflow has at most ${formatLimits.steps} steps in all.`,
      "Split it into workflows of their own."
    );
  }
  if (document.result !== undefined) {
    checkResult(walk, document.result, "/result", { ...top, steps });
  }
  if (walk.expressions.size > sealedBuildLimits.expressions) {
    problem(
      walk,
      "",
      "workflow.too_many_expressions",
      `A workflow has at most ${sealedBuildLimits.expressions} expressions in all.`,
      "Compute a list in one expression rather than each of its items."
    );
  }
  if (!draft) {
    walk.problems.push(...walk.incomplete);
  }
  if (
    walk.problems.length > 0 ||
    args === undefined ||
    walk.returns === undefined
  ) {
    return { ok: false, problems: walk.problems.slice(0, maxProblems) };
  }
  return {
    ok: true,
    workflow: {
      text,
      document,
      expressions: walk.expressions,
      placeholders: walk.placeholders,
      answers: walk.answers,
      contract: {
        args,
        returns: walk.returns.descriptor,
        params: paramDescriptors,
      },
      state: new Map(
        [...walk.state].map(([key, schema]) => [key, schema.descriptor])
      ),
      roots: walk.roots,
      reads: walk.reads,
      incomplete: walk.incomplete.slice(0, maxProblems),
    },
  };
};
