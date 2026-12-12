import { jsonSchemaOf, schemaFromDescriptor } from "@grasp-os/runtime/host";
import { actorOf } from "@grasp-os/shared/audit";
import type { ConnectorContract } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { identifierSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireAdmin, roleSchema } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  workflowBindingApprovalSchema,
  workflowBindingTargetSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowBindingApproval,
  WorkflowBindingTarget,
} from "@grasp-os/shared/workflow-resources";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { tellKept } from "./access-revocations.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { nameableRole } from "./auth/identity.ts";
import { reachWidened } from "./data-policy.ts";
import {
  eventSources,
  permissions,
  teams,
  workflowBindingApprovals,
} from "./db/core/schema.ts";
import { isUniqueViolation } from "./db/d1.ts";
import { modelSettings } from "./models.ts";
import { requireStillAdmin, stillAdminSql } from "./permissions.ts";
import { resolveCatalogKeys } from "./workflow-catalog.ts";
import {
  bindingsOf,
  nextGeneration,
  requireWorkflowRole,
} from "./workflow-resources.ts";
import type { PinnedBinding } from "./workflow-resources.ts";
import { envelopedSchemaText } from "./workflows/connector-schemas.ts";
import { eventListenSchema, outsideTypesOf } from "./workflows/event-waits.ts";
import type { EventListen } from "./workflows/event-waits.ts";
import {
  bindingConnectionsSql,
  deletedPayloadsGone,
  unusedKeptDeleted,
} from "./workflows/kept-events.ts";

// Approved bindings of independent workflows (platform specification 13.2):
// which concrete resource serves each catalog binding a workflow declares
// (a connector, model, decision or event contract). A declaration is
// the workflow's requirement and grants nothing; an admin's approval, with
// the live grant it names, is what a start freezes and a run calls.
// Threat model, and how each is closed:
//
// - A declaration self-grants: an alias is served only by an active row
//   here, written by an admin of the organization (never a builder),
//   re-checked in the writing statement, and audited.
// - A binding to a resource the workflow can't use: a connector target
//   must be a permission the workflow itself holds (subject the workflow,
//   active, on that connection, allowing every operation), never its owner's, an App's or one of another
//   workflow; a model one the deployment allows; a decision's
//   deciders people still in the organization, its teams or roles. A start
//   re-reads the permission as it admits (workflow-starts.ts), so revoking
//   it stops the next start.
// - An approval serving more than was reviewed: a row is the approval of
//   one binding of the workflow, its alias's declaration as the admin
//   reviewed it (its kind, contract key and fingerprint), and serves every
//   version that declares it exactly so: one row per binding, never
//   copied, so a revocation holds for every version, an older one
//   restored and published included. A version that declares a binding anew, or otherwise, needs
//   an approval of its own, and its starts are refused until then. A
//   start requires the approval it froze still active as it is admitted.
// - A target that can't serve its contract, now or later: one function
//   answers whether it can (`requireTargetServes`), at approval and again
//   each time a start freezes its bindings (workflow-starts.ts), so an
//   approval never outlives its target. It loads the target as a call
//   would: a connector's contract as connect generates it for that
//   connection now. And it compares the real shapes with the contract's
//   exactly: each connector action's input and output JSON Schemas must
//   be the contract
//   descriptors' exact JSON Schemas, so a workflow never calls it with
//   what it doesn't take or reads back what it doesn't return. There is no
//   looser compatibility rule to apply yet, so anything but the same shape
//   is refused.
// - An App's store or functions: no target reaches them. Each App's store
//   is its own (data-stores.ts), and no workflow binding serves it.
// - A start on authority that changed: approving or revoking moves the
//   workflow's policy generation, so a start decided before is refused;
//   one that changed nothing refuses nothing.

export const approvalOf = (
  row: typeof workflowBindingApprovals.$inferSelect
): WorkflowBindingApproval => ({
  id: row.id,
  alias: row.alias,
  kind: row.kind,
  contractId: row.contractId,
  fingerprint: row.fingerprint,
  target: workflowBindingTargetSchema.parse(JSON.parse(row.target)),
  reviewedVersion: row.reviewedVersion,
  status: row.status,
  approvedBy: row.approvedBy,
  approvedAt: row.approvedAt.toISOString(),
});

