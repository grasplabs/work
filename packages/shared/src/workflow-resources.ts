import { z } from "zod";

import type { BusinessProcess } from "./business-processes.ts";
import { askLine } from "./chat.ts";
import { connectorContractIdSchema } from "./connect.ts";
import { defineErrorFamily } from "./errors.ts";
import type { EventSourcesApi } from "./event-sources.ts";
import { chatIdSchema, identifierSchema, workspaceIdSchema } from "./ids.ts";
import type { Json } from "./json.ts";
import type { SubscriptionApi } from "./pages.ts";
import { platformLimits } from "./platform-limits.ts";
import type { RunFileListing } from "./run-files.ts";
import { isEventType } from "./sealed-builds.ts";
import type { MemberRole, SubjectMembersApi } from "./subject-members.ts";
import type {
  WorkflowCandidateTrace,
  WorkflowDiagram,
  WorkflowRunTrace,
} from "./workflow-diagrams.ts";
import type {
  ListedTrigger,
  WorkflowTriggersApi,
} from "./workflow-triggers.ts";
import type { RunAiProviderWait } from "./workflows.ts";

// Independent workflows (platform specification 3, 13.2 and 24): a
// workflow is a resource of its own, with its own owner, members and
// versions, never part of an App. An App, an agent, a trigger or the
// system may later start one; none of them owns it, and grouping it with
// an App in the product gives nothing. Each version is one validated
// definition (workflow/1), published once and never changed.

/**
 * The namespace of every workflow in a deployment's registry. The host
 * selects it: a definition must name it, and naming it grants nothing.
 */
export const workflowNamespace = "workspace";

/** What a workflow resource's name matches (`workflowNameSchema`). */
export const workflowNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/**
 * A workflow resource's name: lowercase kebab-case. Fixed when the
 * resource is created and never given to another resource, deleted ones
 * included.
 */
export const workflowNameSchema = z
  .string()
  .regex(
    workflowNamePattern,
    "Lowercase letters, digits and dashes, starting and ending with a letter or digit"
  );

export const workflowTitleMaxLength = 100;

/**
 * The name people give a workflow, shown where its `name` would be:
 * trimmed, then one line a person reads as what it is, by the rule for
 * what the agent asks (`askLine`): something that shows, and nothing drawn
 * as nothing outside a standard emoji, so it never reads as empty or as
 * another text than it is. Nothing references a workflow by it; `name`
 * stays the key.
 */
export const workflowTitleSchema = z
  .string()
  .trim()
  .pipe(askLine(workflowTitleMaxLength));

/** What a workflow is called where people read it: its title, or its name. */
export const workflowLabel = (workflow: {
  name: string;
  title: string | null;
}): string => workflow.title ?? workflow.name;

