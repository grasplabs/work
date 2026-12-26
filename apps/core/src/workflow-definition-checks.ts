import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { jsonSchemaOf, schemaFromDescriptor } from "@grasp-os/runtime/host";
import type { FunctionManifest } from "@grasp-os/runtime/host";
import { utf8Bytes } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  catalogKeySchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  CatalogBindingKind,
  WorkflowDefinitionProblem,
} from "@grasp-os/shared/workflow-resources";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import type { CheckedWorkflow, Problem } from "@grasp-os/workflow-schema/check";
import { expressionTypeRequest } from "@grasp-os/workflow-schema/expression-scope";
import {
  bindingsOf as documentBindings,
  eachStep,
  formatLimits,
  isSensitive,
} from "@grasp-os/workflow-schema/format";
import type {
  CatalogBinding,
  ConnectionCallStep,
  Step,
  WaitForEventStep,
} from "@grasp-os/workflow-schema/format";
import { z } from "zod";

import {
  checkWorkflowExpressions,
  withinBuildWait,
} from "./apps/versions/builds.ts";
import type { Acting } from "./auth/identity.ts";
import { teammatesNow } from "./teammate-access.ts";
import type { StoredContract } from "./versions.ts";
import { permittedFunctionsOf } from "./workflow-app-functions.ts";
import type { PermittedFunctions } from "./workflow-app-functions.ts";
import { resolveCatalogKeys } from "./workflow-catalog.ts";
import type { ResolvedCatalogContract } from "./workflow-catalog.ts";
import { missingInputs, storedJsonSchema } from "./workflows/call-inputs.ts";
import { filesActionSchemas } from "./workflows/run-files.ts";
import {
  teammateDraftInput,
  writesToNoAddress,
} from "./workflows/teammate-calls.ts";

// What a workflow's definition must be to be published (workflow-resources.ts):
// the profile's own rules, then what only core knows: the catalog contracts
// its bindings name, the App functions and Souls it calls, and the types of
// its expressions. A draft's builder is told the same problems as they write
// (workflow-editor.ts), but not that it has no steps yet (`noStepsProblem`).
// Reads only: nothing here stores a version (workflow-versions.ts).
//
// Threat model, and how each is closed:
//
// - Disclosure through bindings. A workflow binds host catalog contracts,
//   App functions and Souls, never another workflow, so publishing can't
//   probe for one. An App the builder may not use answers as one without
//   the function (workflow-app-functions.ts, `permittedFunctionsOf`), and a
//   Soul is found only where any colleague finds it (`teammatesNow`). A
//   catalog binding is a requirement, never a grant: an admin's approval
//   names what serves it (binding-approvals.ts).

/**
 * A binding as publication resolved it: a host catalog contract by its key
 * and fingerprint, whose serving resource an approval names
 * (binding-approvals.ts).
 */
export interface PinnedBinding {
  alias: string;
  kind: CatalogBindingKind;
  contractId: string;
  fingerprint: string;
}

/**
 * The most a version's contract may take as text: with the definition (at
 * most the profile's 1 MiB) and the manifest (workflow-versions.ts,
 * `manifestMaxBytes`), a version's row stays well within D1's 2 MB.
 */
const contractMaxBytes = 384 * 1024;

/** `text` read as JSON, or undefined when it isn't. */
export const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * The host catalog keys a checked document's bindings name, each once: all
 * of them, since the check holds a document to `formatLimits.bindings`
 * bindings in all (`workflow.too_many_bindings`).
 */
const namedKeys = (checked: CheckedWorkflow): string[] => {
  const keys = new Set<string>();
  for (const binding of Object.values(documentBindings(checked.document))) {
    if (catalogKeySchema.safeParse(binding.contract).success) {
      keys.add(binding.contract);
    }
  }
  return [...keys];
};

const problemsOf = (
  problems: readonly Problem[]
): WorkflowDefinitionProblem[] =>
  problems.map(({ code, message, pointer, remedy }) => ({
    code,
    message,
    pointer,
    remedy,
  }));

export const definitionInvalid = (problems: WorkflowDefinitionProblem[]) =>
  workflowResourceErrors.create("workflow.definition_invalid", {
    // Each problem is a code, a pointer and fixed text: never a value
    // from the definition.
    problems: problems.map((problem) => ({ ...problem })),
  });