const invalid = (issue: string) =>
  workflowResourceErrors.create("workflow.binding_invalid", {
    issues: [issue],
  });

/** An active permission of workflow `id`, if `permissionId` names one. */
const workflowPermission = async (env: Env, id: string, permissionId: string) =>
  await drizzle(env.DB)
    .select()
    .from(permissions)
    .where(
      and(
        eq(permissions.id, permissionId),
        eq(permissions.subjectType, "workflow"),
        eq(permissions.subjectId, id),
        eq(permissions.status, "active")
      )
    )
    .get();

/** The actions a permission row allows. */
const actionsOf = (row: { actions: string }): string[] => {
  const parsed: unknown = JSON.parse(row.actions);
  return Array.isArray(parsed)
    ? parsed.filter((action): action is string => typeof action === "string")
    : [];
};

/**
 * Refuses a brain target unless it names a permission workflow `id`
 * itself holds, active, to read the Brain (`{ type: "platform" }`,
 * `brain`). Each recall checks it again, and reads as the person its run
 * acts for (workflows/brain-calls.ts).
 */
const requireBrainServes = async (
  env: Env,
  id: string,
  target: Extract<WorkflowBindingTarget, { kind: "brain" }>
): Promise<void> => {
  const row = await workflowPermission(env, id, target.permissionId);
  if (
    row?.objectType !== "platform" ||
    row.chatId !== null ||
    !actionsOf(row).includes("brain")
  ) {
    throw invalid(
      "target.permissionId: The workflow holds no permission to read the Brain."
    );
  }
};

/**
 * That a decision's deciders name people, teams and roles that exist: the
 * organization's members (never Grasp's staff, `nameableRole`), its
 * teams, and roles.
 */
const requireDeciders = async (
  env: Env,
  deciders: readonly string[]
): Promise<void> => {
  for (const decider of deciders) {
    const [type, id = ""] = decider.split(":", 2);
    if (type === "role") {
      if (!roleSchema.safeParse(id).success) {
        throw invalid("deciders: There's no such role.");
      }
      continue;
    }
    if (type === "team") {
      // oxlint-disable-next-line no-await-in-loop -- one point lookup per decider
      const team = await drizzle(env.DB)
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.id, id), eq(teams.organizationId, organizationId)))
        .get();
      if (team === undefined) {
        throw invalid("deciders: There's no such team.");
      }
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    const role = await nameableRole(env, id);
    if (role === "staff") {
      throw invalid(
        "deciders: Grasp's staff answer no decisions: name someone of this organization."
      );
    }
    if (role === undefined) {
      throw invalid("deciders: There's no such member of the organization.");
    }
  }
};

/** `descriptor` (its JSON text) as its exact JSON Schema. */
const schemaOfDescriptor = (
  descriptor: string | undefined
): string | undefined => {
  if (descriptor === undefined) {
    return undefined;
  }
  try {
    return canonicalJson(
      jsonSchemaOf(schemaFromDescriptor(descriptor).descriptor, {
        exact: true,
      })
    );
  } catch {
    return undefined;
  }
};

/**
 * A connector operation's shape as its exact JSON Schema: the connector's
 * own schema it holds (connector-schemas.ts), or its descriptor's.
 */
const connectorShapeOf = (text: string): string | undefined =>
  envelopedSchemaText(text) ?? schemaOfDescriptor(text);

/** That a JSON Schema (as data or JSON text) is exactly `expected`. */
const sameShape = (schema: unknown, expected: string | undefined): boolean => {
  if (expected === undefined) {
    return false;
  }
  try {
    const value: unknown =
      typeof schema === "string" ? JSON.parse(schema) : schema;
    return canonicalJson(z.json().parse(value)) === expected;
  } catch {
    return false;
  }
};

/**
 * Refuses a connector target that can't serve the catalog contract `key`
 * now: the workflow's own connection permission, and the contract connect
 * generates for that connection (`target.contract`), read now as a call
 * reads it. Every operation the catalog contract names must be an action
 * of it, which the permission allows, of exactly the contract's input and
 * output shapes. A connection that is gone, a contract it no longer
 * serves, or a server that can't list it now is refused: nothing is
 * approved, or started, on a shape nobody could read.
 */
