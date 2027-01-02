import {
  knownErrorCodeMaxLength,
  knownErrorCodePattern,
  knownErrorMessageMaxLength,
  isKnownErrorCode,
  resourceAliasPattern,
} from "@grasp-os/shared/function-limits";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { jsonPointerPattern } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { sealedBuildLimits } from "@grasp-os/shared/sealed-builds";
import { stableIdPattern } from "@grasp-os/shared/store-limits";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import {
  workflowEventTypeSchema,
  workflowStateKeySchema,
} from "@grasp-os/shared/workflow-resources";
import { maxWorkflowParams } from "@grasp-os/shared/workflows";
import { z } from "zod";

import {
  brainActions,
  filesActions,
  formatLimits,
  stepIdPattern,
  teammateActions,
} from "./format.ts";

// The sealed table: what the generator (generate.ts) writes beside the
// module it generates, and all the run host (core's workflows/sealed-run.ts)
// trusts of a run's build. Its one home, so the generator's types and the
// host's reading are the same thing. It holds exactly what the generator
// writes, nothing more: a table that holds anything else, a construct the
// format doesn't have included, doesn't load (`workflow.version_corrupt`),
// so the host never meets a step it has no rule for.

/** A task's ID: its step's, as the format has it. */
const taskIdSchema = z
  .string()
  .max(formatLimits.idLength)
  .regex(new RegExp(stepIdPattern, "u"));

/** The most loops one inside another a task runs in. */
const maxTaskScopes = formatLimits.depth;

/**
 * A value the host builds or checks a call by: a literal, an expression's
 * slot (any JSON the isolate computed), `Leaf`, or an object (its
 * entries, in order) or array of those.
 */
export type TemplateOf<Leaf> =
  | { literal: Json }
  | { slot: number }
  | Leaf
  | { object: [string, TemplateOf<Leaf>][] }
  | { array: TemplateOf<Leaf>[] };

/** A template of no sensitive parameter: every one but a connection call's arguments. */
export type Template = TemplateOf<never>;

/**
 * A connection call's arguments, the one template that may name a
 * sensitive parameter the host fills in (`{ param }`).
 */
export type ArgumentsTemplate = TemplateOf<{ param: string }>;

/** A template's object and array, of `item`s. */
const composites = <Leaf>(item: z.ZodType<TemplateOf<Leaf>>) =>
  [
    z.strictObject({
      object: z
        .array(
          z.tuple([z.string().max(sealedBuildLimits.templateKeyLength), item])
        )
        .max(sealedBuildLimits.templateItems),
    }),
    z.strictObject({
      array: z.array(item).max(sealedBuildLimits.templateItems),
    }),
  ] as const;

const literalTemplate = z.strictObject({ literal: z.json() });
const slotTemplate = z.strictObject({ slot: z.int().min(0) });

const templateSchema: z.ZodType<Template> = z.lazy(() =>
  z.union([literalTemplate, slotTemplate, ...composites(templateSchema)])
);

const argumentsTemplateSchema: z.ZodType<ArgumentsTemplate> = z.lazy(() =>
  z.union([
    literalTemplate,
    slotTemplate,
    z.strictObject({ param: z.string().min(1).max(64) }),
    ...composites(argumentsTemplateSchema),
  ])
);

const aliasSchema = z.string().regex(resourceAliasPattern);