export const workflowResourceErrors = defineErrorFamily({
  "workflow.resource_invalid": "That isn't a valid request for a workflow.",
  "workflow.resource_unavailable":
    "This workflow doesn't exist or was deleted.",
  "workflow.name_taken":
    "Another workflow has this name, or a deleted workflow still holds it. Choose another name.",
  "workflow.name_unreleasable":
    "Only a deleted workflow's name can be freed up.",
  "workflow.name_pinned":
    "This name is still used by another workflow, a trigger, an App or a run that hasn't ended. You can free it up once nothing uses it.",
  "workflow.name_busy":
    "Something kept changing while the name was being freed up. Try again in a moment.",
  "workflow.definition_invalid":
    "This workflow has errors. Ask Grasp in the chat to fix them, then publish.",
  "workflow.version_not_found":
    "This version of the workflow no longer exists.",
  "workflow.version_not_live":
    "Only the published version of a workflow can be started.",
  "workflow.resource_bound":
    "This workflow can't be deleted: another workflow or a trigger still uses it.",
  "workflow.resource_busy":
    "Something changed this workflow while it was being deleted. Try again.",
  "workflow.resource_limit":
    "You've created the most workflows one person can, deleted ones included.",
  "workflow.version_corrupt":
    "This version of the workflow is damaged and can't be used. Contact Grasp support.",
  "workflow.build_failed":
    "This workflow couldn't be prepared, so it wasn't published. Contact Grasp support.",
  "workflow.build_slow":
    "Publishing took too long and didn't finish. Publish again in a moment.",
  "workflow.output_invalid":
    "This run failed because the workflow gave a result in the wrong form. Ask Grasp in the chat to fix the workflow.",
  "workflow.task_data_invalid":
    "This run failed because a step got or gave data in the wrong form. Ask Grasp in the chat to fix the workflow.",
  "workflow.arguments_too_deep":
    "This run failed because a step's input is too complex. Ask Grasp in the chat to fix the workflow.",
  "workflow.branch_cancelled":
    "Skipped: another path of the workflow finished first.",
  "workflow.collection_invalid":
    "This run failed because a step got more than 1,000 items, or something that isn't a list. Ask Grasp in the chat to fix the workflow.",
  "workflow.run_unavailable": "This run no longer exists.",
  "workflow.run_details_removed":
    "This run ended too long ago, so its details are no longer kept.",
  "workflow.decision_unavailable":
    "This decision no longer exists, or you can't see it.",
  "workflow.run_limit":
    "Too many runs of this workflow are already going for this person. Wait for one to finish, or stop one.",
  "workflow.run_ended": "This run has already ended.",
  "workflow.event_invalid":
    "That event isn't one this run takes: its binding doesn't admit its type, or its data doesn't match the type's contract.",
  "workflow.event_denied":
    "This run may no longer take events through that binding: its approval, or the run's own access, was revoked.",
  "workflow.event_unconsented":
    "This run can't wait for events of a personal connection until its owner approves this workflow's use of it. Ask the connection's owner to approve it.",
  "workflow.event_unheard":
    "This run can't wait for that event: Grasp already listens for as many events as it can. Ask an admin to remove triggers or approvals nobody uses, then run it again.",
  "workflow.event_refused":
    "This run can't take that event now: its inbox is full, the event is too large, the run is too old, or it hasn't started yet. Nothing was accepted.",
  "workflow.event_conflict":
    "That delivery key was used for another event to this run. Send a new event under a new key.",
  "workflow.event_timeout":
    "This run stopped because what it was waiting for didn't arrive in time.",
  "workflow.run_paused": "This run is paused. Resume it to continue.",
  "workflow.run_format_unsupported":
    "This run was stopped by a Grasp update. Start the workflow again.",
  "workflow.start_unconfirmed":
    "The workflow didn't start, so nothing was done. Start it again.",
  "workflow.start_invalid":
    "The workflow can't start with this input. Check what you entered and try again.",
  "workflow.start_held_gone":
    "This start is no longer waiting for you: it was confirmed, declined or expired.",
  "workflow.start_held_changed":
    "What this would send has changed since you saw it. Look at it again, then confirm.",
  "workflow.start_offer_only":
    "In a chat app, offer the start on a card instead: the person presses Start there.",
  "workflow.start_denied":
    "You aren't allowed to start this workflow, or your access just changed. Reload the page, then try again.",
  "workflow.start_conflict":
    "This idempotency key already started this workflow with another version or input.",
  "workflow.trigger_unavailable":
    "This trigger no longer exists or is turned off.",
  "workflow.trigger_limit":
    "You've reached the most active triggers you can have. Delete one first.",
  "workflow.contract_invalid":
    "That isn't a contract the host catalog can hold.",
  "workflow.contract_exists":
    "The catalog already has this contract key: a contract never changes, so publish another key.",
  "workflow.binding_invalid":
    "This can't be used here. Choose another option, and check that the workflow has the access it needs.",
  "workflow.binding_unapproved":
    "This workflow can't start until an admin approves what it uses. Ask an admin to approve it under the workflow's Settings › Files and apps.",
  "workflow.binding_conflict":
    "Someone else changed this at the same time. Reload the page, then try again.",
  "workflow.params_invalid":
    "The workflow doesn't accept these settings. Check them and try again.",
  "workflow.params_conflict":
    "Someone else changed these settings since you opened them. Reload the page, then try again.",
  "workflow.state_invalid":
    "That isn't state a step may keep: name each value with letters, digits and underscores, starting with a letter, and keep each value JSON.",
  // A run's recall evidence (core's workflows/run-evidence.ts): the codes
  // and words the old Brain's contract has for them, which runs keep
  // until the cutover (GRA-1735) drops that contract.
  "brain.revoked":
    "Evidence this run recalled can no longer be read. Recall again before using it.",
  "brain.budget_exceeded": "This request is over the Brain's limits for it.",
  "workflow.state_too_large":
    "This run failed because the workflow keeps too much between runs. Reset what it keeps under the workflow's Settings › Parameters, or ask Grasp in the chat to fix it.",
  "workflow.state_unchecked":
    "The run didn't start because Grasp couldn't check what the workflow keeps between runs. Try again in a moment.",
  "workflow.app_binding_invalid":
    "That isn't a workflow version this App can bind.",
  "workflow.app_binding_unavailable": "This App has no such workflow binding.",
  "workflow.app_binding_contract_changed":
    "This change would break an App that uses this workflow. Ask Grasp in the chat to keep what the App needs.",
  "workflow.app_version_binding_unavailable":
    "This App uses a workflow that was deleted or that you can't access. Ask Grasp in the chat to connect the App to a workflow again, then publish.",
  "workflow.call_denied":
    "This run stopped because it no longer has access to something it uses.",
  "workflow.call_invalid":
    "This run failed because a step doesn't match the App or service it calls. Ask Grasp in the chat to fix the workflow.",
  "workflow.app_function_unavailable":
    "This run couldn't use the App it calls: the App isn't published, no longer has what the workflow uses, or the person it runs for can't open it.",
  "workflow.app_call_failed":
    "This run failed because the App it uses ran into a problem.",
  "workflow.decision_timed_out": "Nobody answered in time, so the run stopped.",
  "workflow.model_call_limit": `This run stopped because it reached the limit of ${platformLimits.lineageModelRequests} AI requests per run.`,
  "workflow.paused":
    "This workflow is paused, so it doesn't start new runs. Someone who builds it can resume it.",
  "workflow.step_not_found":
    "This step doesn't exist in this draft. Read the draft again, then try again.",
  "workflow.draft_not_json":
    "This workflow has errors in its text, so one step can't be changed on its own. Fix the whole workflow first.",
  "workflow.candidate_unfixtured":
    "This test run needs a sample answer for every App or service it calls. Add the missing ones, then start it again.",
  "workflow.test_unfixtured":
    "This App test needs a sample answer for every AI call. Ask Grasp in the chat to add them.",
  "workflow.candidate_unavailable":
    "This test run no longer exists, or you can't see it.",
  "workflow.candidate_limit":
    "You have too many test runs of this workflow going. Wait for one to finish, or stop one.",
  "workflow.candidate_kept_limit":
    "You have as many test runs of this workflow kept as one person may. Older ones are removed after a week.",
  "workflow.candidate_time_limit":
    "This test run took too long, so it stopped. Shorten what it waits for, then test again.",
  "workflow.candidate_wait_limit":
    "This test run would wait too long, so it stopped. Shorten the wait, then test again.",
  "workflow.item_test_empty":
    "None of your recent runs of this workflow can be tested again: their details or input are no longer kept.",
  "workflow.item_test_unavailable":
    "This test no longer exists, or you can't see it.",
  "workflow.failed_after_effect":
    "The step did its work, then failed. What it already did stays done.",
  "workflow.raised": "The workflow stopped with an error of its own.",
});

/**
 * The binding kinds the host catalog serves: every kind a workflow's
 * permissions bind, as a workflow binds no other workflow. A `brain` or
 * `files` binding is a Brain or files call step's.
 */
export const catalogBindingKinds = [
  "connector",
  "model",
  "decision",
  "event",
  "brain",
  "files",
] as const;
export type CatalogBindingKind = (typeof catalogBindingKinds)[number];

/**
 * A host catalog contract key: lowercase segments, never one of this
 * deployment's workflows (`workspace/...`).
 */
export const catalogKeySchema = z
  .string()
  .max(128)
  .regex(
    /^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9][a-z0-9.-]*){0,2}$/u,
    "Lowercase segments of letters, digits, dots and dashes, separated by /"
  )
  .refine((key) => !key.startsWith(`${workflowNamespace}/`), {
    message: "Workflow contract keys are this deployment's workflows",
  });

/** The most a catalog contract holds, as JSON. */
const catalogContractMaxBytes = 512 * 1024;

/**
 * Where outsiders send an event contract's type from: a reply to mail the
 * run sent (`email`), to the run's own reply address (core's
 * run-inboxes.ts), the workflow's `inbox.<alias>`; or an event source an
 * admin made (`webhook`, core's event-sources.ts), the one the binding's
 * approval names, matched to a waiting run by a field of its data (core's
 * workflows/event-waits.ts); or a connection's own event (`connector`,
 * the type as connect reports it, its data the event's payload), from
 * the connection and part the binding's approval's grant names, matched
 * the same way.
 */
export const eventIngressKinds = ["email", "webhook", "connector"] as const;
export type EventIngressKind = (typeof eventIngressKinds)[number];

/**
 * A workflow event's CloudEvents type, wherever one is read: as an event
 * contract admits it, a sealed build names it, and a run's inbox takes it.
 */
export const workflowEventTypeSchema = z
  .string()
  .refine(
    isEventType,
    "1 to 256 characters on one line, with no control character and no space at either end"
  );

/**
 * The fields each kind of contract can't do without: one missing would
 * allow anything where it should allow its list (any operation or event
 * type), so it is refused instead.
 */