const requireConnectorServes = async (
  env: Env,
  id: string,
  key: string,
  target: Extract<WorkflowBindingTarget, { kind: "connector" }>
): Promise<void> => {
  const row = await workflowPermission(env, id, target.permissionId);
  if (row?.objectType !== "connection") {
    throw invalid(
      "target.permissionId: The workflow holds no such connection permission."
    );
  }
  const contracts = await resolveCatalogKeys(env, [key]);
  const operations = Object.entries(
    contracts.get(key)?.contract.operations ?? {}
  );
  let served: ConnectorContract;
  try {
    served = await env.CONNECT.connectorContract({
      contract: target.contract,
      connectionId: row.objectId,
    });
  } catch (error) {
    if (isExpectedError(error)) {
      throw invalid(
        "target.contract: The connection doesn't serve that contract now."
      );
    }
    throw error;
  }
  const allowed = actionsOf(row);
  const actions = Object.values(served.actions);
  const serves =
    operations.length > 0 &&
    operations.every(([operation, shape]) => {
      const action = actions.find(({ tool }) => tool === operation);
      return (
        action !== undefined &&
        allowed.includes(action.tool) &&
        sameShape(action.input, connectorShapeOf(shape.input)) &&
        sameShape(action.output, connectorShapeOf(shape.output)) &&
        // A file answer, or attaching files (GRA-887), that the contract
        // records is the connector's too. One it doesn't record, the
        // connector may offer: the contract never asks for it (a call's
        // `into`, or `from`, is refused unless the sealed contract records
        // it, resource-calls.ts), and its shapes are compared above all
        // the same.
        (shape.answersFile !== true || action.answersFile === true) &&
        (shape.takesFiles !== true || action.takesFiles === true)
      );
    });
  if (!serves) {
    throw invalid(
      "target.contract: The connection's actions aren't the contract's operations, each of its exact shape, allowed by the permission."
    );
  }
};

/**
 * Refuses an event binding's target naming `source` unless it serves a
 * contract taking `sourced` from a webhook source: a live event source
 * for a contract that takes types from one, none for any other.
 */
const requireSourceServes = async (
  env: Env,
  sourced: readonly string[],
  source: string | undefined
): Promise<void> => {
  if (sourced.length === 0) {
    if (source !== undefined) {
      throw invalid(
        "target.source: Its contract takes no events from a webhook source."
      );
    }
    return;
  }
  if (source === undefined) {
    throw invalid(
      "target.source: Name the webhook source whose events its contract takes."
    );
  }
  const live = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(and(eq(eventSources.id, source), isNull(eventSources.deletedAt)))
    .get();
  if (live === undefined) {
    throw invalid("target.source: No such webhook source.");
  }
};

/**
 * Refuses an event binding's target naming grant `permissionId` unless it
 * serves a contract taking `types` from a connection: workflow `id`'s own
 * active grant on a connection that is connected and reports each type,
 * on a part of it exactly as the type has its events (the whole
 * connection, a part, or either) and one connect listens on for it
 * (`ConnectApi.listensOn`), allowing the read action whose data each type
 * carries. What connect said, which it then listens by: the
 * personal connection's owner, and each type's read action.
 */
