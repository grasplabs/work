import type { AuditActor, AuditDetailValue } from "@grasp-os/shared/audit";
import type { DataPolicy, OutputClass } from "@grasp-os/shared/data-policy";
import type { AppId } from "@grasp-os/shared/ids";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { revocationsOf } from "./access-revocations.ts";
import { holdersSql } from "./app-provenance.ts";
import {
  apps as appsTable,
  auditOutbox,
  pagePolicies,
  workflowResources,
} from "./db/core/schema.ts";
import { uuidSql } from "./db/d1.ts";
import { value } from "./db/insert-where.ts";

// What an App's data is to code Grasp didn't serve (@grasp-os/shared/
// data-policy): calls that carry no mark of a build core made, which the gate
// (page-delivery.ts) hands the App's data only
// once an admin classified it `ordinary` (data-policy-rpc.ts). An App's
// own pages, which core serves into a sandboxed frame, get it whatever
// this says.
//
// An admin classifies the App as it is: anything that widens what it may
// hold since (`reachWidened`), itself or through a workflow, App or
// trigger whose data it may hold, makes its data `sensitive` again in the
// batch that widened it, and every classification and widening moves the
// App's policy generation on, so a classification read before either
// lands after neither.

/** The App's policy generation now, as SQL: 0 until anything changed it. */
export const generationSql = (app: AppId): SQL =>
  sql`coalesce((SELECT ${pagePolicies.generation} FROM ${pagePolicies} WHERE ${pagePolicies.appId} = ${app}), 0)`;

/**
 * What gained reach: a permission's subject, which is a node of the
 * provenance graph (app-provenance.ts) unless it is an agent's, which no
 * App holds the data of.
 */
interface Widened {
  kind: "app" | "workflow" | "trigger" | "agent";
  id: string;
}

/**
 * The one way what an App may hold grows: `widened` gained a source,
 * once `condition` (that the change landed) holds as the statements run,
 * written in the change's batch after the change itself. It reaches every
 * App that may hold what `widened` holds (`holdersSql` in
 * app-provenance.ts, the graph as the change lands), and for each:
 *
 * - A revocation for everyone (access-revocations.ts), returned first for
 *   `tellKept`: its open pages look again, so whoever it is shared with
 *   who can't read the new source, and its guests once it takes none
 *   (`guestRefusalOf`), see nothing more of it, idle or not.
 * - Data an admin had classified `ordinary` is `sensitive` again: they
 *   judged the data of an App with the reach it had then. Recorded per
 *   App as a classification by `actor`, with what widened it (`because`).
 * - The policy generation moves on, `sensitive` or not, so no
 *   classification an admin read before the change lands after it.
 *
 * What widens, each calling this: an admin's grant to an App, a workflow
 * or a trigger (permissions.ts), which adds the graph's edges and its
 * connections and Brain teams; an App's or a workflow's first read of the
 * Brain by default (resource-brain.ts); and an admin's approval of a
 * workflow's event binding, which may let outsiders send its runs events
 * (binding-approvals.ts). Each grows an App's reach without an admin
 * judging that App. Not counted: what the Brain kept of a connection,
 * read through a Brain read already counted (`markBrainOutsideRead`);
 * and a share with a guest (`guestsIn`), a builder's own visible act on
 * that one App, which brings in only what the guest writes.
 */
export const reachWidened = (
  db: DrizzleD1Database,
  actor: AuditActor,
  widened: Widened,
  condition: SQL,
  because: Record<string, AuditDetailValue>
) => {
  const now = new Date();
  const holding = sql`WITH RECURSIVE ${holdersSql(widened)}`;
  // Those not removed: a removed App still carries reach through its
  // links, but takes nothing new (migration 0170's triggers) and has no
  // data to classify.
  const live = sql`SELECT ${appsTable.id} FROM holding
    JOIN ${appsTable} ON ${appsTable.id} = holding.id
    WHERE holding.kind = 'app' AND ${appsTable.removedAt} IS NULL`;
  const ordinary = sql`${pagePolicies.output} = 'ordinary'
    AND ${pagePolicies.appId} IN (${holding} ${live})
    AND ${condition}`;
  const detail = JSON.stringify({
    output: "sensitive",
    previous: "ordinary",
    ...because,
  });
  return [
    revocationsOf(
      db,
      sql`${appsTable.id} IN (${holding} ${live})`,
      null,
      condition
    ),
    // Each event's ID is made once, then read twice.
    db.insert(auditOutbox).select(
      db
        .select({
          id: sql<string>`id`.as("id"),
          event: sql<string>`json_object(
        'id', id,
        'at', ${now.toISOString()},
        'source', 'core',
        'actor', json(${JSON.stringify(actor)}),
        'action', 'app.output.classified',
        'target', json_object('type', 'app', 'id', app_id),
        'provenance', json('[]'),
        'detail', json(${detail})
      )`.as("event"),
          createdAt: value(now.getTime(), "created_at"),
        })
        .from(
          sql`(WITH
      flipped AS MATERIALIZED (
        SELECT ${uuidSql} AS id, ${pagePolicies.appId} AS app_id
        FROM ${pagePolicies} WHERE ${ordinary}
      )
      SELECT id, app_id FROM flipped)`
        )
    ),
    db.update(pagePolicies).set({ output: "sensitive" }).where(ordinary),
    db
      .insert(pagePolicies)
      .select(
        db
          .select({
            appId: sql<string>`id`.as("app_id"),
            output: sql<"sensitive">`'sensitive'`.as("output"),
            generation: sql<number>`1`.as("generation"),
          })
          .from(sql`(${holding} ${live})`)
          .where(condition)
      )
      .onConflictDoUpdate({
        target: pagePolicies.appId,
        set: { generation: sql`${pagePolicies.generation} + 1` },
      }),
    // A start may have checked this workflow's sources just before a
    // grant widened them, including through a downstream App.
    db
      .update(workflowResources)
      .set({ policyGeneration: sql`${workflowResources.policyGeneration} + 1` })
      .where(sql`${workflowResources.deletedAt} IS NULL
        AND ${workflowResources.id} IN (${holding} SELECT id FROM holding WHERE kind = 'workflow')
        AND ${condition}`),
  ] as const;
};

/** What the App's data is now, and the policy generation it was read under. */
export const policyOf = async (
  env: Env,
  app: AppId
): Promise<Omit<DataPolicy, "app">> => {
  const row = await drizzle(env.DB).get<{
    output: OutputClass | null;
    generation: number;
  }>(
    sql`SELECT
      (SELECT ${pagePolicies.output} FROM ${pagePolicies} WHERE ${pagePolicies.appId} = ${app}) AS output,
      ${generationSql(app)} AS generation`
  );
  return { output: row.output ?? "sensitive", generation: row.generation };
};