const catalogContractFields: Readonly<
  Record<
    CatalogBindingKind,
    readonly ("input" | "response" | "operations" | "events")[]
  >
> = {
  connector: ["operations"],
  model: [],
  decision: ["input", "response"],
  event: ["events"],
  // Served by the host's own contract (recall, skills).
  brain: [],
  // The run's own files (GRA-724): the host's own contract too.
  files: [],
};

/**
 * A catalog contract as an admin publishes it: its key, kind, and the SDK
 * value descriptors (as JSON text) of what a call passes and returns, each
 * of which core compiles before it stores the contract.
 */
export const catalogContractSchema = z
  .strictObject({
    key: catalogKeySchema,
    kind: z.enum(catalogBindingKinds),
    input: z
      .string()
      .max(256 * 1024)
      .optional(),
    output: z
      .string()
      .max(256 * 1024)
      .optional(),
    response: z
      .string()
      .max(256 * 1024)
      .optional(),
    operations: z
      .record(
        z.string().regex(/^[A-Za-z][\w.-]{0,63}$/u),
        z.strictObject({
          input: z.string().max(256 * 1024),
          output: z.string().max(256 * 1024),
          /**
           * That the operation only reads, as the admin who publishes the
           * contract states it (GRA-718): what a version's review relies
           * on to leave it out of the writes a model may steer. Missing,
           * it is taken for a write.
           */
          readOnly: z.boolean().optional(),
          /**
           * That the operation answers a file a call may keep as a file of
           * its run (GRA-886): only on an operation described by its
           * native connector's JSON Schemas, as connect confirms it.
           */
          answersFile: z.literal(true).optional(),
          /**
           * That the operation attaches files a call names from its run
           * (GRA-887): only on an operation described by its native
           * connector's JSON Schemas, as connect confirms it.
           */
          takesFiles: z.literal(true).optional(),
        })
      )
      .refine(
        (operations) => {
          const count = Object.keys(operations).length;
          return count >= 1 && count <= 256;
        },
        { message: "A contract allows 1 to 256 operations." }
      )
      .optional(),
    /**
     * An event contract's admitted CloudEvents types, each with the
     * descriptor of its data (required: no type is admitted untyped),
     * whether a person's page may send it, which is what makes it an
     * App's event reference, and whether outsiders may (`ingress`): a
     * reply to the run's mail (`email`), through a reply address of the
     * run's own (core's run-inboxes.ts), or an event source's event
     * (`webhook`). An email type's data is the platform's received
     * message, as core checks it is.
     */
    events: z
      .record(
        workflowEventTypeSchema,
        z.strictObject({
          data: z.string().max(256 * 1024),
          browser: z.boolean(),
          ingress: z.enum(eventIngressKinds).optional(),
        })
      )
      .refine(
        (events) => {
          const count = Object.keys(events).length;
          return count >= 1 && count <= 64;
        },
        { message: "A contract admits 1 to 64 event types." }
      )
      .optional(),
  })
  .refine(
    (contract) =>
      catalogContractFields[contract.kind].every(
        (field) => contract[field] !== undefined
      ),
    {
      message:
        "A connector contract has operations, a decision contract input and response, and an event contract events.",
    }
  )
  .refine(
    // A page sends an event through its binding's alias, which names one
    // type: an event contract admits at most one type a page sends.
    (contract) =>
      Object.values(contract.events ?? {}).filter(({ browser }) => browser)
        .length <= 1,
    { message: "An event contract admits at most one type a page sends." }
  )
  .refine(
    // Who sends a type is a page or outsiders, never both.
    (contract) =>
      Object.values(contract.events ?? {}).every(
        ({ browser, ingress }) => !(browser && ingress !== undefined)
      ),
    { message: "An event type a page sends takes no ingress." }
  )
  .refine(
    // A binding's inbox (`inbox.<alias>`) is one address, and what arrives
    // there is of one type: an event contract admits at most one type
    // of replies to the run's mail. A source sends many types.
    (contract) =>
      Object.values(contract.events ?? {}).filter(
        ({ ingress }) => ingress === "email"
      ).length <= 1,
    { message: "An event contract admits at most one type of email replies." }
  )
  .refine(
    // An approval names one webhook source or one connection's grant,
    // never both: a contract takes outside events from one of them.
    (contract) => {
      const ingresses = new Set(
        Object.values(contract.events ?? {}).map(({ ingress }) => ingress)
      );
      return !(ingresses.has("webhook") && ingresses.has("connector"));
    },
    {
      message:
        "An event contract takes events from a webhook source or from a connection, not both.",
    }
  )
  .refine(
    // One row of the catalog: well under what a database row may hold.
    (contract) =>
      new TextEncoder().encode(JSON.stringify(contract)).byteLength <=
      catalogContractMaxBytes,
    { message: "A contract is at most 512 KiB, its operations included." }
  );
export type CatalogContractInput = z.input<typeof catalogContractSchema>;
/** A catalog contract, its key included, as published. */
export type CatalogContractDefinition = z.infer<typeof catalogContractSchema>;

/** A catalog contract as the catalog lists it. */
export interface CatalogContractEntry {
  key: string;
  kind: CatalogBindingKind;
  fingerprint: string;
  publishedBy: string;
  publishedAt: string;
}

/** Most people, teams and roles one decision binding names. */
export const decisionDecidersMax = 16;

/** Who answers a decision binding: people, teams or an organization role. */
const deciderSchema = z.string().regex(/^(?:person|team|role):[\w.-]{1,128}$/u);

/**
 * What an admin binds a workflow's alias to, by its kind:
 *
 * - `model`: one model the deployment allows, through the model gateway;
 * - `connector`: one of the workflow's own connection permissions, and the
 *   contract connect generates for that connection (`<connector>.<family>@1`
 *   or `composio.<toolkit>@1`) whose actions serve the catalog contract;
 * - `decision`: who answers it;
 * - `event`: that the workflow may listen for and emit the contract's
 *   types. Who may send each is the contract's (`browser`, `ingress`)
 *   and the host's checks on every send, never this approval's.
 */