const requireConnectionServes = async (
  env: Env,
  id: string,
  permissionId: string,
  types: readonly string[]
): Promise<EventListen> => {
  const held = await workflowPermission(env, id, permissionId);
  if (held?.objectType !== "connection" || held.chatId !== null) {
    throw invalid(
      "target.permissionId: Not the workflow's own active grant on a connection."
    );
  }
  const [owner] = await env.CONNECT.connectionOwners([held.objectId]);
  if (owner === undefined || owner.status === "disconnected") {
    throw invalid("target.permissionId: Its connection isn't connected.");
  }
  const reported = await env.CONNECT.connectionEvents(held.objectId);
  const allowed = actionsOf(held);
  const actions: Record<string, string> = {};
  for (const type of types) {
    const heard = reported.find((each) => each.type === type);
    if (heard === undefined) {
      throw invalid(
        `target.permissionId: Its connection reports no ${type} events.`
      );
    }
    if (heard.resource === "none" && held.resource !== null) {
      throw invalid(
        `target.permissionId: ${type} is an event of the whole connection, and the grant is on a part of it.`
      );
    }
    if (heard.resource === "required" && held.resource === null) {
      throw invalid(
        `target.permissionId: ${type} is an event of a part of the connection, such as a mailbox or a drive, and the grant is on all of it.`
      );
    }
    if (!allowed.includes(heard.action)) {
      throw invalid(
        `target.permissionId: The grant doesn't allow ${heard.action}, which reads what ${type} carries.`
      );
    }
    // What part each type's events come from is connect's to say (a
    // mailbox, a drive): one it would never listen on wakes no wait.
    // oxlint-disable-next-line no-await-in-loop -- a contract takes a few types
    if (!(await env.CONNECT.listensOn(held.objectId, type, held.resource))) {
      throw invalid(
        `target.permissionId: ${type} events don't come from the part of the connection the grant is on.`
      );
    }
    actions[type] = heard.action;
  }
  return { owner: owner.ownerUserId, actions };
};

/**
 * Refuses an event binding's target unless it serves `declared` for
 * workflow `id`: one whose contract takes types from a webhook source
 * names a live source, one whose contract takes a connection's events
 * names the workflow's grant on it (`requireConnectionServes`, what
 * connect said then), and any other names neither.
 */
const requireEventServes = async (
  env: Env,
  id: string,
  declared: PinnedBinding,
  target: Extract<WorkflowBindingTarget, { kind: "event" }>
): Promise<EventListen | undefined> => {
  const outside = await outsideTypesOf(env, declared);
  if (outside?.ingress === "connector") {
    if (target.permissionId === undefined) {
      throw invalid(
        "target.permissionId: Name the workflow's grant on the connection whose events its contract takes."
      );
    }
    return await requireConnectionServes(
      env,
      id,
      target.permissionId,
      outside.types
    );
  }
  if (target.permissionId !== undefined) {
    throw invalid(
      "target.permissionId: Its contract takes no events from a connection."
    );
  }
  await requireSourceServes(
    env,
    outside?.ingress === "webhook" ? outside.types : [],
    target.source
  );
  return undefined;
};

/**
 * Whether approval `approvalId` still hears its connection's events as
 * its target serves them now (`served`, `requireTargetServes`): the same
 * owner, and each type by the same read action. Connect listens by the
 * action the approval kept, so after a connector release reads a type by
 * another, a run's waits would never wake: a start is refused until the
 * binding is approved again.
 */
export const listensAsApproved = async (
  env: Env,
  approvalId: string,
  served: EventListen
): Promise<boolean> => {
  const row = await drizzle(env.DB)
    .select({ eventListen: workflowBindingApprovals.eventListen })
    .from(workflowBindingApprovals)
    .where(eq(workflowBindingApprovals.id, approvalId))
    .get();
  const kept =
    row?.eventListen === null || row?.eventListen === undefined
      ? undefined
      : eventListenSchema.safeParse(JSON.parse(row.eventListen)).data;
  return (
    kept !== undefined &&
    kept.owner === served.owner &&
    canonicalJson(kept.actions) === canonicalJson(served.actions)
  );
};

/**
 * Refuses `target` unless it can serve `declared` for workflow `id` now,
 * as the threat model above says (`workflow.binding_invalid`, naming why):
 * the one answer approving and starting both take. For an event binding
 * on a connection's grant, what connect said of it (`EventListen`).
 */
export const requireTargetServes = async (
  env: Env,
  id: string,
  declared: PinnedBinding,
  target: WorkflowBindingTarget
): Promise<EventListen | undefined> => {
  if (target.kind !== declared.kind) {
    throw invalid("target: Its kind isn't the binding's.");
  }
  switch (target.kind) {
    case "model": {
      const { models: allowed } = await modelSettings(env);
      if (!allowed.includes(target.model)) {
        throw invalid("target.model: The deployment doesn't allow it.");
      }
      break;
    }
    case "connector": {
      await requireConnectorServes(env, id, declared.contractId, target);
      break;
    }
    case "decision": {
      await requireDeciders(env, target.deciders);
      break;
    }
    case "event": {
      // An event's contract says which types it admits and with what
      // data, and every send is checked on its own. One whose contract
      // takes types from a webhook source names the live source whose
      // events reach it, one taking a connection's the workflow's grant
      // on it, and only such ones name either (event-waits.ts).
      return await requireEventServes(env, id, declared, target);
    }
    case "files": {
      // Nothing outside the run serves its own files (GRA-724).
      break;
    }
    case "brain": {
      await requireBrainServes(env, id, target);
      break;
    }
    default: {
      target satisfies never;
    }
  }
  return undefined;
};