/** The types an event wait takes, as a list (`WaitForEventStep.eventType`). */
const eventTypesOf = (step: WaitForEventStep): readonly string[] =>
  typeof step.eventType === "string" ? [step.eventType] : step.eventType;

/** The contract of a checked document: what a caller of it relies on. */
export const contractOf = (checked: CheckedWorkflow): StoredContract => {
  const declared = checked.document.params ?? {};
  const params: StoredContract["params"] = {};
  for (const [name, descriptor] of checked.contract.params) {
    const param = declared[name];
    params[name] = {
      descriptor: z.json().parse(structuredClone(descriptor)),
      label: param?.label ?? name,
      sensitive: param === undefined || isSensitive(param),
    };
  }
  return {
    args: z.json().parse(structuredClone(checked.contract.args)),
    returns: z.json().parse(structuredClone(checked.contract.returns)),
    // Each event wait, by its step's ID: what an App may send the run.
    listens: Object.fromEntries(
      eachStep(checked.document.steps).flatMap(({ step }) =>
        step.type === "waitForEvent"
          ? [[step.id, { alias: step.events, types: [...eventTypesOf(step)] }]]
          : []
      )
    ),
    params,
  };
};

/** Where each catalog kind's binding stands under `bindings`. */
const bindingKeys: Readonly<Record<CatalogBinding["kind"], string>> = {
  model: "model",
  connector: "connectors",
  decision: "decisions",
  event: "events",
  files: "files",
  brain: "brain",
};

/**
 * Where binding `alias`, bound as `binding`, stands in the document:
 * `/bindings/model`, or `/bindings/<kind>/<alias>`.
 */
const bindingPointer = (binding: CatalogBinding, alias: string): string =>
  binding.kind === "model"
    ? "/bindings/model"
    : `/bindings/${bindingKeys[binding.kind]}/${alias}`;

/**
 * The types event wait `step` (at `pointer`) waits for that its binding's
 * event contract doesn't admit: a wait for one would never end but by its
 * timeout. A binding the catalog doesn't have is refused as such.
 */
const eventTypeProblems = (
  step: WaitForEventStep,
  pointer: string,
  bindings: Readonly<Record<string, CatalogBinding>>,
  catalog: ReadonlyMap<string, ResolvedCatalogContract>
): WorkflowDefinitionProblem[] => {
  const contract = catalog.get(bindings[step.events]?.contract ?? "");
  if (contract?.kind !== "event") {
    return [];
  }
  const admitted = contract.contract.events ?? {};
  const listed = typeof step.eventType !== "string";
  const matched = step.match !== undefined;
  return eventTypesOf(step).flatMap((type, index) => {
    const at = `${pointer}/eventType${listed ? `/${index}` : ""}`;
    if (!Object.hasOwn(admitted, type)) {
      return [
        {
          code: "event.unknown_type",
          message: "The event binding's contract admits no event of this type.",
          pointer: at,
          remedy: "Wait for a type its contract's events name.",
        },
      ];
    }
    // A match is decided over outside events alone, an event source's or
    // a connection's (event-waits.ts): a type nothing sends from outside
    // would never match; and one that comes from outside reaches a run
    // only by a match, never whichever run waits first.
    const outside = (each: string) => {
      const ingress = admitted[each]?.ingress;
      return ingress === "webhook" || ingress === "connector";
    };
    const unmatched = (each: string, where: string) =>
      !matched && outside(each)
        ? [
            {
              code: "event.match_required",
              message:
                "A webhook source's or a connection's events reach a run only by a `match` on what the run is waiting for.",
              pointer: where,
              remedy:
                "Give the wait `match`: the field of the event's data, and the value it must have.",
            },
          ]
        : [];
    return matched && !outside(type)
      ? [
          {
            code: "event.match_unsourced",
            message:
              "A wait with `match` takes only events a webhook source sends or a connection reports, and its contract takes this type from elsewhere.",
            pointer: at,
            remedy:
              'Wait for a type the contract takes from a webhook source or a connection (`ingress: "webhook"` or `"connector"`), or leave `match` out.',
          },
        ]
      : unmatched(type, at);
  });
};