export const workflowBindingTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("model"),
    model: z
      .string()
      .min(3)
      .max(200)
      .regex(/^[a-z0-9-]+\/\S+$/u),
  }),
  z.strictObject({
    kind: z.literal("connector"),
    permissionId: identifierSchema,
    contract: connectorContractIdSchema,
  }),
  z.strictObject({
    kind: z.literal("decision"),
    deciders: z.array(deciderSchema).min(1).max(decisionDecidersMax),
  }),
  // An event binding, and for one whose contract takes types from a
  // webhook source, the event source whose events reach it (core's
  // event-sources.ts): only that one's, only as those types. For one
  // whose contract takes a connection's own events, the workflow's own
  // grant to read the connection, on the part of it whose events reach
  // it (core's workflows/event-waits.ts). At most one of the two.
  z
    .strictObject({
      kind: z.literal("event"),
      source: identifierSchema.optional(),
      permissionId: identifierSchema.optional(),
    })
    .refine(
      ({ source, permissionId }) =>
        source === undefined || permissionId === undefined,
      { message: "Name a webhook source or a connection's grant, not both." }
    ),
  // The Brain, through the workflow's own `{ type: "platform" }`
  // permission to read it (`brain`), read only: its runs recall what
  // everyone in the company may read, as the company alone, never a
  // team's or anyone's own content (core's brain-recall.ts).
  z.strictObject({
    kind: z.literal("brain"),
    permissionId: identifierSchema,
  }),
  // The run's own files (GRA-724): what its actions write and read back,
  // its own alone, gone with its details. Nothing outside the run serves
  // it, so there is nothing to name: the admin approves that the version
  // keeps run files at all.
  z.strictObject({ kind: z.literal("files") }),
]);
export type WorkflowBindingTarget = z.infer<typeof workflowBindingTargetSchema>;

/**
 * An admin's approval of a workflow's binding: the alias, its target, and
 * the version of the workflow they reviewed, whose declaration of the
 * alias (kind, contract key, fingerprint) is what they approve. The
 * approval is of that declaration, never of the version: it serves every
 * version that declares the alias exactly so.
 */
export const workflowBindingApprovalSchema = z.strictObject({
  alias: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u),
  target: workflowBindingTargetSchema,
  reviewed: z.strictObject({ version: z.int().min(1) }),
});

/** An approved binding of a workflow's alias. */
export interface WorkflowBindingApproval {
  id: string;
  alias: string;
  kind: CatalogBindingKind;
  contractId: string;
  fingerprint: string;
  target: WorkflowBindingTarget;
  /**
   * The version the admin reviewed as they approved it: a record of what
   * they saw. The approval serves every version that declares the
   * binding.
   */
  reviewedVersion: number;
  status: "active" | "revoked";
  approvedBy: string;
  approvedAt: string;
}

/**
 * An active approval as a workflow's listing names it: with what its
 * target names, as an offer of the same target is named
 * (`PendingWorkflowBindings`): a connector's grant
 * by its binding name, a model by its ID;
 * empty where the target names nothing, or its grant is gone.
 */
export interface ListedWorkflowBindingApproval extends WorkflowBindingApproval {
  label: string;
}

/**
 * A version of a workflow whose catalog bindings an admin hasn't approved,
 * so its starts are refused (`workflow.binding_unapproved`): each binding,
 * with the targets core can offer now that would serve it, each checked as
 * an approval is. A decision is offered none: the admin names its
 * deciders. Across workflows (`pendingBindings`) only what is quick to
 * read is offered (models, events, files, the Brain); a connector is
 * offered on the workflow's own read
 * (`pendingBindingsOf`).
 */
export interface PendingWorkflowBindings {
  workflow: { id: string; name: string };
  version: number;
  bindings: {
    alias: string;
    kind: CatalogBindingKind;
    /** The catalog contract it calls. */
    contractId: string;
    /** Each target offered, with what it names (`ListedWorkflowBindingApproval`). */
    offered: { target: WorkflowBindingTarget; label: string }[];
  }[];
}

const paramNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u);

/**
 * New values for a workflow's parameters: the revision they were read at,
 * each parameter's new value (null is a value, for a parameter that takes
 * it), and the parameters to put back to their defaults. A parameter in
 * neither keeps its value; one in both is refused.
 */
export const workflowParamsEditSchema = z
  .strictObject({
    expectedRevision: z.int().min(0),
    values: z.record(paramNameSchema, z.json()).default({}),
    reset: z.array(paramNameSchema).max(64).default([]),
  })
  .refine(
    ({ values, reset }) => reset.every((name) => !Object.hasOwn(values, name)),
    { message: "A parameter is either set or reset, not both." }
  );

/**
 * A parameter's configuration, as its members read it: its label, whether
 * it is sensitive, and its value, never a sensitive one's (`set` says
 * whether one is set).
 */
export interface WorkflowParamSetting {
  name: string;
  label: string;
  sensitive: boolean;
  /** Whether a value is set; otherwise its default applies. */
  set: boolean;
  /** The value set, for a parameter that isn't sensitive; null otherwise. */
  value: unknown;
  /** Its JSON Schema, as the current version seals it; null if unknown. */
  schema: unknown;
}

/** A workflow's parameter configuration at a revision. */
export interface WorkflowParams {
  revision: number;
  params: WorkflowParamSetting[];
}

/** The most a workflow's state takes in all, in bytes: 64 KiB. */
export const workflowStateMaxBytes = 64 * 1024;

/** A key of a workflow's state, as an expression reads it (`state.<key>`). */
export const workflowStateKeyPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;

export const workflowStateKeySchema = z.string().regex(workflowStateKeyPattern);

/** One value a workflow keeps between its runs. */
export interface WorkflowStateEntry {
  key: string;
  /** Its value, unless it is withheld. */
  value?: Json;
  /**
   * Why its value isn't shown, if it isn't: the run that set it read what
   * the company may no longer read (`revoked`: a source erased or
   * narrowed, a person erased), and later runs read it as unset; or that
   * can't be checked now (`unchecked`).
   */
  withheld?: "revoked" | "unchecked";
  /** The run whose step set it last. */
  runId: string;
  updatedAt: string;
}

/** What a workflow keeps between its runs, by key. */
export interface WorkflowState {
  entries: WorkflowStateEntry[];
  /**
   * What the keys shown take now, of `workflowStateMaxBytes`: withheld
   * keys aren't counted, so their values' length isn't told.
   */
  bytes: number;
}

/** The alias an App names a workflow it binds by, in its code. */
export const workflowAliasSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u);

/**
 * An App's binding of a workflow, by an alias of the App's, made by the
 * App version that binds it: its starts run the workflow's live version.
 */
export interface AppWorkflowBinding {
  id: string;
  app: string;
  alias: string;
  /** The workflow it binds: its starts run its live version. */
  workflowId: string;
  boundBy: string;
  boundAt: string;
}

/**
 * A start of an independent workflow: its args and a key of the invoker's
 * own, so the same start sent again is the same start. It starts the
 * version live as it is admitted; `expected`, if given, is the version
 * the person filled the start in for, refused once another went live
 * (`workflow.version_not_live`), so nobody starts unawares a version they
 * never saw.
 */
export const workflowStartSchema = z.strictObject({
  args: z.json(),
  key: identifierSchema,
  expected: z.number().int().positive().optional(),
});

/** A start the host admitted: its receipt. */
export interface WorkflowStart {
  id: string;
  workflowId: string;
  version: number;
  manifestHash: string;
  invoker: {
    type: "person" | "app" | "agent" | "trigger";
    id: string;
  };
  principal: string;
  authorityGeneration: number;
  inputHash: string;
  /** The parameter revision its values were frozen at. */
  paramsRevision: number;
  /** The SHA-256 of the frozen bindings. */
  bindingsHash: string;
  /** The run executing it, pinned to the version's build. */
  runId: string;
  createdAt: string;
}

