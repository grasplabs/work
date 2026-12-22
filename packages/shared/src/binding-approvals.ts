import { z } from "zod";

import { connectorContractIdSchema } from "./connect.ts";
import { defineErrorFamily } from "./errors.ts";
import { resourceAliasPattern } from "./function-limits.ts";
import { identifierSchema } from "./ids.ts";
import type { CatalogBindingKind } from "./workflow-resources.ts";

// Approved bindings (spec 12, 13.2, 16.1, 32.3): which concrete resource
// serves each binding an App or an independent workflow declares (a
// model, a connection, the Brain; a workflow's decisions, events and run
// files besides). A declaration is its subject's requirement and grants
// nothing; an admin's approval, with the live grant it names, is what lets
// the subject reach the resource.
//
// An approval is the host's record, never part of a sealed version: it is
// approved after the version is sealed and can be revoked at any time. It
// is of one declaration of its subject (its alias, kind, contract and the
// declaration's hash). A connector also requires the reviewed workflow
// version or an App with the same sealed executable content.

/** A binding alias, as the SDK checks it. */
const aliasSchema = z.string().regex(resourceAliasPattern);

/** A model a binding is approved for, as the gateway names it: `<provider>/<model>`. */
export const boundModelPattern = /^[a-z0-9-]+\/\S+$/u;

/** What declares bindings an admin approves: an App or a workflow, by ID. */
export const bindingSubjectSchema = z.strictObject({
  type: z.enum(["app", "workflow"]),
  id: identifierSchema,
});
export type BindingSubject = z.infer<typeof bindingSubjectSchema>;

/** Most people, teams and roles one decision binding names. */
export const decisionDecidersMax = 16;

/** Who answers a decision binding: people, teams or an organization role. */
const deciderSchema = z.string().regex(/^(?:person|team|role):[\w.-]{1,128}$/u);

/**
 * What an admin binds an alias to, by its kind:
 *
 * - `model`: one model the deployment allows, called through the model
 *   gateway (its rules and accounting apply on every call);
 * - `connector`: one of the subject's own connection permissions, and the
 *   contract connect serves for that connection (`<connector>.<family>@1`):
 *   for an App, the contract it declares; for
 *   a workflow, one whose actions serve the catalog contract it declares;
 * - `brain`: one of the subject's own `{ type: "platform" }` permissions
 *   to read the Brain (`brain`), checked on every call;
 * - a workflow's `decision`: who answers it;
 * - a workflow's `event`: that it may listen for and emit the contract's
 *   types. Who may send each is the contract's (`browser`, `ingress`)
 *   and the host's checks on every send, never this approval's;
 * - a workflow's `files`: its run's own files.
 */
export const bindingTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("model"),
    model: z.string().min(3).max(200).regex(boundModelPattern),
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
  // The Brain, read only: an App's actions and a workflow's runs recall
  // what everyone in the company may read, besides the teams the
  // permission names for an App (core's resource-brain.ts, brain/code-recall.ts).
  z.strictObject({
    kind: z.literal("brain"),
    permissionId: identifierSchema,
  }),
  // A workflow run's own files (GRA-724): what its actions write and read
  // back, its own alone, gone with its details. Nothing outside the run
  // serves it, so there is nothing to name: the admin approves that the
  // version keeps run files at all.
  z.strictObject({ kind: z.literal("files") }),
]);
export type BindingTarget = z.infer<typeof bindingTargetSchema>;

/**
 * An admin's approval of a binding: the alias, its target, and the
 * version of the subject they reviewed, whose declaration of the alias is
 * what they approve. For connectors the review also covers the code
 * that can use the connection. With `approval`, the one they saw serving
 * the binding (null for none), it lands only while that still serves it and
 * the version is still live: never over what another admin approved since.
 */
export const bindingApprovalSchema = z.strictObject({
  alias: aliasSchema,
  target: bindingTargetSchema,
  reviewed: z.strictObject({
    version: z.int().min(1),
    approval: identifierSchema.nullable().optional(),
  }),
});
export type BindingApprovalInput = z.input<typeof bindingApprovalSchema>;