/**
 * What the audit log records of an approval's target: what serves the
 * binding, by its IDs, never a decision's deciders.
 */
const targetDetail = (
  target: WorkflowBindingTarget
): Record<string, string | number> => {
  switch (target.kind) {
    case "model": {
      return { targetKind: target.kind, model: target.model };
    }
    case "connector": {
      return {
        targetKind: target.kind,
        permissionId: target.permissionId,
        targetContract: target.contract,
      };
    }
    case "decision": {
      return { targetKind: target.kind, deciders: target.deciders.length };
    }
    case "event": {
      return {
        targetKind: target.kind,
        ...(target.source === undefined ? {} : { source: target.source }),
        ...(target.permissionId === undefined
          ? {}
          : { permissionId: target.permissionId }),
      };
    }
    case "brain": {
      return { targetKind: target.kind, permissionId: target.permissionId };
    }
    case "files": {
      return { targetKind: target.kind };
    }
    default: {
      return target satisfies never;
    }
  }
};

/**
 * Whether an approval serves workflow `id`'s binding `declared`: it is
 * active and was given for that exact declaration, whichever version
 * declares it. Each part a value, or a column of the query it is in.
 */
export const servesBinding = (
  id: string | SQLWrapper,
  declared: { [Part in keyof PinnedBinding]: PinnedBinding[Part] | SQLWrapper }
): SQL | undefined =>
  and(
    eq(workflowBindingApprovals.workflowResourceId, id),
    eq(workflowBindingApprovals.alias, declared.alias),
    eq(workflowBindingApprovals.kind, declared.kind),
    eq(workflowBindingApprovals.contractId, declared.contractId),
    eq(workflowBindingApprovals.fingerprint, declared.fingerprint),
    // Written out, not bound: the index of active approvals is then used
    // however SQLite plans the statement.
    eq(workflowBindingApprovals.status, sql`'active'`)
  );

/**
 * The active approval serving `binding`, one of workflow `id`'s, if there
 * is one (`servesBinding`).
 */
export const approvalServing = async (
  env: Env,
  id: string,
  binding: PinnedBinding
): Promise<WorkflowBindingApproval | undefined> => {
  const row = await drizzle(env.DB)
    .select()
    .from(workflowBindingApprovals)
    .where(servesBinding(id, binding))
    .get();
  return row === undefined ? undefined : approvalOf(row);
};

/**
 * The statements revoking `previous`, the active approval `replacement`
 * replaces, if the binding had one, by `by` while `holds`: audited with
 * what replaced it. Without one, the update names no row and its event
 * isn't kept.
 */
const previousRevoked = (
  db: DrizzleD1Database,
  by: Identity,
  previous: WorkflowBindingApproval | undefined,
  replacement: typeof workflowBindingApprovals.$inferSelect,
  holds: SQL
) =>
  [
    db
      .update(workflowBindingApprovals)
      .set({
        status: "revoked",
        revokedBy: by.userId,
        revokedAt: replacement.approvedAt,
      })
      .where(
        and(
          eq(workflowBindingApprovals.id, previous?.id ?? ""),
          eq(workflowBindingApprovals.status, "active"),
          holds
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "workflow.binding.revoked",
      target: { type: "workflow_resource", id: replacement.workflowResourceId },
      detail: {
        approval: previous?.id ?? replacement.id,
        replacedBy: replacement.id,
      },
    }),
  ] as const;

/**
 * Approves `input` for workflow `id`, for `by`, one of the organization's
 * own admins: the alias, its target and the version they reviewed, which
 * must declare the alias as a catalog binding of the target's kind. It
 * serves every version declaring the alias exactly so, and replaces the
 * binding's earlier approval in the same batch.
 */