/** A call task's call, as the host checks and makes it. */
const sealedCallSchema = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("grasp.connector"),
    binding: aliasSchema,
    operation: z.string().min(1).max(256),
    arguments: argumentsTemplateSchema,
    /**
     * The files binding a read that answers a file keeps it in, as a
     * file of the run, and the one a write's attachments are run files of:
     * the build's choice alone, which the call's code must name the same.
     */
    into: aliasSchema.optional(),
    from: aliasSchema.optional(),
  }),
  z.strictObject({
    /** One call on the run's own files, through a files binding. */
    name: z.literal("grasp.files"),
    binding: aliasSchema,
    operation: z.enum(filesActions),
    arguments: templateSchema,
  }),
  z.strictObject({
    /** One recall of the Brain, through a brain binding. */
    name: z.literal("grasp.brain"),
    binding: aliasSchema,
    operation: z.enum(brainActions),
    arguments: templateSchema,
  }),
  z.strictObject({
    name: z.literal("grasp.model"),
    binding: aliasSchema,
    instructions: templateSchema,
    input: templateSchema,
    /** Its output's descriptor: the SDK's native validator reads it. */
    outputSchema: z.json(),
  }),
  z.strictObject({
    // One of an App's queries or mutations (core's workflows/app-calls.ts):
    // the App by its ID and the function by its stable ID, both the
    // document's, never the isolate's; `binding` is the App binding's
    // alias the isolate calls it through.
    name: z.literal("grasp.app"),
    binding: aliasSchema,
    app: z.string().min(1).max(identifierMaxLength),
    function: z.string().regex(stableIdPattern),
    arguments: templateSchema,
  }),
  z.strictObject({
    // One draft asked of a Soul (core's workflows/teammate-calls.ts): the
    // Soul by its ID, the document's, never the isolate's.
    name: z.literal("grasp.teammate"),
    binding: aliasSchema,
    teammate: teammateIdSchema,
    operation: z.enum(teammateActions),
    arguments: templateSchema,
  }),
  z.strictObject({
    name: z.literal("grasp.sleepUntil"),
    timestamp: templateSchema,
  }),
  z.strictObject({
    name: z.literal("grasp.decision"),
    binding: aliasSchema,
    recipients: templateSchema,
    prompt: templateSchema,
    input: templateSchema,
    /**
     * How long it takes answers, sealed only when its step names a
     * timeout: without one, the host waits as long as the run may.
     */
    timeoutMs: z.int().positive().optional(),
  }),
]);

export type SealedCall = z.infer<typeof sealedCallSchema>;

/**
 * An event wait's events, as the host takes them: the first of any of its
 * types sent through its event binding, matched by type alone, or with
 * `match` by the value its task's enter step records (`{ key }`, held to
 * `equals`) at JSON Pointer `field` of the data of an event source's
 * event (core's workflows/event-waits.ts); its output is that event's
 * envelope as the host minted it.
 */
const sealedListenSchema = z.strictObject({
  binding: aliasSchema,
  filters: z
    .array(z.strictObject({ type: workflowEventTypeSchema }))
    .min(1)
    .max(sealedBuildLimits.eventTypes),
  match: z
    .strictObject({
      // A JSON Pointer into the event's data, never its root.
      field: z
        .string()
        .min(2)
        .max(formatLimits.matchFieldLength)
        .regex(jsonPointerPattern),
      equals: templateSchema,
    })
    .optional(),
});

/** A `KnownError` code, as a catch takes one and a raise fails with one. */
const errorCodeSchema = z
  .string()
  .max(knownErrorCodeMaxLength)
  .regex(knownErrorCodePattern);

/**
 * A try task's catch, as the host decides it: the code a failure must
 * have for it to take it (any, without one), the slot of its `when`,
 * which its code decides, and its retry policy, in milliseconds, which
 * the host runs for a failure of a call in its list (a call's `retry`
 * says whether its `when` holds).
 */
const sealedCatchSchema = z.strictObject({
  code: errorCodeSchema.optional(),
  when: z.int().min(0).optional(),
  retry: z
    .strictObject({
      attempts: z.int().min(1).max(5),
      delayMs: z.int().min(0),
      backoff: z.enum(["constant", "linear", "exponential"]),
    })
    .optional(),
});

export type SealedCatch = z.infer<typeof sealedCatchSchema>;