/**
 * The start keys core derives itself begin with this: an App action's
 * starts, and a committed mutation's. A key a caller chooses (a person's,
 * an agent's, and a page's when pages start workflows) may not, so no
 * caller can take one of core's keys before core does.
 */
export const coreStartKeyPrefix = "grasp:";

/**
 * A start a committed mutation staged in its store's outbox
 * (`ctx.workflows.<alias>.start`), which its dispatch admits after the commit:
 * who starts it, as core resolved them as the mutation ran (the App, the
 * version of it whose code staged it, the person its call acted for),
 * the alias the App binds the workflow under, its input as checked
 * against the App's declaration, and the agent whose call staged it, if
 * one did. Its key is its outbox entry's ID, which names the commit, so
 * every dispatch of it is the same start and no later commit's start is.
 * Never anything App code chose but the alias and the input.
 */
export const workflowStartIntentSchema = z.strictObject({
  app: identifierSchema,
  appVersion: z.int().min(1),
  principal: identifierSchema,
  alias: workflowAliasSchema,
  input: z.json(),
  /**
   * The agent whose call of the App staged it (a chat's code), whose
   * permission on the App its dispatch requires again; null for a
   * person's own call.
   */
  agent: z
    .strictObject({
      agentId: identifierSchema,
      workspaceId: workspaceIdSchema,
      chatId: chatIdSchema,
    })
    .nullable(),
});
export type WorkflowStartIntent = z.infer<typeof workflowStartIntentSchema>;

/**
 * The most runs of one workflow that haven't ended a person may have
 * started (or had started for them) at once: a start past it is refused
 * (`workflow.run_limit`). An interim bound on what one person's starts
 * make core spend, until lineage quotas hold these runs (GRA-567).
 */
export const maxLiveRunsPerPrincipal = 20;

/** Where a run of a workflow is: the engine's say, as core follows it. */
export type WorkflowRunStatus =
  | "starting"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * A run of a workflow's exact version and build, admitted by its start's
 * receipt (`WorkflowStart.id`, which it shares). What it returned or why it
 * failed only for the person it acts for and the organization's admins:
 * it can hold what the run read for them.
 */
export interface WorkflowResourceRun {
  id: string;
  workflowId: string;
  version: number;
  manifestHash: string;
  /** The executable identity it runs (`WorkflowVersionBuild.hash`). */
  buildHash: string;
  principal: string;
  status: WorkflowRunStatus;
  /**
   * While it runs, a step of it waiting for its AI provider: which, what it
   * showed (refusing the key, not answering, limiting requests), and since
   * when. It goes on by itself once calls work.
   */
  aiProvider?: RunAiProviderWait;
  /**
   * How many keys of what its workflow kept it started without, if any:
   * withheld, as the run that set each read what the company may no
   * longer read, so it read them as unset. A count, never a key or value.
   */
  stateWithheld?: number;
  createdAt: string;
  endedAt: string | null;
  /** What it returned, once completed, for those who see its details. */
  result?: unknown;
  /** Why it failed, for those who see its details. */
  error?: { code: string | null; message: string };
}

/**
 * How a workflow is started by hand: the version a start runs, its live
 * one (null before any is published), and the JSON Schema its args must match exactly (null when
 * it can't be read). A field of the args that takes a person, team or
 * role (`person:<id>`, `team:<id>` or `role:<role>`) carries
 * `"x-grasp-value": { "kind": "person" }`, as a workflow's JSON writes it;
 * whom it may name is read apart (`WorkflowStartPeople`).
 */
export interface WorkflowStartForm {
  version: number | null;
  args: Record<string, unknown> | null;
}

/**
 * Whom a field of a start's input that takes a person may name: the
 * organization's people, members now, and its teams, by name.
 */
export interface WorkflowStartPeople {
  people: { id: string; name: string }[];
  teams: { id: string; name: string }[];
}

/** A workflow resource, as its members see it. */
export interface WorkflowResource {
  id: string;
  namespace: string;
  name: string;
  /** The name people gave it (`workflowTitleSchema`); null for none. */
  title: string | null;
  owner: string;
  /** The live version; null before the first is published. */
  currentVersion: number | null;
  /**
   * The live version's label, `YY.MM.N` (its version's `label`), as an
   * App's (`App.liveLabel`); null before the first is published.
   */
  liveLabel: string | null;
  /** The caller's role in it. */
  role: MemberRole;
  /**
   * The business process it serves, if a builder set one: what the UI
   * shows its icon for and groups it by. It grants nothing.
   */
  process: BusinessProcess | null;
  /**
   * Whether a builder paused it: it starts no runs until resumed, and
   * runs already going go on.
   */
  paused: boolean;
  createdAt: string;
}

/**
 * A workflow as `WorkflowResourcesApi.list` lists it: with its enabled
 * triggers, oldest first, where the caller manages them (an admin, its
 * builders), as its row says what starts it and whether anything can;
 * null for anyone else, who manages only their own.
 */
export interface ListedWorkflowResource extends WorkflowResource {
  triggers: ListedTrigger[] | null;
}

/**
 * A binding a version resolved, by the host: a catalog contract (a
 * connector, model, decision, event, Brain or files contract), by the key
 * the definition named and its fingerprint. What serves it is an
 * approval's.
 */
export interface WorkflowVersionBinding {
  alias: string;
  kind: CatalogBindingKind;
  /** The contract key the definition named. */
  contractId: string;
  /** The target version's contract hash. */
  fingerprint: string;
}

/**
 * A write a model's answers may steer, by its permission's alias: a
 * connector's, with each of its operations that may write.
 */
export interface SteeredWrite {
  alias: string;
  kind: "connector";
  operations: string[];
}

/** Why a deletion was refused with `workflow.resource_bound`, in its details. */
export interface WorkflowBinders {
  /**
   * Enabled triggers holding an active `start` grant whose current version
   * starts it: those the caller may see, and how many more.
   */
  triggers: { ids: string[]; hidden: number };
  /**
   * Active App bindings of one of its versions whose App holds an active
   * `start` grant on it: each binding and its App. Its builders may remove
   * any of them, so they see them all.
   */
  appBindings: { id: string; app: string }[];
  /**
   * Its runs that haven't ended. Its builders may terminate any of them
   * (`terminateRun`), so they see how many.
   */
  liveRuns: number;
}

/**
 * What a version runs: code generated from its definition, compiled and
 * sealed with it, named by `hash`, its executable identity (the same
 * definition, generator, compiler and SDK always make the same hash).
 * Every definition that passes generates, so every version has one.
 */
export interface WorkflowVersionBuild {
  hash: string;
}