/**
 * Where connection call `step` (at `pointer`) keeps a file or attaches
 * run files where its action's contract (`operation`) doesn't answer or
 * take files, as the connector's approval compared with what it serves:
 * refused here rather than at the call.
 */
const fileProblems = (
  step: ConnectionCallStep,
  operation: { answersFile?: true; takesFiles?: true } | undefined,
  pointer: string
): WorkflowDefinitionProblem[] => [
  ...(step.into !== undefined && operation?.answersFile !== true
    ? [
        {
          code: "connector.no_file_answer",
          message: `\`${step.action}\` doesn't answer a file, so nothing is kept \`into\` the run's files.`,
          pointer: `${pointer}/into`,
          remedy:
            "Keep a file only from an action whose contract answers one, or leave `into` out.",
        },
      ]
    : []),
  ...(step.from !== undefined && operation?.takesFiles !== true
    ? [
        {
          code: "connector.takes_no_files",
          message: `\`${step.action}\` attaches no files, so none come \`from\` the run's files.`,
          pointer: `${pointer}/from`,
          remedy:
            "Attach files only to an action whose contract takes them, or leave `from` out.",
        },
      ]
    : []),
];

/**
 * What the format can't check of a document's bindings, against what
 * they resolve to: each binding's contract in the host catalog, of the
 * kind the binding says; and each connector operation a step calls one
 * its contract allows.
 */
const bindingProblems = (
  checked: CheckedWorkflow,
  catalog: ReadonlyMap<string, ResolvedCatalogContract>
): WorkflowDefinitionProblem[] => {
  const problems: WorkflowDefinitionProblem[] = [];
  const bindings = documentBindings(checked.document);
  for (const [alias, binding] of Object.entries(bindings)) {
    const pointer = `${bindingPointer(binding, alias)}/contract`;
    const contract = catalog.get(binding.contract);
    if (contract === undefined || contract.kind !== binding.kind) {
      problems.push({
        code: "binding.unknown_contract",
        message: `The catalog has no ${binding.kind} contract \`${binding.contract}\`.`,
        pointer,
        remedy: "Name a contract of the catalog, of the binding's kind.",
      });
    }
  }
  for (const { step, pointer } of eachStep(checked.document.steps)) {
    if (step.type === "waitForEvent") {
      problems.push(...eventTypeProblems(step, pointer, bindings, catalog));
      continue;
    }
    if (step.type !== "call" || !("connection" in step)) {
      continue;
    }
    const binding = bindings[step.connection];
    const operations =
      binding === undefined
        ? undefined
        : catalog.get(binding.contract)?.contract.operations;
    if (operations !== undefined && !Object.hasOwn(operations, step.action)) {
      problems.push({
        code: "connector.unknown_operation",
        message: `The connection's contract doesn't allow \`${step.action}\`.`,
        pointer: `${pointer}/action`,
        remedy: "Call one of the actions its contract allows.",
      });
      continue;
    }
    problems.push(
      ...fileProblems(
        step,
        Object.hasOwn(operations ?? {}, step.action)
          ? operations?.[step.action]
          : undefined,
        pointer
      )
    );
  }
  return problems;
};

/**
 * Each function `checked`'s App bindings list that its App's current
 * version doesn't give as a query or mutation (`permitted`, by alias):
 * one never given, removed since, an action, or of an App that is gone.
 * A workflow names a function by its ID alone, so nothing it publishes
 * calls what isn't there to call; a removal after publication fails the
 * next call instead (workflows/app-calls.ts).
 */
const appFunctionProblems = (
  checked: CheckedWorkflow,
  permitted: ReadonlyMap<string, ReadonlyMap<string, FunctionManifest>>
): WorkflowDefinitionProblem[] =>
  Object.entries(checked.document.bindings?.apps ?? {}).flatMap(
    ([alias, { functions }]) =>
      Object.keys(functions).flatMap((id) =>
        permitted.get(alias)?.has(id) === true
          ? []
          : [
              {
                code: "workflow.app_function_unavailable",
                message: `\`${alias}\`'s App gives no query or mutation with this ID now.`,
                pointer: `/bindings/apps/${alias}/functions/${id}`,
                remedy:
                  "Name a function the App's current version gives an ID to, or remove the call.",
              },
            ]
      )
  );

