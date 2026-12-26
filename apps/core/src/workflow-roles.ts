import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { activeMember, organizationId } from "./auth/auth.ts";
import { buildsNow, rowsOfNow } from "./auth/membership-sql.ts";
import {
  workflowResourceMembers,
  workflowResources,
} from "./db/core/schema.ts";

// Who has a role in an independent workflow, as SQL read in the statement
// that decides: what a start requires of the person it acts for
// (workflow-starts.ts), and what every call of a run requires of its
// principal again (workflows/resource-authority.ts), and whether a
// person's run results stay in use in the Brain (brain/run-sources.ts).

/**
 * That `person` has a role in workflow `id` now, as SQL: an admin of the
 * organization, its owner, or someone it is shared with, as a person or
 * through a team they are in now (Better Auth's `team_members`, read in
 * this statement, never the session's list of teams). Only while they
 * are an active member. Each of `person` and `id` an ID, or a column
 * holding one.
 */
export const workflowRoleSql = (
  env: Pick<Env, "SIGN_IN">,
  person: string | SQLiteColumn,
  id: string | SQLiteColumn
): SQL => sql`(${activeMember(env, person)}
  AND (${activeMember(env, person, ["admin"])}
    OR EXISTS (SELECT 1 FROM workflow_resources AS owned
      WHERE owned.id = ${id} AND owned.owner_id = ${person})
    OR EXISTS (SELECT 1 FROM workflow_resource_members AS shared
      WHERE shared.workflow_resource_id = ${id}
        AND shared.member_type = 'person' AND shared.member_id = ${person})
    OR EXISTS (SELECT 1 FROM workflow_resource_members AS shared
      JOIN teams ON teams.id = shared.member_id
        AND teams.organization_id = ${organizationId}
      JOIN team_members ON team_members.team_id = shared.member_id
        AND team_members.user_id = ${person}
      WHERE shared.workflow_resource_id = ${id}
        AND shared.member_type = 'team')))`;

/**
 * That `userId` still builds workflow `id` when the statement runs, as
 * SQL, by their role, teams and shares then (`buildsNow`), and that it is
 * still live: a deleted one has no builders. For guarding a builder's write
 * `requireWorkflowRole` allowed, so a role lost or a deletion since stops
 * it.
 */
export const stillBuildsWorkflow = (
  env: Pick<Env, "SIGN_IN">,
  userId: string,
  id: string
): SQL => sql`(EXISTS (SELECT 1 FROM ${workflowResources} WHERE ${workflowResources.id} = ${id} AND ${workflowResources.deletedAt} IS NULL)
  AND ${buildsNow(env, userId, {
    owns: sql`EXISTS (SELECT 1 FROM ${workflowResources} WHERE ${workflowResources.id} = ${id} AND ${workflowResources.ownerId} = ${userId})`,
    shared: sql`EXISTS (SELECT 1 FROM ${workflowResourceMembers} WHERE ${workflowResourceMembers.workflowResourceId} = ${id} AND ${workflowResourceMembers.role} = 'builder' AND ${rowsOfNow(workflowResourceMembers, userId)})`,
  })})`;