/** One published version of a workflow. */
export interface WorkflowResourceVersion {
  /** What it is a version of, as drafts and versions name it. */
  kind: "workflow";
  resourceId: string;
  version: number;
  /**
   * The semantic version publication gives its contract (its catalog
   * key's), unique per workflow.
   */
  contractVersion: string;
  /**
   * What people call it, `YY.MM.N`: given the first time it goes live,
   * and kept; null for one never live.
   */
  label: string | null;
  definitionHash: string;
  contractHash: string;
  manifestHash: string;
  bindings: WorkflowVersionBinding[];
  /**
   * What the workflow's own model tasks may steer (GRA-727): when its build
   * holds any model task, every write its call tasks may make; empty
   * otherwise. Conservative: a model task is taken to reach every call,
   * whatever their order.
   */
  modelSteeredWrites: SteeredWrite[];
  /** Its build; null for a version that is refused (`refused`). */
  build: WorkflowVersionBuild | null;
  /**
   * Why the version is refused, when it is: an earlier platform release
   * published it, in a format this one doesn't read (`version.outdated`),
   * and it is to be published again. It
   * never runs, starts, is reviewed or exported, so nothing of its build
   * is shown.
   */
  refused?: { code: "version.outdated"; message: string };
  author: string;
  createdAt: string;
}

/**
 * A version's portable source, for its builders: the SDK TypeScript
 * generated from its definition, by path. The
 * definition itself stays with the version, for review: what leaves is
 * the code. Edited generated code can't come back: a version is only ever
 * published from a definition.
 */
export interface WorkflowVersionSource {
  files: Record<string, string>;
}

/**
 * A JSON Pointer to a step in a draft, as the diagram names it
 * (`DiagramTask.pointer`, `/steps/0/then/1`), or to a list of steps: the
 * workflow's own (`/steps`) or one a step holds (`/steps/0/else`).
 */
const stepPointerSchema = z.string().startsWith("/").max(4096);

/**
 * A step's fields besides its `id`, as workflow/1 has them: `type`,
 * `title` and the rest. Checked with the draft, as any edit.
 */
const stepFieldsSchema = z.record(z.string(), z.json());

/**
 * One step of a draft edited by a chat's agent, as the next revision over
 * `revision`, the one read: `change` replaces the
 * fields of the step at `pointer`, keeping its ID (a rename is a new
 * `title`); `insert` puts step `id` with `step`'s fields at `index` of the
 * list of steps at `list`. The draft is saved checked, as any edit,
 * problems and all.
 */
export const workflowStepEditSchema = z.strictObject({
  revision: z.int().min(0),
  edit: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("change"),
      pointer: stepPointerSchema,
      step: stepFieldsSchema,
    }),
    z.strictObject({
      kind: z.literal("insert"),
      list: stepPointerSchema,
      index: z.int().min(0),
      id: z.string().min(1).max(128),
      step: stepFieldsSchema,
    }),
  ]),
});

/**
 * An edit of a workflow's draft (its definition): its whole new text, and
 * the draft's revision it read (0 before the first edit), which must
 * still be the draft's (`draft.conflict` otherwise).
 */
export const workflowDraftEditSchema = z.strictObject({
  revision: z.int().min(0),
  // The profile's own bound on a definition: 1 MiB of UTF-8, as stored.
  source: z
    .string()
    .max(1024 * 1024)
    .refine(
      (text) => new TextEncoder().encode(text).byteLength <= 1024 * 1024,
      "A draft is at most 1 MiB of UTF-8."
    ),
});

/** Most bindings a test run's start answers for. */
export const maxCandidateFixtures = 64;

/** Most bytes of a test run's fixtures, as JSON text, all answers together. */
export const maxCandidateFixtureBytes = 256 * 1024;

/**
 * Most test runs of one workflow that haven't ended a person may have at
 * once: a start past it is refused (`workflow.candidate_limit`).
 */
export const maxLiveCandidateRuns = 5;

/**
 * Most test runs of one workflow a person may have kept, ended or not,
 * until the sweep removes them: a start past it is refused
 * (`workflow.candidate_kept_limit`).
 */
export const maxKeptCandidateRuns = 100;

/**
 * The most runs a workflow's list of runs answers: the newest. A page
 * that counts them says "50+" when it has this many.
 */
export const workflowRunsListed = 50;

/**
 * The most files, or activity entries, a read of a workflow's answers:
 * the newest. A page that counts them says "100+" when it has this many.
 */
export const workflowOwnListed = 100;

/**
 * The longest a test run may wait or sleep, from its start: a wait past it
 * fails the run (`workflow.candidate_wait_limit`).
 */
export const maxCandidateWaitMs = 15 * 60 * 1000;

/**
 * The longest a test run may go on, from its start: its first activation
 * past it fails the run (`workflow.candidate_time_limit`), however its
 * waits are chained.
 */
export const maxCandidateLifetimeMs = 60 * 60 * 1000;

/**
 * A test run of a workflow's draft (GRA-815): the draft's exact revision,
 * which must still be the draft's and pass the profile, the run's args, the parameter values it runs with (each
 * left out takes its default; the workflow's own values never count),
 * and the result each binding it calls answers, by alias, and each App
 * function by `<alias>/<function ID>`. A test run never calls anything:
 * a call with no answer here fails (`workflow.candidate_unfixtured`).
 */
export const workflowCandidateStartSchema = z.strictObject({
  revision: z.int().min(0),
  args: z.json(),
  params: z.record(z.string().max(64), z.json()).optional(),
  fixtures: z
    .record(
      // An alias, or an App permission's alias and a function's ID.
      z.string().min(1).max(129),
      z.strictObject({ result: z.json() })
    )
    .refine(
      (fixtures) => Object.keys(fixtures).length <= maxCandidateFixtures,
      { message: `At most ${maxCandidateFixtures} bindings.` }
    )
    .refine(
      (fixtures) =>
        new TextEncoder().encode(JSON.stringify(fixtures)).byteLength <=
        maxCandidateFixtureBytes,
      { message: `At most ${maxCandidateFixtureBytes} bytes of answers.` }
    ),
});

/** A test run of a workflow's draft, for its builders. */
export interface WorkflowCandidateRun {
  id: string;
  workflowId: string;
  /** The draft revision it runs. */
  draftRevision: number;
  /** The executable identity it runs, compiled as it started. */
  buildHash: string;
  principal: string;
  status: WorkflowRunStatus;
  /** How many kept keys it started without, if any, as a run says it. */
  stateWithheld?: number;
  createdAt: string;
  endedAt: string | null;
  /** What it returned, once completed. */
  result?: unknown;
  /** Why it failed. */
  error?: { code: string | null; message: string };
}

/**
 * Most recent runs one test over real items takes: one test run each, all
 * going at once, so no more than a person may have going.
 */
export const maxItemTestItems = maxLiveCandidateRuns;

