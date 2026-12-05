import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import type { DataPolicy, OutputClass } from "@grasp-os/shared/data-policy";
import type { AppId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { holdersSql } from "./app-provenance.ts";
import {
  apps as appsTable,
  auditOutbox,
  pagePolicies,
} from "./db/core/schema.ts";
import { uuidSql } from "./db/d1.ts";

// What an App's data is to code Grasp didn't serve (@grasp-os/shared/
// data-policy): calls that carry no lease core signed, which the gate
// (page-delivery.ts) hands the App's data only
// once an admin classified it `ordinary` (data-policy-rpc.ts). An App's
// own pages, which core serves into a sandboxed frame, get it whatever
// this says.
//
// An admin classifies the App as it is: a permission granted to it later,
// or to a workflow, App or trigger whose data it may hold, makes its data
// `sensitive` again in the grant's batch (`widenedByGrant`), and every
// classification and grant moves the App's policy generation on, so a
// classification read before either lands after neither.

/** The App's policy generation now, as SQL: 0 until anything changed it. */
export const generationSql = (app: AppId): SQL =>
  sql`coalesce((SELECT ${pagePolicies.generation} FROM ${pagePolicies} WHERE ${pagePolicies.appId} = ${app}), 0)`;

/** Whom a grant widening Apps' reach was given to: an App, a workflow or a trigger. */
interface Grantee {
  kind: "app" | "workflow" | "trigger";
  id: string;
}

/**
 * What a grant to `grantee` changes for the data policy of every App that
 * may hold what it holds (`holdersSql` in app-provenance.ts), when
 * `condition` (that the grant landed) holds as the statements run, for
 * the grant's batch, after the grant itself:
 *
 * - Data an admin had classified `ordinary` is `sensitive` again: they
 *   judged the data of an App with the access it had then. Recorded per
 *   App as a classification by whoever granted, with why (`because`).
 * - The policy generation of each of those Apps moves on, `sensitive` or
 *   not, so no classification an admin read before the grant lands after
 *   it.
 *
 * Read in the batch, the reach is the graph as the grant lands: no grant
 * landing beside it is missed.
 */
export const widenedByGrant = (
  db: DrizzleD1Database,
  by: Pick<Identity, "userId" | "staff">,
  grantee: Grantee,
  condition: SQL,
  because: Record<string, AuditDetailValue>
): BatchItem<"sqlite">[] => {
  const now = new Date();
  const holding = sql`WITH RECURSIVE ${holdersSql(grantee)}`;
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
    grantedTo: grantee.id,
    ...because,
  });
  return [
    // Each event's ID is made once, then read twice.
    db.insert(auditOutbox).select(sql`WITH
      flipped AS MATERIALIZED (
        SELECT ${uuidSql} AS id, ${pagePolicies.appId} AS app_id
        FROM ${pagePolicies} WHERE ${ordinary}
      )
      SELECT id, json_object(
        'id', id,
        'at', ${now.toISOString()},
        'source', 'core',
        'actor', json(${JSON.stringify(actorOf(by))}),
        'action', 'app.output.classified',
        'target', json_object('type', 'app', 'id', app_id),
        'provenance', json('[]'),
        'detail', json(${detail})
      ), ${now.getTime()}
      FROM flipped`),
    db.update(pagePolicies).set({ output: "sensitive" }).where(ordinary),
    db
      .insert(pagePolicies)
      // The table's columns, in its order.
      .select(
        sql`${holding} SELECT id, 'sensitive', 1 FROM (${live}) WHERE ${condition}`
      )
      .onConflictDoUpdate({
        target: pagePolicies.appId,
        set: { generation: sql`${pagePolicies.generation} + 1` },
      }),
  ];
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