/**
 * Each step of `checked` that asks a Soul nobody can give work now: deleted,
 * or paused. It keeps a definition from being published or tested, never from
 * being drawn, to choose another; a run's call decides it again
 * (workflows/teammate-calls.ts).
 */
const teammateProblems = async (
  env: Env,
  checked: CheckedWorkflow
): Promise<WorkflowDefinitionProblem[]> => {
  const souls = checked.document.bindings?.teammates ?? {};
  const found = await teammatesNow(
    env,
    Object.values(souls).map(({ teammate }) => teammate)
  );
  const working = new Set<string>(
    found.flatMap(({ teammateId, state }) =>
      state === "active" ? [teammateId] : []
    )
  );
  return [...eachStep(checked.document.steps)].flatMap(({ step, pointer }) =>
    step.type === "call" &&
    "teammate" in step &&
    !working.has(souls[step.teammate]?.teammate ?? "")
      ? [
          {
            code: "workflow.teammate_unavailable",
            message: `\`${step.id}\` asks a Soul that is paused or no longer there.`,
            pointer: `${pointer}/teammate`,
            remedy: "Choose another Soul, or have its owner wake it up.",
          },
        ]
      : []
  );
};

/** A string literal in a type checker's message: possibly the author's data. */
const quotedLiteral = /"(?:[^"\\]|\\.)*"/gu;

/**
 * Where `checked`'s expressions read what isn't there, or use it as a type
 * it isn't (`input.missing.x`, a number compared with a string), each at
 * its expression's pointer with its line and column: the compiler's typed
 * check (`checkWorkflowExpressions`) against the types the document's
 * schemas declare and its calls' contracts in `catalog` answer. A string
 * literal in the checker's words is left out, as a problem names no value
 * of the definition.
 */
const expressionTypeProblems = async (
  env: Env,
  checked: CheckedWorkflow,
  catalog: ReadonlyMap<string, ResolvedCatalogContract>,
  permitted: ReadonlyMap<string, ReadonlyMap<string, FunctionManifest>>,
  whose: string
): Promise<WorkflowDefinitionProblem[]> => {
  const bindings = documentBindings(checked.document);
  // A `call` step's result, as its call's contract answers it.
  const contractOutputOf = (step: Step) => {
    const called =
      step.type === "call" && "connection" in step ? step : undefined;
    const text =
      called === undefined
        ? undefined
        : catalog.get(bindings[called.connection]?.contract ?? "")?.contract
            .operations?.[called.action]?.output;
    // A contract whose output isn't a descriptor the SDK reads (one stated
    // as a JSON Schema) leaves the step untyped, as the check passes what
    // it can't know.
    let descriptor: ValueDescriptor | undefined;
    try {
      descriptor =
        text === undefined ? text : schemaFromDescriptor(text).descriptor;
    } catch {
      descriptor = undefined;
    }
    return descriptor;
  };
  // An App's function's, as its App's current version declares what it
  // returns (untyped where it declares nothing).
  const outputOf = (step: Step) =>
    step.type === "call" && "app" in step
      ? (permitted.get(step.app)?.get(step.function)?.returns ?? undefined)
      : contractOutputOf(step);
  const { scope, expressions } = expressionTypeRequest(checked, outputOf);
  if (Object.keys(expressions).length === 0) {
    return [];
  }
  // As the generated module's build (workflow-builds.ts): a check past the
  // build wait, or one its isolate gave up on, is the platform's to
  // finish, never the definition's fault, so the publication or the
  // draft's check is refused as one to try again. A late check runs on
  // and is cached for it.
  let typed: Awaited<ReturnType<typeof checkWorkflowExpressions>> | "late";
  try {
    typed = await withinBuildWait(
      env,
      async () => await checkWorkflowExpressions(env, scope, expressions, whose)
    );
  } catch (error) {
    if (isExpectedError(error)) {
      throw error;
    }
    log.warn("workflow.expression_check_unfinished", errorFields(error));
    typed = "late";
  }
  if (typed === "late") {
    throw workflowResourceErrors.create("workflow.build_slow");
  }
  // Its scope is the platform's own text: a problem there is the
  // platform's, as a generated module that doesn't build is.
  if (typed.scope.length > 0) {
    log.error("workflow.expression_scope_failed", {
      diagnostics: typed.scope.length,
      message: typed.scope[0]?.message.slice(0, 300),
    });
    throw workflowResourceErrors.create("workflow.build_failed");
  }
  return Object.entries(typed.expressions).flatMap(([pointer, errors]) =>
    errors.map(({ code, message, line, column }) => ({
      code: "expression.type",
      message: `${message.replaceAll(quotedLiteral, "a string")} (${code}, line ${line}, column ${column})`,
      pointer: `${pointer}/$expr`,
      remedy:
        "Read only what the workflow's schemas and its calls' contracts declare, as the types they declare.",
    }))
  );
};