/**
 * A test of a workflow's draft over recent real items (GRA-513): the
 * draft's exact revision runs once on the args of each of the
 * tester's most recent runs whose details they may see and whose input is
 * still kept (`items` of them, at most `maxItemTestItems`), each as a test
 * run (`workflowCandidateStartSchema`): with the parameters given here or
 * their defaults, and every call answered from `fixtures`, never made.
 */
export const workflowItemTestStartSchema = workflowCandidateStartSchema
  .omit({ args: true })
  .extend({ items: z.int().min(1).max(maxItemTestItems).optional() });

/** One real item of a test, and how the draft did on it. */
export interface WorkflowItemTestItem {
  /** The run whose input it is. */
  sourceRunId: string;
  /** The version that run ran, and how it stands now. */
  sourceVersion: number;
  sourceStatus: WorkflowRunStatus;
  sourceCreatedAt: string;
  /**
   * The test run of the item, as `candidateRun` reads it; null when it
   * never started (`refusal`), or once it was removed after a week.
   */
  run: WorkflowCandidateRun | null;
  /** Why the item's test run never started (its input refused, a limit). */
  refusal: string | null;
}

/** A test of a workflow's draft over recent real items, item by item. */
export interface WorkflowItemTest {
  id: string;
  workflowId: string;
  draftRevision: number;
  principal: string;
  createdAt: string;
  /** Newest item first, as the runs were started. */
  items: WorkflowItemTestItem[];
}

/**
 * What a draft written by an older Grasp reads as, since its text is of
 * a format this one no longer reads: the live version's definition, or,
 * with none this Grasp reads, the starting one.
 */
export type WorkflowDraftOutdated = "live" | "starter";

/**
 * A workflow's draft as its editor shows it (the definition of its
 * draft, @grasp-os/shared/drafts): its text at `revision` (0 while nobody
 * has written it: the live version's definition, or a starting one with
 * no steps), what the check says of it, and its diagram, drawn from
 * that very text while it has no problems.
 */
export interface WorkflowDraft {
  revision: number;
  source: string;
  problems: WorkflowDefinitionProblem[];
  /** Null while the text has problems: there is nothing sound to draw. */
  diagram: WorkflowDiagram | null;
  /**
   * Set when the draft was written by an older Grasp: what its text
   * starts from instead (`WorkflowDraftOutdated`). Absent otherwise.
   */
  outdated?: WorkflowDraftOutdated;
}

/**
 * The drawing of a workflow's live version, for anyone it is shared
 * with: its steps as the diagram has them, never its definition, which
 * can hold a sensitive default.
 */
export interface WorkflowPublishedDiagram {
  version: number;
  diagram: WorkflowDiagram;
}

/** A refused publication's diagnostics, as the profile reports them. */
export interface WorkflowDefinitionProblem {
  code: string;
  message: string;
  pointer: string;
  remedy: string;
}

/**
 * The code of a draft's one problem while its check couldn't run: saved,
 * not checked yet, and checked again at its next read or write.
 */
export const uncheckedProblemCode = "definition.unchecked";

/** Independent workflows over `/rpc`. */
/**
 * A file a run of a workflow wrote: what it is and which run wrote it,
 * never its bytes. Seen as a run's results are: by the person the run
 * acted for, and the organization's admins. Kept with its run, and gone
 * when the run's details are.
 */
export interface WorkflowFile {
  id: string;
  runId: string;
  name: string;
  /** Its media type, as the run gave it. */
  type: string;
  /** In bytes. */
  size: number;
  /** When its run finished writing it (ISO 8601). */
  writtenAt: string;
}

/** One thing that happened to a workflow, newest first in its activity. */
export type WorkflowActivity =
  /** A version was published, by its author. */
  | { kind: "version"; at: string; by: string; version: number }
  /** A binding of a version was approved or revoked, by whom. */
  | {
      kind: "binding";
      at: string;
      by: string;
      alias: string;
      bindingKind: string;
      version: number;
      change: "approved" | "revoked";
    }
  /**
   * A run started, or ended with its status, for the person it acted for
   * (`principal`): every run for its builders, a user's own for a user.
   */
  | {
      kind: "run";
      at: string;
      runId: string;
      principal: string;
      version: number;
      status: WorkflowRunStatus;
      change: "started" | "ended";
    };

/**
 * What a page that follows a run is told (`WorkflowResourcesApi.watchRun`):
 * that it changed, and nothing of it. The page reads it again, as its
 * person.
 */
export type WorkflowRunTold = Record<string, never>;

