import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { AppSources } from "../apps/provenance.ts";
import { sharedAudienceSql } from "../connections/audiences.ts";
import { inEveryTeamSql } from "../permissions/permissions.ts";

// After checking the connection owners and status with Connect, recheck
// what D1 owns in the write itself. A new source invalidates the workflow's
// policy generation (permissions/reach-widened.ts), including one gained
// through an App.
export const sourceAudienceHolds = (
  sources: AppSources,
  person: string | SQL
): SQL => {
  const shared = sources.connections.flatMap(({ id, ownerUserId }) =>
    ownerUserId === null ? [id] : []
  );
  const teams = sources.brainTeams;
  if (shared.length === 0 && teams.length === 0) {
    return sql`1`;
  }
  return sql`(NOT EXISTS (
    SELECT 1 FROM json_each(${JSON.stringify(shared)}) AS source
    WHERE NOT ${sharedAudienceSql(sql`source.value`, person)})
    ${teams.length === 0 ? sql`` : sql`AND ${inEveryTeamSql(person, teams)}`})`;
};

/** A new source changes the generation even if the workflow had none. */
export const workflowPolicyHolds = (
  workflowId: string,
  generation: number | null
): SQL =>
  sql`EXISTS (SELECT 1 FROM workflow_resources
    WHERE id = ${workflowId} AND deleted_at IS NULL AND policy_generation = ${generation})`;

export const workflowSourcesHold = (
  workflowId: string,
  policyGeneration: number | null,
  sources: AppSources | undefined,
  reader: string
): SQL =>
  sources === undefined
    ? sql`0`
    : sql`(${workflowPolicyHolds(workflowId, policyGeneration)} AND ${sourceAudienceHolds(sources, reader)})`;