/** An approval of one binding of an App or a workflow. */
export interface BindingApproval {
  id: string;
  subject: BindingSubject;
  alias: string;
  kind: CatalogBindingKind;
  /** The contract its declaration asks for. */
  contractId: string;
  /**
   * The hash of the declaration it was approved for, as its version
   * records it: an App's declaration's SHA-256, a workflow's catalog
   * contract fingerprint.
   */
  declarationHash: string;
  /**
   * For an App: the fingerprint of the contract its target served as it
   * was approved. Null for a workflow.
   */
  fingerprint: string | null;
  target: BindingTarget;
  /**
   * The version the admin reviewed. For connectors this also determines
   * which releases may use the approval.
   */
  reviewedVersion: number;
  status: "active" | "revoked";
  approvedBy: string;
  approvedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
}

/**
 * An active approval as a subject's list names it: with what its target
 * names, as an offer of the same target is named (`PendingBindings`): a
 * grant by its binding name, a model by its ID; empty where the target
 * names nothing, or its grant is gone.
 */
export interface ListedBindingApproval extends BindingApproval {
  label: string;
}

/** A target core offers for a binding that waits, with what it names. */
export interface BindingOffer {
  target: BindingTarget;
  label: string;
}

/**
 * Someone a workflow's live version asks to decide, as its definition names
 * them: how its decision's approval stands to them now, by the very rule a
 * run asks by.
 *
 * - `covered`: a run may ask them;
 * - `uncovered`: no approval covers them, so a run that asks them stops;
 * - `gone`: they answer no decision any more (they left, or their team
 *   did), whatever is approved.
 */
export interface DecisionAsked {
  /** A person, team or role, as an approval's deciders name one. */
  decider: string;
  /** A person's or team's name; null for a role, or one that is gone. */
  name: string | null;
  state: "covered" | "uncovered" | "gone";
}

/**
 * Whom a workflow's live version asks through one of its decision
 * bindings: nothing else of its steps. It informs an admin's choice, and
 * approves nothing.
 */
export interface DecisionAsks {
  alias: string;
  /** Those its definition names. */
  asked: DecisionAsked[];
  /** Whether a run also works out whom it asks, which nothing says before. */
  chosenByRun: boolean;
}

/**
 * `DecisionAsks` of the live version, with what they were compared with:
 * a page that shows another version, or another approval, shows none of it.
 */
export interface ServedAsks extends DecisionAsks {
  version: number;
  /** The approval serving the binding, by ID; null while it waits. */
  approval: string | null;
}

/**
 * The live version of an App or a workflow whose bindings no approval
 * serves, so it can't reach what they declare (a workflow's starts are
 * refused, `workflow.binding_unapproved`; an App's requests,
 * `permission.unavailable`): each binding, with the targets core can offer
 * now that would serve it, each checked as an approval is. A decision is
 * offered none: the admin names its deciders. Across subjects (`pending`)
 * only what is quick to read is offered; a connector, and an event binding
 * on a connection, on the subject's own read (`pendingOf`).
 */
export interface PendingBindings {
  subject: BindingSubject & { name: string };
  version: number;
  bindings: {
    alias: string;
    kind: CatalogBindingKind;
    /** The contract it asks for. */
    contractId: string;
    offered: BindingOffer[];
    /** Whom a workflow's decision asks; none for another kind, or a version that can't be read. */
    asks?: DecisionAsks;
  }[];
}

/**
 * Whether a binding an App's current version declares is served now, as
 * a request of the version would resolve it:
 *
 * - `served`: its approval serves it;
 * - `unbound`: no approval of this declaration is active;
 * - `contract_changed`: its approval's target serves another contract, or
 *   the same one changed, since it was approved;
 * - `grant_lost`: its approval's target can't be bound any more: the
 *   permission it names was revoked, or the deployment no longer allows
 *   its model;
 * - `unchecked`: the review couldn't ask connect about its approval within
 *   its limit, so it is never reported served; the next request checks it
 *   live.
 */
export type BindingState =
  | "served"
  | "unbound"
  | "contract_changed"
  | "grant_lost"
  | "unchecked";

/**
 * How an App's review names an approval's own target, for everyone who
 * may read the review: only the target approved, never the App's other
 * grants.
 */