export interface WorkflowResourcesApi {
  /**
   * Creates a workflow the caller owns, named `name`; for builders.
   * `title` (`workflowTitleSchema`) is the name people see, if given.
   */
  create: (name: string, title?: string) => Promise<WorkflowResource>;
  /**
   * The workflows the caller has a role in, by name, each with its enabled
   * triggers where the caller manages them (`ListedWorkflowResource`).
   */
  list: () => Promise<ListedWorkflowResource[]>;
  get: (id: string) => Promise<WorkflowResource>;
  /**
   * Sets the business process it serves (`businessProcessSchema`), or
   * clears it with null; for its builders, audited.
   */
  setProcess: (id: string, process: unknown) => Promise<WorkflowResource>;
  /**
   * Sets the name people see for it (`workflowTitleSchema`), or clears it
   * with null or an empty one; for its builders, audited with the title
   * and the one before. Its `name` stays.
   */
  setTitle: (id: string, title: unknown) => Promise<WorkflowResource>;
  /** Its draft, for its builders (`WorkflowDraft`). */
  draft: (id: string) => Promise<WorkflowDraft>;
  /**
   * Its live version drawn, for anyone with a role in it; null while
   * nothing is published (`WorkflowPublishedDiagram`).
   */
  published: (id: string) => Promise<WorkflowPublishedDiagram | null>;
  /**
   * Saves its draft's whole definition (`workflowDraftEditSchema`) as
   * the draft's next revision, then checks it, as the person's own
   * checkpoint; `draft.conflict` once the draft moved past the revision
   * read. For builders. Nothing in the product calls it: people don't
   * write a workflow by hand, Grasp's chat writes it in core
   * (`editWorkflowDraft`). Its only callers are the seed (`scripts/seed.ts`)
   * and the browser journeys that set a workflow up (`e2e/`), as
   * `drafts.write` and `apps.define` are for Apps.
   */
  edit: (id: string, input: unknown) => Promise<WorkflowDraft>;
  /**
   * One version's portable source: its definition and the code generated
   * from it, read back from what was sealed; for builders.
   */
  source: (id: string, version: number) => Promise<WorkflowVersionSource>;
  /**
   * Whether its owner lets people ask Stephen to start it in a chat app;
   * for anyone with a role in it.
   */
  askable: (id: string) => Promise<boolean>;
  /**
   * The live workflows, of those the person sees, that people may ask
   * Stephen to start, in one read: for Settings › Stephen.
   */
  askableWorkflows: () => Promise<{ id: string; name: string }[]>;
  /**
   * Lets people ask Stephen to start it in a chat app, as themselves, or
   * stops that; for its owner.
   */
  setAskable: (id: string, askable: unknown) => Promise<void>;
  delete: (id: string) => Promise<void>;
  /**
   * Releases the name of a deleted workflow, so a new workflow may take
   * it; for the organization's admins. Refused while anything still names
   * a version of it (`workflow.name_pinned`). Its old contract keys stay
   * unanswered: no workflow publishes a version it published.
   */
  releaseName: (name: string) => Promise<void>;
  /**
   * How to start it by hand (`WorkflowStartForm`): the version a start
   * from its page runs and the input it takes; for anyone with a role.
   */
  startForm: (id: string) => Promise<WorkflowStartForm>;
  /**
   * Whom a field of its live input that takes a person may name
   * (`WorkflowStartPeople`), for anyone with a role, as its Run dialog
   * opens on such a form; the read is recorded. Null when its input takes
   * no person.
   */
  startPeople: (id: string) => Promise<WorkflowStartPeople | null>;
  /**
   * Starts the live version of a workflow the caller has a role in,
   * acting for them (`workflowStartSchema`): its admitted receipt.
   */
  start: (id: string, input: unknown) => Promise<WorkflowStart>;
  /** One of its runs, for anyone with a role (`WorkflowResourceRun`). */
  run: (id: string, runId: string) => Promise<WorkflowResourceRun>;
  /**
   * Follows one of its runs as it goes, for whoever may read it (`run`):
   * `onTold` hears each time it changed (`WorkflowRunTold`), and once as
   * it follows, until the hold is released or the person may read it no
   * more. The page reads it again then.
   */
  watchRun: (
    id: string,
    runId: string,
    onTold: (told: WorkflowRunTold) => void
  ) => Promise<SubscriptionApi>;
  /**
   * Its runs, newest first, the latest page: every run for its builders,
   * a user's own for a user; never what one returned or why it failed.
   */
  runs: (id: string) => Promise<WorkflowResourceRun[]>;
  /**
   * The files its runs wrote, newest first, the latest page: what they are,
   * never their bytes. For anyone with a role, of the runs that acted for
   * them; every run's for the organization's admins, as a run's results are.
   */
  files: (id: string) => Promise<WorkflowFile[]>;
  /**
   * What happened to it, newest first, the latest page: versions,
   * bindings approved and revoked, and runs, as `runs` shows them to the
   * reader.
   */
  activity: (id: string) => Promise<WorkflowActivity[]>;
  /** Stops a run that hasn't ended; for the workflow's builders and admins. */
  terminateRun: (id: string, runId: string) => Promise<WorkflowResourceRun>;
  /**
   * Run `runId`'s finished files, oldest first, to download: for the run's
   * person and the organization's admins; null for anyone else who may see the
   * run, and once its details are
   * gone.
   */
  runFiles: (id: string, runId: string) => Promise<RunFileListing[] | null>;
  /** What run `runId` did, over its version's diagram, for builders. */
  runTrace: (id: string, runId: string) => Promise<WorkflowRunTrace>;
  /**
   * Starts a test run of the draft at an exact revision,
   * never published, its calls answered from the start's fixtures; for
   * builders (`workflowCandidateStartSchema`).
   */
  startCandidateRun: (id: string, input: unknown) => Promise<{ runId: string }>;
  /** One of its test runs, for builders. */
  candidateRun: (id: string, runId: string) => Promise<WorkflowCandidateRun>;
  /** Follows one of its test runs as it goes, as `watchRun` a run; for builders. */
  watchCandidateRun: (
    id: string,
    runId: string,
    onTold: (told: WorkflowRunTold) => void
  ) => Promise<SubscriptionApi>;
  /** Stops one of its test runs that hasn't ended; for builders. */
  terminateCandidateRun: (
    id: string,
    runId: string
  ) => Promise<WorkflowCandidateRun>;
  /** What one of its test runs did, step by step, for builders. */
  candidateRunTrace: (
    id: string,
    runId: string
  ) => Promise<WorkflowCandidateTrace>;
  /**
   * Tests the draft at an exact revision over the caller's
   * recent real runs, one test run each, every call answered from the
   * start's fixtures; for builders (`workflowItemTestStartSchema`).
   */
  startItemTest: (id: string, input: unknown) => Promise<WorkflowItemTest>;
  /** One of its tests over real items, item by item; for its tester. */
  itemTest: (id: string, testId: string) => Promise<WorkflowItemTest>;
  /** Its parameters' configuration, for anyone with a role. */
  params: (id: string) => Promise<WorkflowParams>;
  /** Sets parameter values, revision-checked; for builders. */
  setParams: (id: string, input: unknown) => Promise<WorkflowParams>;
  /** What it keeps between its runs, for its builders and admins. */
  state: (id: string) => Promise<WorkflowState>;
  /** Empties what it keeps between its runs; for builders and admins, audited. */
  resetState: (id: string) => Promise<WorkflowState>;
  /** Its active approvals, each named, for anyone with a role. */
  bindings: (id: string) => Promise<ListedWorkflowBindingApproval[]>;
  /** Approves a binding; for the organization's admins. */
  approveBinding: (
    id: string,
    input: unknown
  ) => Promise<WorkflowBindingApproval>;
  /** Revokes a binding approval; for the organization's admins. */
  revokeBinding: (id: string, approval: string) => Promise<void>;
  /**
   * The live versions of workflows whose bindings
   * no admin approved, at most 50, each with the targets core can offer;
   * for the organization's admins.
   */
  pendingBindings: () => Promise<PendingWorkflowBindings[]>;
  /**
   * Its live version, when its bindings no admin approved, with the
   * targets core can offer, of every kind; for the organization's own
   * admins.
   */
  pendingBindingsOf: (id: string) => Promise<PendingWorkflowBindings[]>;
  /**
   * The workflows App `app` binds, by alias: for the App's builders,
   * archived or not.
   */
  appBindings: (app: string) => Promise<AppWorkflowBinding[]>;
  /** The host catalog's contracts, for builders. */
  catalog: () => Promise<CatalogContractEntry[]>;
  /** Publishes a catalog contract; for the organization's admins. */
  publishContract: (input: unknown) => Promise<CatalogContractEntry>;
  /**
   * Pauses it, for its builders: it starts no runs
   * until resumed; runs already going go on. Pausing a paused workflow
   * changes nothing.
   */
  pause: (id: string) => Promise<WorkflowResource>;
  /** Resumes it, likewise. Resuming one that isn't paused changes nothing. */
  resume: (id: string) => Promise<WorkflowResource>;
  readonly members: SubjectMembersApi;
  /** Its triggers: list, create, enable and delete. */
  readonly triggers: WorkflowTriggersApi;
  /**
   * The deployment's event sources, which webhook triggers start on:
   * created and managed by admins, listed for builders too.
   */
  readonly sources: EventSourcesApi;
}