/**
 * What keeps a definition that passes every other check from being
 * published: no step after its start, so a run of it does nothing. A
 * draft may have none while it is written; a version may not.
 */
const noStepsProblem: WorkflowDefinitionProblem = {
  code: "workflow.no_steps",
  message: "The workflow has no steps after its start.",
  pointer: "/steps",
  remedy: "Add a step after its start.",
};

/**
 * What each call of `checked` still needs: the fields it must be given and
 * isn't, of its connector operation's contract, its files action, its App's
 * function or its Soul (`missingInputs`), and an address where one is
 * written out. A step only just added has them all to fill in, so they
 * keep a definition from running, never from being drawn.
 */
const incompleteCalls = (
  checked: CheckedWorkflow,
  catalog: ReadonlyMap<string, ResolvedCatalogContract>,
  permitted: PermittedFunctions
): WorkflowDefinitionProblem[] => {
  const bindings = documentBindings(checked.document);
  const inputOf = (step: Step): unknown => {
    if (step.type !== "call") {
      return undefined;
    }
    if ("connection" in step) {
      const operations = catalog.get(bindings[step.connection]?.contract ?? "")
        ?.contract.operations;
      const text =
        operations !== undefined && Object.hasOwn(operations, step.action)
          ? operations[step.action]?.input
          : undefined;
      return text === undefined ? undefined : storedJsonSchema(text);
    }
    if ("files" in step) {
      return filesActionSchemas(step.action).input;
    }
    if ("teammate" in step) {
      return teammateDraftInput;
    }
    const args =
      "app" in step
        ? permitted.get(step.app)?.get(step.function)?.args
        : undefined;
    // Its own check fills a default in, so none is asked for.
    return args === undefined ? undefined : jsonSchemaOf(args);
  };
  return [...eachStep(checked.document.steps)].flatMap(({ step, pointer }) => [
    ...missingInputs(
      inputOf(step),
      step.type === "call" ? (step.args ?? {}) : {},
      `${pointer}/args`
    ).map(({ name, pointer: at }) => ({
      code: "call.missing_input",
      message: `\`${step.id}\` needs \`${name}\`.`,
      pointer: at,
      remedy: "Give it a value, or one from an earlier step.",
    })),
    ...(step.type === "call" &&
    "teammate" in step &&
    writesToNoAddress(step.args)
      ? [
          {
            code: "call.invalid_address",
            message: `\`${step.id}\` writes to something that is no email address.`,
            pointer: `${pointer}/args/to`,
            remedy:
              "Give `to` one whole email address, or one from an earlier step.",
          },
        ]
      : []),
  ]);
};

/** How `inspectDefinition` checks a definition, past what it always checks. */
export interface Inspection {
  /** Its text parsed already. */
  parsed?: unknown;
  /** Its Apps' functions as `by` may use them, when read already. */
  read?: PermittedFunctions;
  /** Whether it must have a step (`noStepsProblem`): to publish it, not to save it. */
  requireSteps?: boolean;
}

/**
 * `definition` checked for publication by `by`: it is at most a
 * definition's bytes (`formatLimits.bytes`), workflow/1
 * (`checkWorkflow`), and its bindings resolve against the host's catalog
 * (`bindingProblems`); with `requireSteps`, last, it has a step. Returns
 * it with what each binding resolved to and what its early ends and calls
 * still need (`CheckedWorkflow.incomplete`, `incompleteCalls`,
 * `teammateProblems`), or its problems.
 */