export const approveWorkflowBinding = async (
  env: Env,
  by: Identity,
  id: unknown,
  input: unknown
): Promise<WorkflowBindingApproval> => {
  requireAdmin(by);
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const { alias, target, reviewed } = workflowResourceErrors.parse(
    "workflow.binding_invalid",
    workflowBindingApprovalSchema,
    input
  );
  const versions = await bindingsOf(env, workflow.id);
  const declared = versions
    .get(reviewed.version)
    ?.find((binding) => binding.alias === alias);
  if (declared === undefined) {
    throw invalid(
      "alias: The version reviewed declares no such catalog binding."
    );
  }
  const listen = await requireTargetServes(env, workflow.id, declared, target);
  // A personal connection's owner approving it themself consents to its
  // events being heard for it (event-waits.ts `consented`); no one else's
  // approval does (GRA-2473 lets an owner who isn't an admin consent).
  const consentedBy =
    listen?.owner !== undefined && listen.owner === by.userId
      ? by.userId
      : null;
  const approvedAt = new Date();
  const row: typeof workflowBindingApprovals.$inferSelect = {
    id: crypto.randomUUID(),
    workflowResourceId: workflow.id,
    alias,
    kind: declared.kind,
    contractId: declared.contractId,
    fingerprint: declared.fingerprint,
    target: JSON.stringify(target),
    reviewedVersion: reviewed.version,
    status: "active",
    approvedBy: by.userId,
    approvedAt,
    revokedBy: null,
    revokedAt: null,
    eventListen: listen === undefined ? null : JSON.stringify(listen),
    ownerConsentedBy: consentedBy,
    ownerConsentedAt: consentedBy === null ? null : approvedAt,
  };
  // Only while `by` is still an admin and the workflow is live, read in
  // the batch. Versions never change, so every version declaring the
  // binding so declares what was reviewed.
  const holds = sql`${stillAdminSql(env, by)} AND EXISTS (SELECT 1 FROM workflow_resources
    WHERE id = ${workflow.id} AND deleted_at IS NULL)`;
  // The connections this binding's approvals, old and new, are on: what
  // the earlier one's personal kept events may lose their use with.
  const connections = bindingConnectionsSql(
    sql`approval.workflow_resource_id = ${workflow.id} AND approval.alias = ${alias}`
  );
  const consentedGrant =
    consentedBy === null ||
    !("permissionId" in target) ||
    target.permissionId === undefined
      ? undefined
      : await workflowPermission(env, workflow.id, target.permissionId);
  const consentedOn = consentedGrant?.objectId;
  // The binding's approval until now, if it had one: revoked by its ID in
  // the same batch, audited as replaced.
  const previous = await approvalServing(env, workflow.id, declared);
  const db = drizzle(env.DB);
  const landed = sql`EXISTS (SELECT 1 FROM workflow_binding_approvals WHERE id = ${row.id})`;
  const replaced = [
    ...previousRevoked(db, by, previous, row, holds),
    db.insert(workflowBindingApprovals).select(
      sql`SELECT ${row.id}, ${row.workflowResourceId}, ${row.alias}, ${row.kind},
        ${row.contractId}, ${row.fingerprint}, ${row.target}, ${row.reviewedVersion},
        'active', ${row.approvedBy}, ${row.approvedAt.getTime()}, NULL, NULL,
        ${row.eventListen}, ${row.ownerConsentedBy}, ${row.ownerConsentedAt?.getTime() ?? null}
        WHERE ${holds}`
    ),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "workflow.binding.approved",
      target: { type: "workflow_resource", id: workflow.id },
      detail: {
        approval: row.id,
        alias,
        kind: row.kind,
        contract: row.contractId,
        fingerprint: row.fingerprint,
        reviewedVersion: reviewed.version,
        ...targetDetail(target),
        // Its connection's owner approved it: their consent to its
        // events being heard for this approval.
        ...(consentedBy === null
          ? {}
          : { ownerConsent: consentedBy, connection: consentedOn ?? null }),
      },
    }),
    nextGeneration(db, workflow.id, landed),
  ] as const;
  let written;
  try {
    written = await auditedBatch(env, db, [
      ...replaced,
      // An event binding may let outsiders send its runs events
      // (app-provenance.ts `outsideIn`): what every App holding the
      // workflow's data may hold widens (data-policy.ts). Another kind
      // names a grant, which widened as it landed, or brings in no source.
      ...reachWidened(
        db,
        actorOf(by),
        { kind: "workflow", id: workflow.id },
        declared.kind === "event" ? landed : sql`0`,
        { approval: row.id }
      ),
      // The earlier approval's personal kept events with no use left;
      // last, so the batch's last results are the events it deleted.
      ...unusedKeptDeleted(db, connections),
    ]);
  } catch (error) {
    // Another approval of the binding took its place since `previous` was
    // read: the unique active approval refused this one, and the batch
    // changed nothing.
    if (isUniqueViolation(error)) {
      log.warn("workflow.binding_approve_conflict", errorFields(error));
      throw workflowResourceErrors.create("workflow.binding_conflict");
    }
    throw error;
  }
  // The revocations `reachWidened` kept: its first statement, right after
  // the replacement's.
  await tellKept(env, written[replaced.length]);
  await deletedPayloadsGone(env, written);
  const stored = await drizzle(env.DB)
    .select()
    .from(workflowBindingApprovals)
    .where(eq(workflowBindingApprovals.id, row.id))
    .get();
  if (stored === undefined) {
    // `by` stopped being an admin, or the workflow was deleted, as it ran:
    // only the second is the workflow's.
    await requireStillAdmin(env, by);
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  return approvalOf(stored);
};

