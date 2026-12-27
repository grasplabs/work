import type { AnyBinding } from "@grasp-os/runtime/app";
import { actionBinding } from "@grasp-os/runtime/host";
import { checkEvidencePath } from "@grasp-os/shared/app-releases";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import {
  bindingApprovalSchema,
  bindingErrors,
  bindingSubjectSchema,
  bindingTargetSchema,
} from "@grasp-os/shared/binding-approvals";
import type {
  BindingApproval,
  BindingApprovalInput,
  BindingSubject,
  BindingTarget,
  ListedBindingApproval,
} from "@grasp-os/shared/binding-approvals";
import { identifierSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin, requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { CatalogBindingKind } from "@grasp-os/shared/workflow-resources";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, asc, eq, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { appFor, findApp } from "../apps/apps.ts";
import { loadRelease } from "../apps/versions/releases.ts";
import {
  auditedBatch,
  outboxedIfChanged,
  outboxedWhere,
} from "../audit/outbox.ts";
import type { Acting } from "../auth/identity.ts";
import {
  bindingApprovals,
  permissions,
  sdkReleaseManifests,
  sdkResourceBindings,
} from "../db/core/schema.ts";
import { conditionHolds as holdsIn, isUniqueViolation } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { requireStillAdmin, stillAdminSql } from "../organization/admin.ts";
import { tellKept } from "../permissions/access-revocations.ts";
import { dropHeldFor } from "../permissions/permissions.ts";
import { reachWidened } from "../permissions/reach-widened.ts";
import type { PinnedBinding } from "../workflows/definition-checks.ts";
import { eventListenSchema } from "../workflows/event-waits.ts";
import type { EventListen } from "../workflows/event-waits.ts";
import {
  bindingConnectionsSql,
  deletedPayloadsGone,
  unusedKeptDeleted,
} from "../workflows/kept-events.ts";
import { nextGeneration, requireWorkflowRole } from "../workflows/resources.ts";
import { versionBindingsOf } from "../workflows/versions.ts";
import { targetKindOf, unchecked } from "./resource-adapter.ts";
import { declarationHash, declaredContract } from "./resource-declarations.ts";
import {
  appTargetServes,
  grantOf,
  orgReads,
  requireTargetServes,
} from "./targets.ts";

// Approved bindings (spec 12, 13.2, 16.1, 32.3): which concrete resource
// serves each binding an App or an independent workflow declares, one
// system for both. A declaration is its subject's requirement and grants
// nothing; an admin's approval, with the live grant it names, is what an
// App's request resolves and a workflow's start freezes. Threat model,
// and how each is closed:
//
// - A declaration self-grants: an alias is served only by an active row
//   here, which only an admin of the organization writes (never a
//   builder), re-checked in the writing statement (`stillAdminSql`), and
//   audited (`app.resource_binding.*`, `workflow.binding.*`). No request,
//   manifest or code names a target.
// - A demoted admin acts: approving and revoking write only while their
//   statement still finds them an admin; one that wrote nothing because
//   they no longer are is refused with `role.forbidden`
//   (`requireStillAdmin`).
// - An approval serves more than was reviewed: a row is the approval of
//   one declaration of its subject (its alias, kind, contract and the
//   declaration's hash, `servesBinding`). Keeping an alias and contract
//   while changing the code could send data elsewhere. Connector approvals
//   require the reviewed workflow version or an identical executable App.
//   A swept App version can be sealed again. Even for the same version,
//   the seal must have existed when the admin approved it.
//   Approving another workflow version leaves earlier runs alone.
// - A binding to a resource its subject can't use, now or later: one
//   check per kind (targets.ts), at approval and again each time
//   it is used: an App's request asks its adapter what the target serves
//   now, and refuses a contract that drifted from the one pinned
//   (`fingerprint`); a workflow's start checks the target again.
// - An approval races another, or a version change: the batch revokes the
//   approval it replaces by its ID, audited as replaced, and writes only
//   while the replaced one is still active; the unique active approval
//   per declaration (and workflow connector version) refuses the second
//   of two at once (`binding.conflict`). For Apps and workflow connectors,
//   the reviewed version must still be current as the approval lands.
// - An admin approves over another's change they never saw, one after the
//   other: a page names the approval it showed, or none, and it lands only
//   over that one, for the version still live.
// - What a revoked approval allowed outlives it: an App's held actions
//   through it are dropped at connect (`dropHeldFor`); a workflow's policy
//   generation moves, so a start decided before is refused, and its
//   personal kept events with no use left are deleted in the same batch.
// - A personal connection's events heard without its owner: an event
//   approval on a connection's grant keeps what connect said of it
//   (`event_listen`), and its owner's consent (`owner_consented_by`) only
//   when they approve it themself. Consent is to that approval alone: a
//   new approval, one replacing it included, has none.
// - Someone else learning which subject reaches what: approving and
//   revoking are for admins; a subject's list for those who may read its
//   settings.

type Row = typeof bindingApprovals.$inferSelect;

/** One declaration of a binding, as a version of its subject records it. */
export interface Declaration {
  readonly alias: string;
  readonly kind: CatalogBindingKind;
  readonly contractId: string;
  readonly declarationHash: string;
}

/** A workflow version's catalog binding, as a declaration: its contract's fingerprint is its hash. */
export const declarationOfPinned = (binding: PinnedBinding): Declaration => ({
  alias: binding.alias,
  kind: binding.kind,
  contractId: binding.contractId,
  declarationHash: binding.fingerprint,
});

/** An App's binding declaration, as its sealed release records it. */
export const declarationOfApp = async (
  declaration: AnyBinding
): Promise<Declaration> => ({
  alias: declaration.alias,
  kind: targetKindOf(declaration),
  contractId: declaredContract(declaration),
  declarationHash: await declarationHash(declaration),
});

/**
 * A row as the API returns it. A target that doesn't parse is a damaged
 * row, never one to leave out: it fails whatever reads it.
 */
export const approvalOf = (row: Row): BindingApproval => {
  const target = bindingTargetSchema.parse(JSON.parse(row.target));
  if (target.kind !== row.kind) {
    throw new Error(
      `Binding approval ${row.id} target kind ${target.kind} does not match row kind ${row.kind}`
    );
  }
  return {
    id: row.id,
    subject: { type: row.subjectType, id: row.subjectId },
    alias: row.alias,
    kind: row.kind,
    contractId: row.contractId,
    declarationHash: row.declarationHash,
    fingerprint: row.fingerprint,
    target,
    reviewedVersion: row.reviewedVersion,
    status: row.status,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt.toISOString(),
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
};

/** `subject`'s own approvals, as a condition. */
export const ofSubject = (subject: {
  type: BindingSubject["type"];
  id: string | SQLWrapper;
}): SQL | undefined =>
  and(
    eq(bindingApprovals.subjectType, subject.type),
    eq(bindingApprovals.subjectId, subject.id)
  );

/**
 * A README edit changes the source tree and its verification report.
 * Compare everything else in the canonical seal, including every module,
 * page, dependency, definition and store. A missing seal or report yields
 * NULL, which never matches with SQL equality.
 */
const executableOf = (manifest: SQL): SQL =>
  sql`json_remove(${manifest}, '$.resourceVersion', '$.sourceTreeHash',
    '$.verificationReportHash', (SELECT '$.artifacts[' || key || ']'
      FROM json_each(${manifest}, '$.artifacts')
      WHERE json_extract(value, '$.path') = ${checkEvidencePath}))`;

/**
 * An unchanged action can send data to a new recipient. Only carry a
 * connector approval forward when the sealed App still runs identically.
 */
export const servesVersion = (
  type: BindingSubject["type"],
  version: number | SQLWrapper
): SQL => {
  const matches =
    type === "workflow"
      ? eq(bindingApprovals.reviewedVersion, version)
      : sql`EXISTS (
      SELECT 1 FROM ${sdkReleaseManifests} AS reviewed
      JOIN ${sdkReleaseManifests} AS requested ON requested.app_id = reviewed.app_id
      WHERE reviewed.app_id = ${bindingApprovals.subjectId}
        AND reviewed.version = ${bindingApprovals.reviewedVersion}
        AND reviewed.sealed_at <= ${bindingApprovals.approvedAt}
        AND reviewed.revoked_at IS NULL
        AND requested.revoked_at IS NULL
        AND requested.version = ${version}
        AND (requested.version = reviewed.version
          OR ${executableOf(sql`reviewed.manifest`)} = ${executableOf(sql`requested.manifest`)})
    )`;
  return sql`(${bindingApprovals.kind} <> 'connector' OR ${matches})`;
};

/**
 * An active approval of this declaration. Replacement uses the same
 * key as the unique index, even when the new App needs fresh approval.
 */
const servesBinding = (
  subject: { type: BindingSubject["type"]; id: string | SQLWrapper },
  declared: { [Part in keyof Declaration]: Declaration[Part] | SQLWrapper },
  version: number | SQLWrapper | "replacingApp"
): SQL | undefined =>
  and(
    ofSubject(subject),
    version === "replacingApp"
      ? undefined
      : servesVersion(subject.type, version),
    eq(bindingApprovals.alias, declared.alias),
    eq(bindingApprovals.kind, declared.kind),
    eq(bindingApprovals.contractId, declared.contractId),
    eq(bindingApprovals.declarationHash, declared.declarationHash),
    // Written out, not bound: the index of active approvals is then used
    // however SQLite plans the statement.
    eq(bindingApprovals.status, sql`'active'`)
  );

/** Join a version's recorded declarations to the approvals that serve them. */
export const servesRecordedBinding = (type: BindingSubject["type"]) => {
  const declared = sdkResourceBindings;
  return servesBinding(
    { type, id: declared.resourceId },
    {
      alias: declared.alias,
      kind: declared.kind,
      contractId: sql`coalesce(${declared.contractId}, ${declared.targetId})`,
      declarationHash: declared.schemaHash,
    },
    declared.resourceVersion
  );
};

/** The active approval serving `subject`'s `declared` binding, if there is one. */
export const approvalServing = async (
  env: Env,
  subject: BindingSubject,
  declared: Declaration,
  version: number | "replacingApp"
): Promise<BindingApproval | undefined> => {
  const row = await drizzle(env.DB)
    .select()
    .from(bindingApprovals)
    .where(servesBinding(subject, declared, version))
    .get();
  return row === undefined ? undefined : approvalOf(row);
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
    .select({ eventListen: bindingApprovals.eventListen })
    .from(bindingApprovals)
    .where(eq(bindingApprovals.id, approvalId))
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
 * What the audit log records of an approval's target: what serves the
 * binding, by its IDs, never a decision's deciders.
 */
const targetDetail = (
  target: BindingTarget
): Record<string, AuditDetailValue> => {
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

type Admin = Identity & Pick<Acting, "actor">;

/**
 * The audit event of `what` done to an approval of `subject`, with
 * `detail`: an App's actions and target as the audit log has always
 * named them, a workflow's as it has named its own.
 */
const auditOf = (
  by: Admin,
  subject: BindingSubject,
  what: "approved" | "revoked",
  detail: Record<string, AuditDetailValue>
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action:
    subject.type === "app"
      ? `app.resource_binding.${what}`
      : `workflow.binding.${what}`,
  target:
    subject.type === "app"
      ? { type: "app", id: subject.id }
      : { type: "workflow_resource", id: subject.id },
  detail,
});

/** `subject` as the client sent it, or `binding.invalid`. */
const subjectOf = (input: unknown): BindingSubject =>
  bindingErrors.parse("binding.invalid", bindingSubjectSchema, input);

/**
 * What approving `alias` of `subject`, as its version `version` declares
 * it, checks and writes under: its declaration, the check of a target
 * against it, what the batch requires as it writes, and why it wrote
 * nothing while the admin still is one.
 */
interface Reviewing {
  readonly declared: Declaration;
  /**
   * Refuses `target` unless it serves the declaration now: what it
   * serves, for an App (`fingerprint`), and what connect said of a
   * connection whose events it hears.
   */
  readonly check: (target: BindingTarget) => Promise<{
    fingerprint: string | null;
    listen: EventListen | undefined;
  }>;
  /** That the subject is still as reviewed, as SQL. */
  readonly holds: SQL;
  /** Why nothing was written, once the admin is found still one. */
  readonly gone: () => Error;
}

/** An App's binding of `alias`, as its current version `version` declares it. */
const reviewingApp = async (
  env: Env,
  id: string,
  alias: string,
  version: number
): Promise<Reviewing> => {
  const found = await findApp(env, id);
  if (found.currentVersion !== version) {
    throw bindingErrors.create("binding.conflict");
  }
  const release = await loadRelease(env, found.id, version);
  const declaration = actionBinding(release.app, alias);
  if (declaration === undefined) {
    throw bindingErrors.create("binding.undeclared");
  }
  return {
    declared: await declarationOfApp(declaration),
    check: async (target) => {
      const served = await appTargetServes(env, found.id, declaration, target);
      // Asked live, as a request asks: never left unchecked.
      if (served === unchecked) {
        throw bindingErrors.create("binding.invalid");
      }
      return { fingerprint: served.fingerprint, listen: undefined };
    },
    // Only while the reviewed version is still current.
    holds: sql`(SELECT current_version FROM apps WHERE id = ${found.id}) IS ${version}`,
    gone: () => bindingErrors.create("binding.conflict"),
  };
};

/** What an admin reviewed: the version, and the approval they saw serve the binding, if they say. */
type Reviewed = BindingApprovalInput["reviewed"];

/** A workflow's catalog binding `alias`, as its version `version` declares it. */
const reviewingWorkflow = async (
  env: Env,
  by: Admin,
  id: string,
  alias: string,
  { version, approval }: Reviewed
): Promise<Reviewing> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const versions = await versionBindingsOf(env, workflow.id, [version]);
  const pinned = versions
    .get(version)
    ?.find((binding) => binding.alias === alias);
  if (pinned === undefined) {
    throw bindingErrors.create("binding.undeclared");
  }
  // A connector's review is of the version's code; one that names the
  // approval it saw is of what is live.
  const ofLive = pinned.kind === "connector" || approval !== undefined;
  return {
    declared: declarationOfPinned(pinned),
    check: async (target) => ({
      fingerprint: null,
      listen: await requireTargetServes(
        env,
        orgReads(env),
        workflow.id,
        pinned,
        target
      ),
    }),
    // A publish during the target check invalidates such a review.
    holds: sql`EXISTS (SELECT 1 FROM workflow_resources
      WHERE id = ${workflow.id} AND deleted_at IS NULL
      ${ofLive ? sql`AND current_version = ${version}` : sql``})`,
    gone: () =>
      ofLive
        ? bindingErrors.create("binding.conflict")
        : workflowResourceErrors.create("workflow.resource_unavailable"),
  };
};

/**
 * The statements a revocation of `subject`'s approvals adds beside its
 * own: for a workflow, its policy generation moved (`landed` SQL that it
 * did) and the personal kept events of the connections `which` (SQL on
 * an alias `approval`) names that lost their use, last, so the batch's
 * last results are the events deleted; nothing for an App.
 */
const afterRevoking = (
  db: DrizzleD1Database & { $client: D1Database },
  subject: BindingSubject,
  landed: SQL,
  which: SQL
) =>
  subject.type === "workflow"
    ? [
        nextGeneration(db, subject.id, landed),
        ...unusedKeptDeleted(db, bindingConnectionsSql(which)),
      ]
    : [];

/**
 * Drops the held actions an App's calls made through `approval` once it
 * no longer serves: none of them could run. Only an App's calls hold
 * through an approval; a workflow's stop with its start.
 */
const droppedHeld = async (
  env: Env,
  subject: BindingSubject,
  approval: string
): Promise<void> => {
  if (subject.type === "app") {
    await dropHeldFor(env, { appId: subject.id, bindingId: approval });
  }
};

/**
 * The consent `by` gives approving `target` for `subject`, with the
 * connection it is on: a personal connection's owner approving it
 * themself consents to its events being heard for it (event-waits.ts
 * `consented`); no one else's approval does (GRA-2473 lets an owner who
 * isn't an admin consent).
 */
const consentOf = async (
  env: Env,
  by: Admin,
  subject: BindingSubject,
  target: BindingTarget,
  listen: EventListen | undefined
): Promise<{ by: string; connection: string | null } | undefined> => {
  if (listen?.owner === undefined || listen.owner !== by.userId) {
    return undefined;
  }
  const permission = "permissionId" in target ? target.permissionId : undefined;
  const grant =
    permission === undefined
      ? undefined
      : await grantOf(env, subject, permission);
  return { by: by.userId, connection: grant?.objectId ?? null };
};

/** The batch statements that replace `previous` (if any) with `row` and audit both. */
const replacementStatements = (
  db: DrizzleD1Database,
  by: Admin,
  subject: BindingSubject,
  row: Row,
  target: BindingTarget,
  previous: Pick<BindingApproval, "id"> | undefined,
  holds: SQL,
  landed: SQL,
  consent: { by: string; connection: string | null } | undefined
) =>
  [
    db
      .update(bindingApprovals)
      .set({
        status: "revoked",
        revokedBy: by.userId,
        revokedAt: row.approvedAt,
      })
      .where(
        and(
          eq(bindingApprovals.id, previous?.id ?? ""),
          eq(bindingApprovals.status, "active"),
          holds
        )
      ),
    // When replacing an active approval, insert only if the conditional
    // revoke above transitioned `previous` from active to revoked, so an
    // intervening concurrent revocation is never undone.
    insertWhere(
      db,
      bindingApprovals,
      row,
      previous === undefined ? holds : sql`${holds} AND changes() > 0`
    ),
    outboxedWhere(
      db,
      auditOf(by, subject, "revoked", {
        approval: previous?.id ?? row.id,
        alias: row.alias,
        replacedBy: row.id,
      }),
      previous === undefined ? sql`0` : landed
    ),
    outboxedWhere(
      db,
      auditOf(by, subject, "approved", {
        approval: row.id,
        alias: row.alias,
        kind: row.kind,
        contract: row.contractId,
        declarationHash: row.declarationHash,
        ...(row.fingerprint === null ? {} : { fingerprint: row.fingerprint }),
        reviewedVersion: row.reviewedVersion,
        ...targetDetail(target),
        // Its connection's owner approved it: their consent to its
        // events being heard for this approval.
        ...(consent === undefined
          ? {}
          : { ownerConsent: consent.by, connection: consent.connection }),
      }),
      landed
    ),
  ] as const;

/**
 * The approval of `declared` that one made as `reviewed` replaces, if any.
 * `binding.conflict` when another than the one the admin saw serves the
 * binding now: theirs would undo that one unseen, and stop the runs that
 * wait under it. One landing after this read is caught as the batch writes,
 * which replaces this one by its ID, or adds the only active one.
 */
const replacing = async (
  env: Env,
  subject: BindingSubject,
  declared: Declaration,
  { version, approval }: Reviewed
): Promise<BindingApproval | undefined> => {
  const isApp = subject.type === "app";
  const previous = await approvalServing(
    env,
    subject,
    declared,
    isApp ? "replacingApp" : version
  );
  if (approval !== undefined) {
    // An App's earlier approval may not serve the version reviewed.
    const serving = isApp
      ? await approvalServing(env, subject, declared, version)
      : previous;
    if ((serving?.id ?? null) !== approval) {
      throw bindingErrors.create("binding.conflict");
    }
  }
  return previous;
};

/**
 * Approves `input` for `subject`, for `by`, one of the organization's own
 * admins: the alias, its target and the version they reviewed, which must
 * declare the alias as a binding of the target's kind. An approval of
 * the same declaration (and version for workflow connectors) replaces
 * its predecessor in the same batch: with `reviewed.approval`, only the one
 * they saw, or none (`binding.conflict` otherwise).
 */
export const approveBinding = async (
  env: Env,
  by: Admin,
  subjectInput: unknown,
  input: unknown
): Promise<BindingApproval> => {
  requireAdmin(by);
  const subject = subjectOf(subjectInput);
  const { alias, target, reviewed } = bindingErrors.parse(
    "binding.invalid",
    bindingApprovalSchema,
    input
  );
  const reviewing =
    subject.type === "app"
      ? await reviewingApp(env, subject.id, alias, reviewed.version)
      : await reviewingWorkflow(env, by, subject.id, alias, reviewed);
  const { declared } = reviewing;
  if (target.kind !== declared.kind) {
    throw bindingErrors.create("binding.invalid", {
      issues: ["target: Its kind isn't the binding's."],
    });
  }
  const { fingerprint, listen } = await reviewing.check(target);
  const consent = await consentOf(env, by, subject, target, listen);
  const approvedAt = new Date();
  const row: Row = {
    id: crypto.randomUUID(),
    subjectType: subject.type,
    subjectId: subject.id,
    alias,
    kind: declared.kind,
    contractId: declared.contractId,
    declarationHash: declared.declarationHash,
    fingerprint,
    target: canonicalJson(target),
    reviewedVersion: reviewed.version,
    status: "active",
    approvedBy: by.userId,
    approvedAt,
    revokedBy: null,
    revokedAt: null,
    eventListen: listen === undefined ? null : JSON.stringify(listen),
    ownerConsentedBy: consent?.by ?? null,
    ownerConsentedAt: consent === undefined ? null : approvedAt,
  };
  const holds = sql`${stillAdminSql(env, by)} AND ${reviewing.holds}`;
  // The declaration's approval until now, if it had one: revoked by its ID
  // in the same batch, audited as replaced. Without one, the update names
  // no row and its event isn't kept.
  const previous = await replacing(env, subject, declared, reviewed);
  const db = drizzle(env.DB);
  const landed = sql`EXISTS (SELECT 1 FROM binding_approvals WHERE id = ${row.id})`;
  const replaced = replacementStatements(
    db,
    by,
    subject,
    row,
    target,
    previous,
    holds,
    landed,
    consent
  );
  let written;
  try {
    written = await auditedBatch(env, db, [
      ...replaced,
      // An event binding, which only a workflow declares, may let
      // outsiders send its runs events (apps/provenance.ts `outsideIn`):
      // what every App holding the workflow's data may hold widens
      // (permissions/reach-widened.ts). Another kind names a grant, which
      // widened as it landed, or brings in no source.
      ...reachWidened(
        db,
        { kind: subject.type, id: subject.id },
        declared.kind === "event" ? landed : sql`0`
      ),
      // The connections the declaration's approvals, old and new, are on:
      // what the earlier one's personal kept events may lose their use with.
      ...afterRevoking(
        db,
        subject,
        landed,
        sql`approval.subject_type = ${subject.type} AND approval.subject_id = ${subject.id} AND approval.alias = ${alias}`
      ),
    ]);
  } catch (error) {
    // Another approval of the declaration took its place since `previous`
    // was read: the unique active approval refused this one, and the batch
    // changed nothing.
    if (isUniqueViolation(error)) {
      log.warn("binding.approve_conflict", errorFields(error));
      throw bindingErrors.create("binding.conflict");
    }
    throw error;
  }
  // The revocations `reachWidened` kept: its first statement, right after
  // the replacement's.
  await tellKept(env, written[replaced.length]);
  if (subject.type === "workflow") {
    await deletedPayloadsGone(env, written);
  }
  const stored = await drizzle(env.DB)
    .select()
    .from(bindingApprovals)
    .where(eq(bindingApprovals.id, row.id))
    .get();
  if (stored === undefined) {
    // `by` stopped being an admin, the subject moved on, or the approval
    // being replaced was concurrently revoked/replaced before this batch.
    await requireStillAdmin(env, by);
    if (previous !== undefined && (await holdsIn(env, reviewing.holds))) {
      throw bindingErrors.create("binding.conflict");
    }
    throw reviewing.gone();
  }
  if (previous !== undefined) {
    await droppedHeld(env, subject, previous.id);
  }
  return approvalOf(stored);
};

/** Who may act on `subject`'s approvals: an admin, for whom it must exist. */
const requireSubject = async (
  env: Env,
  by: Admin,
  subject: BindingSubject
): Promise<void> => {
  await (subject.type === "app"
    ? findApp(env, subject.id)
    : requireWorkflowRole(env, by, subject.id, "user"));
};

/**
 * Revokes approval `approval` of `subject`, for `by`, one of the
 * organization's own admins. Its next use is refused, even by a running workflow.
 * Revoking one already revoked changes nothing; one of another subject's
 * is no such approval.
 */
export const revokeBinding = async (
  env: Env,
  by: Admin,
  subjectInput: unknown,
  approval: unknown
): Promise<void> => {
  requireAdmin(by);
  const subject = subjectOf(subjectInput);
  await requireSubject(env, by, subject);
  const parsed = identifierSchema.safeParse(approval);
  if (!parsed.success) {
    throw bindingErrors.create("binding.not_found");
  }
  const db = drizzle(env.DB);
  const revokedAt = new Date();
  const revoked = sql`EXISTS (SELECT 1 FROM ${bindingApprovals}
        WHERE ${eq(bindingApprovals.id, parsed.data)}
          AND ${eq(bindingApprovals.status, "revoked")}
          AND ${eq(bindingApprovals.revokedAt, revokedAt)})`;
  const results = await auditedBatch(env, db, [
    db
      .update(bindingApprovals)
      .set({ status: "revoked", revokedBy: by.userId, revokedAt })
      .where(
        and(
          eq(bindingApprovals.id, parsed.data),
          ofSubject(subject),
          eq(bindingApprovals.status, "active"),
          stillAdminSql(env, by)
        )
      )
      .returning({ id: bindingApprovals.id, alias: bindingApprovals.alias }),
    outboxedIfChanged(
      db,
      auditOf(by, subject, "revoked", { approval: parsed.data })
    ),
    ...afterRevoking(
      db,
      subject,
      revoked,
      sql`approval.id = ${parsed.data} AND approval.subject_type = ${subject.type} AND approval.subject_id = ${subject.id}`
    ),
  ]);
  if (subject.type === "workflow") {
    await deletedPayloadsGone(env, results);
  }
  const [[changed]] = results;
  if (changed !== undefined) {
    await droppedHeld(env, subject, changed.id);
    return;
  }
  // Revoked already, or `by` is no longer an admin: only that refuses.
  // An ID of no approval of this subject's is no such approval.
  await requireStillAdmin(env, by);
  const found = await db
    .select({ id: bindingApprovals.id })
    .from(bindingApprovals)
    .where(and(eq(bindingApprovals.id, parsed.data), ofSubject(subject)))
    .get();
  if (found === undefined) {
    throw bindingErrors.create("binding.not_found");
  }
};

/**
 * What `subject`'s own active grants that a target goes through are
 * called, by permission ID: each by its binding name.
 */
const grantNamesOf = async (
  env: Env,
  subject: BindingSubject
): Promise<Map<string, string>> => {
  const rows = await drizzle(env.DB)
    .select({ id: permissions.id, binding: permissions.binding })
    .from(permissions)
    .where(
      and(
        eq(permissions.subjectType, subject.type),
        eq(permissions.subjectId, subject.id),
        eq(permissions.status, "active")
      )
    );
  return new Map(rows.map(({ id, binding }) => [id, binding]));
};

/**
 * What `target` names, as an offer of it and an approval of it are
 * listed: a connector's by `grant`, the name of the subject's own grant it
 * goes through (its binding name), and the contract; the Brain by the
 * binding name of its grant; a model by its ID; empty where it names
 * nothing, or its grant is gone.
 */
export const labelOf = (target: BindingTarget, grant?: string): string => {
  switch (target.kind) {
    case "model": {
      return target.model;
    }
    case "connector": {
      return grant === undefined ? "" : `${grant}: ${target.contract}`;
    }
    case "brain": {
      return grant ?? "";
    }
    case "decision":
    case "event":
    case "files": {
      return "";
    }
    default: {
      return target satisfies never;
    }
  }
};

/**
 * `subject`'s active approvals, by alias, each named as an offer of its
 * target is (`labelOf`): for the organization's admins and whoever may
 * read the subject's settings (an App's builders, a workflow's members).
 */
export const listBindings = async (
  env: Env,
  by: Acting,
  subjectInput: unknown
): Promise<ListedBindingApproval[]> => {
  const subject = subjectOf(subjectInput);
  if (subject.type === "app") {
    await (isAdmin(by.role)
      ? findApp(env, subject.id)
      : appFor(env, by, subject.id, "builder"));
  } else {
    await requireWorkflowRole(env, by, subject.id, "user");
  }
  const [rows, grants] = await Promise.all([
    drizzle(env.DB)
      .select()
      .from(bindingApprovals)
      .where(and(ofSubject(subject), eq(bindingApprovals.status, "active")))
      .orderBy(asc(bindingApprovals.alias), asc(bindingApprovals.approvedAt)),
    grantNamesOf(env, subject),
  ]);
  return rows.map((row) => {
    const approval = approvalOf(row);
    const { target } = approval;
    const grant =
      "permissionId" in target && target.permissionId !== undefined
        ? grants.get(target.permissionId)
        : undefined;
    return { ...approval, label: labelOf(target, grant) };
  });
};
