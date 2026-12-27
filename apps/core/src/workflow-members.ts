import {
  auditProvenanceMaxItems,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import {
  newSubjectMemberSchema,
  subjectMemberRefSchema,
} from "@grasp-os/shared/subject-members";
import type {
  ShareCandidates,
  SubjectMember,
  SubjectMemberRef,
  SubjectMembersApi,
} from "@grasp-os/shared/subject-members";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { SQL } from "drizzle-orm";
import { and, asc, eq, exists, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  workflowSourcesOf,
  hasSources,
  unreadableBy,
} from "./app-provenance.ts";
import {
  auditedBatch,
  outboxed,
  outboxedEventWithDetailWhere,
  outboxedIfChanged,
} from "./audit/outbox.ts";
import { actingNow } from "./auth/identity.ts";
import type { Acting } from "./auth/identity.ts";
import { activeMember } from "./auth/membership-sql.ts";
import { teams, users, workflowResourceMembers } from "./db/core/schema.ts";
import { notNullFailed } from "./db/d1.ts";
import {
  shareReaders,
  memberEntry,
  organizationPeopleAndTeams,
  requireSharable,
  stillMembers,
} from "./organization/sharing.ts";
import { withPerson } from "./rpc/session-check.ts";
import type { SessionCheck } from "./rpc/session-check.ts";
import { CoreRpcTarget } from "./rpc/target.ts";
import {
  nextGeneration,
  previousChanged,
  requireStillBuilds,
  requireWorkflowRole,
  workflowEntry,
} from "./workflow-resources.ts";
import { stillBuildsWorkflow } from "./workflow-roles.ts";
import { sourceAudienceHolds } from "./workflow-source-access.ts";

// Sharing a workflow, as an App is shared (app-members.ts): whom it is
// open to besides its owner and the admins, and in which role. Its
// builders share it with people and teams of the organization, change
// their role and unshare it; everyone with a role in it sees whom
// it is shared with. Every change is audited, in the same batch as the
// change, with who made it, and moves the workflow's generation on, so a
// start decided before it is decided again.

/**
 * Whom workflow `id` is shared with, for anyone with a role in it, each
 * by name, as an App's members are (app-members.ts): the people still in
 * the organization and the teams that still exist, in the order they
 * were shared.
 */
export const workflowMembers = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<SubjectMember[]> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const rows = await drizzle(env.DB)
    .select({
      row: workflowResourceMembers,
      person: users.name,
      team: teams.name,
    })
    .from(workflowResourceMembers)
    .leftJoin(
      users,
      and(
        eq(workflowResourceMembers.memberType, "person"),
        eq(users.id, workflowResourceMembers.memberId)
      )
    )
    .leftJoin(
      teams,
      and(
        eq(workflowResourceMembers.memberType, "team"),
        eq(teams.id, workflowResourceMembers.memberId)
      )
    )
    .where(
      and(
        eq(workflowResourceMembers.workflowResourceId, workflow.id),
        stillMembers(env, workflowResourceMembers)
      )
    )
    .orderBy(
      asc(workflowResourceMembers.addedAt),
      asc(workflowResourceMembers.memberType),
      asc(workflowResourceMembers.memberId)
    );
  return rows.map(({ row, person, team }) => ({
    type: row.memberType,
    id: row.memberId,
    name: person ?? team,
    role: row.role,
    addedBy: row.addedBy,
    addedAt: row.addedAt.toISOString(),
  }));
};

/**
 * Shares workflow `id` with a person or team in a role, for `by`, who must
 * build it: never with its owner; as a builder, only with someone whose
 * organization role builds. Sharing again changes the
 * role, and records only a change.
 */