/**
 * Revokes approval `approval` of workflow `id`, for `by`, one of the
 * organization's own admins: the next start of any version that declares
 * its binding is refused, whichever version is live now or later.
 * Revoking one already revoked changes nothing; one of another workflow's
 * is no such approval.
 */
export const revokeWorkflowBinding = async (
  env: Env,
  by: Identity,
  id: unknown,
  approval: unknown
): Promise<void> => {
  requireAdmin(by);
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const parsed = identifierSchema.safeParse(approval);
  if (!parsed.success) {
    throw invalid("approval: There's no such approval.");
  }
  const db = drizzle(env.DB);
  const revokedAt = new Date();
  const revoked = sql`EXISTS (SELECT 1 FROM ${workflowBindingApprovals}
        WHERE ${eq(workflowBindingApprovals.id, parsed.data)}
          AND ${eq(workflowBindingApprovals.status, "revoked")}
          AND ${eq(workflowBindingApprovals.revokedAt, revokedAt)})`;
  const connections = bindingConnectionsSql(
    sql`approval.id = ${parsed.data} AND approval.workflow_resource_id = ${workflow.id}`
  );
  const results = await auditedBatch(env, db, [
    db
      .update(workflowBindingApprovals)
      .set({ status: "revoked", revokedBy: by.userId, revokedAt })
      .where(
        and(
          eq(workflowBindingApprovals.id, parsed.data),
          eq(workflowBindingApprovals.workflowResourceId, workflow.id),
          eq(workflowBindingApprovals.status, "active"),
          stillAdminSql(env, by)
        )
      )
      .returning({ id: workflowBindingApprovals.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "workflow.binding.revoked",
      target: { type: "workflow_resource", id: workflow.id },
      detail: { approval: parsed.data },
    }),
    nextGeneration(db, workflow.id, revoked),
    // Its personal kept events with no use left; last, so the batch's
    // last results are the events it deleted.
    ...unusedKeptDeleted(db, connections),
  ]);
  await deletedPayloadsGone(env, results);
  const [[changed]] = results;
  if (changed !== undefined) {
    return;
  }
  // Revoked already, or `by` is no longer an admin: only that refuses.
  // An ID of no approval of this workflow's is no such approval.
  await requireStillAdmin(env, by);
  const found = await db
    .select({ id: workflowBindingApprovals.id })
    .from(workflowBindingApprovals)
    .where(
      and(
        eq(workflowBindingApprovals.id, parsed.data),
        eq(workflowBindingApprovals.workflowResourceId, workflow.id)
      )
    )
    .get();
  if (found === undefined) {
    throw invalid("approval: There's no such approval.");
  }
};
