import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { holdersSql } from "../apps/provenance.ts";
import { apps, workflowResources } from "../db/core/schema.ts";
import { revocationsOf } from "./access-revocations.ts";

// What an App may hold grows when it, or a workflow, App or trigger whose
// data it may hold, gains a source: the Apps' open pages look again, and a
// workflow's start decided before the change is refused after it.

/**
 * What gained reach: a permission's subject, which is a node of the
 * provenance graph (apps/provenance.ts) unless it is an agent's, which no
 * App holds the data of.
 */
interface Widened {
  kind: "app" | "workflow" | "trigger" | "agent";
  id: string;
}

/**
 * The one way what an App may hold grows: `widened` gained a source,
 * once `condition` (that the change landed) holds as the statements run,
 * written in the change's batch after the change itself. It reaches
 * everything that may hold what `widened` holds (`holdersSql` in
 * apps/provenance.ts, the graph as the change lands):
 *
 * - For each App a revocation for everyone (access-revocations.ts),
 *   returned first for `tellKept`: its open pages look again, so whoever
 *   it is shared with who can't read the new source, and its guests once
 *   it takes none (`guestRefusalOf`), see nothing more of it, idle or not.
 * - Each workflow's policy generation moves on, so a start that checked
 *   its sources before the change lands nothing after it.
 *
 * What widens, each calling this: an admin's grant to an App, a workflow
 * or a trigger (permissions.ts), which adds the graph's edges and its
 * connections and Brain teams; an App's or a workflow's first read of the
 * Brain by default (bindings/resource-brain.ts); and an admin's approval of a
 * workflow's event binding, which may let outsiders send its runs events
 * (bindings/approvals.ts). Not counted: what the Brain kept of a
 * connection, read through a Brain read already counted
 * (`markBrainOutsideRead`); and a share with a guest (`guestsIn`), a
 * builder's own visible act on that one App, which brings in only what
 * the guest writes.
 */
export const reachWidened = (
  db: DrizzleD1Database,
  widened: Widened,
  condition: SQL
) => {
  const holding = sql`WITH RECURSIVE ${holdersSql(widened)}`;
  return [
    // Not a removed App: it still carries reach through its links, but has
    // no pages to tell.
    revocationsOf(
      db,
      sql`${apps.removedAt} IS NULL
        AND ${apps.id} IN (${holding} SELECT id FROM holding WHERE kind = 'app')`,
      null,
      condition
    ),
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