export const shareWorkflowResource = async (
  env: Env,
  by: Acting,
  id: unknown,
  input: unknown,
  reconsider = true
): Promise<SubjectMember> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const { role, ...member } = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    newSubjectMemberSchema,
    input
  );
  await requireSharable(env, member, {
    owner: workflow.owner,
    builds: role === "builder",
    invalid: (issue) =>
      workflowResourceErrors.create("workflow.resource_invalid", {
        issues: [issue],
      }),
    ownerIssue: "id: The workflow's owner always has it.",
    buildsIssue:
      "role: Only the organization's admins and builders build workflows.",
  });
  const db = drizzle(env.DB);
  const target = { type: "workflow_resource", id: workflow.id };
  const sources = await workflowSourcesOf(env, workflow.id);
  let stillReadable: SQL = sql`1`;
  if (hasSources(sources)) {
    const readers = await shareReaders(env, member);
    const refused = new Set(
      readers.flatMap((reader) => unreadableBy(sources, reader))
    );
    if (
      refused.size > 0 ||
      (member.type === "person" && readers.length === 0)
    ) {
      const entry = memberEntry(by, "workflow.member.refused", target, {
        ...member,
        role,
      });
      await auditedBatch(env, db, [
        outboxed(db, {
          ...entry,
          provenance: [...refused].slice(0, auditProvenanceMaxItems),
          detail: { ...entry.detail, reason: "workflow.share_unreadable" },
        }),
      ]);
      throw workflowResourceErrors.create("workflow.share_unreadable");
    }
    // A team may gain someone between the check and the write. Only
    // previously checked people, still in each audience, may be added.
    const checked = readers.map(({ userId }) => userId);
    const recipient = sql`recipient.user_id`;
    stillReadable =
      member.type === "person"
        ? sql`(${activeMember(env, member.id)} AND ${sourceAudienceHolds(sources, member.id)})`
        : sql`NOT EXISTS (SELECT 1 FROM team_members AS recipient
          WHERE recipient.team_id = ${member.id}
            AND ${activeMember(env, recipient)}
            AND (${recipient} NOT IN (SELECT value FROM json_each(${JSON.stringify(checked)}))
              OR NOT ${sourceAudienceHolds(sources, recipient)}))`;
  }
  const addedAt = new Date();
  const batch = auditedBatch(env, db, [
    db
      .insert(workflowResourceMembers)
      .values({
        // A deletion or changed access makes this NULL, failing the
        // batch so neither the share nor its audit event lands.
        workflowResourceId: sql`(SELECT id FROM workflow_resources
          WHERE id = ${workflow.id} AND deleted_at IS NULL
            AND policy_generation = ${workflow.policyGeneration}
            AND ${stillBuildsWorkflow(env, by.userId, workflow.id)}
            AND ${stillReadable})`,
        memberType: member.type,
        memberId: member.id,
        role,
        addedBy: by.userId,
        addedAt,
      })
      .onConflictDoUpdate({
        target: [
          workflowResourceMembers.workflowResourceId,
          workflowResourceMembers.memberType,
          workflowResourceMembers.memberId,
        ],
        set: { role, addedBy: by.userId, addedAt },
        // Live already: a deleted workflow's ID is NULL above, which
        // fails the insert before any conflict is looked for.
        setWhere: sql`${workflowResourceMembers.role} <> ${role}`,
      }),
    // Only when the share changed something (a role the member already
    // has changes nothing): a start decided meanwhile is still good.
    nextGeneration(db, workflow.id, previousChanged),
    outboxedIfChanged(
      db,
      memberEntry(by, "workflow.member.added", target, { ...member, role })
    ),
  ]);
  try {
    await batch;
  } catch (error) {
    if (
      notNullFailed(error, "workflow_resource_members.workflow_resource_id")
    ) {
      // Even an unrelated share changes the generation. Recheck the
      // builder, recipients and sources once against the new policy.
      if (reconsider) {
        const now = await actingNow(env, by);
        return await shareWorkflowResource(env, now, id, input, false);
      }
      await requireStillBuilds(env, by, workflow.id);
      throw workflowResourceErrors.create("workflow.params_conflict");
    }
    throw error;
  }
  const shared = await workflowMembers(env, by, workflow.id);
  const added = shared.find(
    (each) => each.type === member.type && each.id === member.id
  );
  if (added === undefined) {
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  return added;
};

/**
 * Stops sharing workflow `id` with a person or team, for `by`, who must
 * build it. Unsharing someone it isn't shared with
 * changes and records nothing.
 */
export const unshareWorkflowResource = async (
  env: Env,
  by: Acting,
  id: unknown,
  input: unknown
): Promise<void> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const member: SubjectMemberRef = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    subjectMemberRefSchema,
    input
  );
  const db = drizzle(env.DB);
  const ofMember = and(
    eq(workflowResourceMembers.workflowResourceId, workflow.id),
    eq(workflowResourceMembers.memberType, member.type),
    eq(workflowResourceMembers.memberId, member.id)
  );
  const leaving = and(
    ofMember,
    stillBuildsWorkflow(env, by.userId, workflow.id)
  );
  const [, removed] = await auditedBatch(env, db, [
    // First, while the role they had is there to read, and only for a
    // share the next statement ends.
    outboxedEventWithDetailWhere(
      db,
      createAuditEvent(
        workflowEntry(by, "workflow.member.removed", workflow.id, {
          memberType: member.type,
          member: member.id,
        }),
        "core"
      ),
      {
        role: sql`(SELECT ${workflowResourceMembers.role}
          FROM ${workflowResourceMembers} WHERE ${ofMember})`,
      },
      exists(
        db
          .select({ id: workflowResourceMembers.memberId })
          .from(workflowResourceMembers)
          .where(leaving)
      )
    ),
    db.delete(workflowResourceMembers).where(leaving),
    nextGeneration(db, workflow.id, previousChanged),
  ]);
  if (removed.meta.changes === 0) {
    await requireStillBuilds(env, by, workflow.id);
  }
};

/** A signed-in person's `workflowResources.members`. */
export class WorkflowMembersRpc
  extends CoreRpcTarget
  implements SubjectMembersApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(id: string): Promise<SubjectMember[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowMembers(this.#env, person, id)
    );
  }

  async add(id: string, member: unknown): Promise<SubjectMember> {
    return await withPerson(
      this.#check,
      async (person) =>
        await shareWorkflowResource(this.#env, person, id, member)
    );
  }

  async remove(id: string, member: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await unshareWorkflowResource(this.#env, person, id, member);
    });
  }

  /** For whoever may share it: a builder. */
  async candidates(id: string): Promise<ShareCandidates> {
    return await withPerson(this.#check, async (person) => {
      await requireWorkflowRole(this.#env, person, id, "builder");
      return await organizationPeopleAndTeams(this.#env);
    });
  }
}