export interface BindingLabel {
  /**
   * A connector's connection, while the reviewer can see it among their
   * own connections; null otherwise, and for other kinds.
   */
  connection: { account: string | null; name: string } | null;
  /**
   * A Brain permission's teams, by ID: none for the company alone; null
   * for other kinds, and a permission no longer found.
   */
  teams: string[] | null;
}

/** A binding an App's current version declares for its actions. */
export interface DeclaredResource {
  alias: string;
  kind: "model" | "connector" | "brain";
  /** A connection's contract; null for the other kinds. */
  contract: string | null;
  /** A connection's declared actions; empty for the other kinds. */
  actions: string[];
  /** The Brain's declared operations; empty for the other kinds. */
  operations: string[];
  /** AI's output token ceiling; null for the other kinds. */
  maxOutputTokens: number | null;
  state: BindingState;
  /**
   * The approval of this declaration, serving or not, with how its own
   * target is named; null when `unbound`.
   */
  approval: (AppBindingApproval & { label: BindingLabel }) | null;
}

/** An App's approval: of a kind an App declares for its actions. */
export type AppBindingApproval = BindingApproval & {
  kind: DeclaredResource["kind"];
  target: Extract<BindingTarget, { kind: DeclaredResource["kind"] }>;
};

/** An App's declared bindings and how each is served, for its settings. */
export interface AppBindingsReview {
  app: string;
  /** The App's current version, null before it has one. */
  version: number | null;
  /** What the current version declares for its actions, by alias. */
  resources: DeclaredResource[];
  /**
   * Active approvals for other declarations or other executable App
   * versions. They can still be revoked.
   */
  undeclared: AppBindingApproval[];
}

/**
 * The bindings Apps and workflows declare, over `/rpc`. Approving and
 * revoking are for the organization's admins only, never builders, and
 * audited; what waits is for them too.
 */
export interface BindingApprovalsApi {
  /**
   * Approves `subject`'s binding of the alias with the target, replacing
   * the approval of the same declaration: the reviewed version must
   * declare the alias, as a binding of the target's kind, and the target
   * must be one the subject may use (its own active permission, a model
   * the deployment allows). For Apps and workflow connectors, the version
   * must still be current. Workflow connectors replace only approvals
   * for the same version, keeping earlier runs on their own approval.
   *
   * For an App's model, the declaration's `maxOutputTokens` is a hard
   * ceiling on each request of the App as a whole: an answer that must fit
   * a structured output may be asked for twice, and then each attempt gets
   * half.
   */
  approve: (
    subject: BindingSubject,
    approval: BindingApprovalInput
  ) => Promise<BindingApproval>;
  /** Revokes one of `subject`'s approvals: the next use of it is refused. */
  revoke: (subject: BindingSubject, approval: string) => Promise<void>;
  /**
   * `subject`'s active approvals, each named: for anyone who may read the
   * subject's settings (an App's builders, a workflow's members) and the
   * organization's admins.
   */
  list: (subject: BindingSubject) => Promise<ListedBindingApproval[]>;
  /**
   * The live versions of every App and workflow whose bindings no admin
   * approved, each with the targets core can offer quickly.
   */
  pending: () => Promise<PendingBindings[]>;
  /**
   * `subject`'s live version, when its bindings no admin approved, with
   * the targets core can offer, of every kind.
   */
  pendingOf: (subject: BindingSubject) => Promise<PendingBindings[]>;
  /**
   * What the App's current version declares for its actions, each with
   * whether an approval serves it now, and why not. For the organization's
   * admins and the App's builders.
   */
  review: (app: string) => Promise<AppBindingsReview>;
  /**
   * Whom the workflow's live version asks through each of its decision
   * bindings, against the approval serving it now. For its builders, who
   * may read its definition, the organization's admins among them.
   */
  asks: (workflow: string) => Promise<ServedAsks[]>;
}

/** Why a binding couldn't be approved, revoked or found. */
export const bindingErrors = defineErrorFamily({
  "binding.invalid":
    "This can't be used here. Choose another option, and check that it has the access it needs.",
  "binding.not_found": "This approval no longer exists. Reload the page.",
  "binding.undeclared":
    "The version reviewed doesn't ask for this. Reload the page.",
  "binding.model_too_small":
    "This AI model can't write answers as long as this App needs. Choose another model.",
  "binding.conflict":
    "Someone else changed this at the same time. Reload the page, then try again.",
});