const taskBase = {
  id: taskIdSchema,
  pointer: z.string().max(sealedBuildLimits.pointerLength),
  /**
   * Its engine steps, `<id>:<step>` (from its second run in a loop's
   * items on, `<id>:<step>@<count>`), besides a decision's parts: none
   * for an `if`, a loop, a `try` or a raise, whose flow is the code's.
   */
  steps: z.array(z.enum(["enter", "task"])).max(2),
  /**
   * The loop tasks around it, outermost first: a task in none runs at
   * most once.
   */
  scope: z.array(taskIdSchema).max(maxTaskScopes),
};

/** One task of the module, as the host checks its steps. */
const sealedTaskSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...taskBase,
    kind: z.literal("raise"),
    /**
     * The workflow's own `KnownError` its code throws, literal: a run that
     * fails with a `KnownError` of a code no raise seals fails as the
     * platform's, never with that code.
     */
    error: z.strictObject({
      // Never in a platform namespace: a raise is the workflow's own.
      code: errorCodeSchema.refine((code) => isKnownErrorCode(code)),
      message: z.string().min(1).max(knownErrorMessageMaxLength),
      details: z.json().optional(),
    }),
  }),
  z.strictObject({
    ...taskBase,
    kind: z.literal("try"),
    catch: sealedCatchSchema,
  }),
  z.strictObject({ ...taskBase, kind: z.literal("for") }),
  z.strictObject({ ...taskBase, kind: z.literal("repeat") }),
  /** An early end: its task step records that the run ended there. */
  z.strictObject({ ...taskBase, kind: z.literal("end") }),
  z.strictObject({
    ...taskBase,
    kind: z.literal("wait"),
    /** How long its task step sleeps. */
    milliseconds: z.int().positive(),
  }),
  z.strictObject({
    ...taskBase,
    kind: z.literal("call"),
    call: sealedCallSchema,
    /** The most an attempt of its step may take, from its `timeout`. */
    timeoutMs: z.int().positive().optional(),
    /**
     * What it keeps in its workflow's state once it succeeded, by key: each
     * value's template, as a call's (its expressions' slots, its literals
     * exact), as every later run of the workflow reads it; and the
     * descriptor of the value it takes, which the host holds it to. Only a
     * call that doesn't wait keeps any (`keepsState`), on its task step,
     * its record with `state` beside.
     */
    state: z
      .record(
        workflowStateKeySchema,
        z.strictObject({ template: templateSchema, value: z.json() })
      )
      .refine((state) => Object.keys(state).length <= formatLimits.stateKeys)
      .optional(),
  }),
  z.strictObject({
    ...taskBase,
    kind: z.literal("listen"),
    /** Its deadline: an event wait never waits without one. */
    timeoutMs: z.int().positive(),
    listen: sealedListenSchema,
  }),
]);

export type SealedTask = z.infer<typeof sealedTaskSchema>;

/** A `call` task. */
type CallTask = Extract<SealedTask, { kind: "call" }>;

/**
 * Whether `task` may keep state (`CallTask.state`): a call whose task
 * step records its result, never a sleep or a decision, whose steps record
 * their wait, nor any other kind, whose task step, if any, isn't its
 * result. Its task step is its state step.
 */
export const keepsState = (task: SealedTask): task is CallTask =>
  task.kind === "call" &&
  task.call.name !== "grasp.sleepUntil" &&
  task.call.name !== "grasp.decision";

/** The table, as a build seals it (`tasks.json`). */
export const sealedTableSchema = z.strictObject({
  tasks: z
    .array(sealedTaskSchema)
    .max(sealedBuildLimits.tasks)
    .refine((tasks) =>
      tasks.every(
        (task) =>
          task.kind !== "call" ||
          task.state === undefined ||
          Object.keys(task.state).length === 0 ||
          keepsState(task)
      )
    ),
  /** Whether the workflow returns a result, recorded in `workflow:output`. */
  workflow: z.strictObject({ output: z.boolean() }),
  /** The parameters its code reads: those that aren't sensitive. */
  params: z.array(z.string().min(1).max(64)).max(maxWorkflowParams),
});

export type SealedTable = z.infer<typeof sealedTableSchema>;