export const inspectDefinition = async (
  env: Env,
  /** Who saves or publishes it: the Apps it names are read as they may use them. */
  by: Acting | undefined,
  definition: string,
  /** Whose definition it is: the workflow's ID, or a blueprint's. */
  whose: string,
  { parsed, read, requireSteps = false }: Inspection = {}
): Promise<
  | {
      ok: true;
      checked: CheckedWorkflow;
      bindings: PinnedBinding[];
      incomplete: WorkflowDefinitionProblem[];
    }
  | { ok: false; problems: WorkflowDefinitionProblem[] }
> => {
  // Measured as text, before it is parsed: a definition saved some other
  // way than its draft's edits (a blueprint's) is held to it too.
  if (utf8Bytes(definition) > formatLimits.bytes) {
    return {
      ok: false,
      problems: [
        {
          code: "workflow.too_large",
          message: "A workflow is at most 1 MiB of UTF-8.",
          pointer: "",
          remedy: "Make the workflow smaller: move large constants into data.",
        },
      ],
    };
  }
  const json = parsed ?? parsedJson(definition);
  if (json === undefined) {
    return {
      ok: false,
      problems: [
        {
          code: "schema.invalid",
          message: "The definition isn't JSON.",
          pointer: "",
          remedy: "Write the workflow as a JSON document.",
        },
      ],
    };
  }
  const result = checkWorkflow(json, { draft: true });
  if (!result.ok) {
    return { ok: false, problems: problemsOf(result.problems) };
  }
  const checked = result.workflow;
  const catalog = await resolveCatalogKeys(env, namedKeys(checked));
  const unresolved = bindingProblems(checked, catalog);
  if (unresolved.length > 0) {
    return { ok: false, problems: unresolved };
  }
  // Its contract must fit a version's row, checked here so a draft that
  // passes is one that publishes (workflow-editor.ts).
  if (utf8Bytes(canonicalJson(contractOf(checked))) > contractMaxBytes) {
    return {
      ok: false,
      problems: [
        {
          code: "contract.too_large",
          message:
            "The workflow's args, returns and parameter schemas together are larger than a version may hold.",
          pointer: "/args",
          remedy: "Keep the schemas smaller: move large constants into data.",
        },
      ],
    };
  }
  const bindings: PinnedBinding[] = [];
  for (const [alias, binding] of Object.entries(
    documentBindings(checked.document)
  )) {
    const contract = catalog.get(binding.contract);
    if (contract === undefined) {
      throw new Error(`Binding ${alias} resolved outside the catalog`);
    }
    bindings.push({
      alias,
      kind: contract.kind,
      contractId: contract.key,
      fingerprint: contract.fingerprint,
    });
  }
  bindings.sort((a, b) => (a.alias < b.alias ? -1 : 1));
  const permitted =
    read ??
    (await permittedFunctionsOf(env, by, checked.document.bindings?.apps));
  const unoffered = appFunctionProblems(checked, permitted);
  if (unoffered.length > 0) {
    return { ok: false, problems: unoffered };
  }
  const mistyped = await expressionTypeProblems(
    env,
    checked,
    catalog,
    permitted,
    whose
  );
  if (mistyped.length > 0) {
    return { ok: false, problems: mistyped };
  }
  if (requireSteps && checked.document.steps.length === 0) {
    return { ok: false, problems: [noStepsProblem] };
  }
  return {
    ok: true,
    checked,
    bindings,
    incomplete: [
      ...problemsOf(checked.incomplete),
      ...incompleteCalls(checked, catalog, permitted),
      ...(await teammateProblems(env, checked)),
    ],
  };
};

/**
 * `definition` checked for publication (`inspectDefinition`, as `inspection`
 * says): refused as `workflow.definition_invalid` with its problems
 * otherwise.
 */
export const checkDefinition = async (
  env: Env,
  by: Acting,
  definition: string,
  whose: string,
  inspection: Inspection
): Promise<{
  checked: CheckedWorkflow;
  bindings: PinnedBinding[];
}> => {
  const inspected = await inspectDefinition(
    env,
    by,
    definition,
    whose,
    inspection
  );
  if (!inspected.ok) {
    throw definitionInvalid(inspected.problems);
  }
  if (inspected.incomplete.length > 0) {
    throw definitionInvalid(inspected.incomplete);
  }
  return { checked: inspected.checked, bindings: inspected.bindings };
};
