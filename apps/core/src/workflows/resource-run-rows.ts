import type { AuditEntry } from "@grasp-os/shared/audit";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";

import {
  workflowResourceRunTerminations,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { triggeredAccountOf } from "./quotas.ts";
import { outsideTakenSql } from "./run-evidence.ts";

// A run of an independent workflow as core keeps it: its row, and the
// statement that admits it (threat model in resource-runs.ts).

/**
 * Whose runs a run's isolate is among, for the sandbox's share; and whose
 * App slots of the attempts running at once its attempts take
 * (admission.ts): the workflow's own.
 */
export const workflowOwnerOf = (workflow: string): string =>
  `workflow-resource:${workflow}`;

/** What a start's run is admitted as: its pins, from the authorization. */
export interface RunAdmission {
  receipt: string;
  workflowId: string;
  version: number;
  manifestHash: string;
  buildHash: string;
  principal: string;
  createdAt: number;
  /**
   * For a run an event's trigger started in another run's lineage, where
   * it sits there (quotas.ts, `admitInLineage`). None for the root of its own.
   */
  lineage?: { rootRunId: string; depth: number };
  /**
   * Whether what started it may hold what came from outside the company
   * (an App that may: run-evidence.ts `markOutsideData`): then it is
   * marked so as it is admitted.
   */
  outsideData?: boolean;
  /**
   * The kept state it starts from, with the runs that set it
   * (`runStateWriters`): it is admitted marked when any of them took in
   * what came from outside the company (run-evidence.ts
   * `outsideTakenSql`), read in its own insert.
   */
  state?: { writers: readonly string[] } | null;
}

/**
 * The account a start's run is charged to, as SQL (quotas.ts): for a run
 * a trigger started in another run's lineage, its workflow's account
 * there, which its start claimed just before (`triggeredAccountClaimed`);
 * none for a root.
 */
const accountOfAdmitted = (run: RunAdmission): SQL =>
  run.lineage === undefined
    ? sql`NULL`
    : triggeredAccountOf(run.lineage.rootRunId, run.workflowId);

/**
 * When a start's run took in what came from outside the company, as SQL:
 * as it is admitted, when what started it may hold such or a run whose
 * kept state it starts from took such in (each such run marked so in
 * turn); otherwise not yet.
 */
const outsideDataOfAdmitted = (run: RunAdmission): SQL => {
  if (run.outsideData === true) {
    return sql`${run.createdAt}`;
  }
  const writers = run.state?.writers ?? [];
  return writers.length === 0
    ? sql`NULL`
    : sql`CASE WHEN ${outsideTakenSql(sql`SELECT value FROM json_each(${JSON.stringify(writers)})`)} THEN ${run.createdAt} END`;
};

/**
 * The statement that admits a start's run, for the receipt's own batch:
 * the run's row, only once the receipt was written.
 */
export const runAdmitted = (db: DrizzleD1Database, run: RunAdmission) =>
  // Every column by its name: drizzle refuses a selection whose names or
  // order aren't the table's, so a column another change adds can't take
  // a value meant for another.
  db.insert(workflowResourceRuns).select((query) =>
    query
      .select({
        id: sql<string>`${run.receipt}`.as("id"),
        workflowResourceId: sql<string>`${run.workflowId}`.as("wf"),
        version: sql<number>`${run.version}`.as("version"),
        manifestHash: sql<string>`${run.manifestHash}`.as("manifest"),
        buildHash: sql<string>`${run.buildHash}`.as("build"),
        principalId: sql<string>`${run.principal}`.as("principal"),
        status: sql<string>`'starting'`.as("status"),
        engineSequence: sql<number>`0`.as("sequence"),
        createdAt: sql<number>`${run.createdAt}`.as("created"),
        endedAt: sql<null>`NULL`.as("ended"),
        startAttempts: sql<number>`0`.as("attempts"),
        nextStartAt: sql<null>`NULL`.as("next_start"),
        failureCode: sql<null>`NULL`.as("failure"),
        sharesFencedThrough: sql<number>`0`.as("fenced"),
        rootRunId: sql<string | null>`${run.lineage?.rootRunId ?? null}`.as(
          "root"
        ),
        depth: sql<number>`${run.lineage?.depth ?? 0}`.as("depth"),
        stopRequestedAt: sql<null>`NULL`.as("stop_requested"),
        stopTakenAt: sql<null>`NULL`.as("stop_taken"),
        controlGeneration: sql<number>`0`.as("control_generation"),
        summaryRevision: sql<number>`0`.as("summary_revision"),
        accountRunId: sql<string | null>`${accountOfAdmitted(run)}`.as(
          "account"
        ),
        capturedAt: sql<null>`NULL`.as("captured"),
        outsideDataAt: sql<number | null>`${outsideDataOfAdmitted(run)}`.as(
          "outside_data"
        ),
      })
      .from(sql`(SELECT 1)`)
      .where(
        sql`EXISTS (SELECT 1 FROM ${workflowStartReceipts} WHERE ${workflowStartReceipts.id} = ${run.receipt})`
      )
  );

/** A run's row, as core keeps it. */
export type RunRow = typeof workflowResourceRuns.$inferSelect;

/** Run `id`'s row, if there is one. */
export const runOf = async (
  env: Env,
  id: string
): Promise<RunRow | undefined> =>
  await drizzle(env.DB)
    .select()
    .from(workflowResourceRuns)
    .where(eq(workflowResourceRuns.id, id))
    .get();

/** The input, frozen parameters and state a run reads from its receipt. */
export const receiptOf = async (env: Env, id: string) =>
  await drizzle(env.DB)
    .select({
      manifestHash: workflowStartReceipts.manifestHash,
      input: workflowStartReceipts.input,
      params: workflowStartReceipts.params,
      stateHash: workflowStartReceipts.stateHash,
      invokerType: workflowStartReceipts.invokerType,
      invokerId: workflowStartReceipts.invokerId,
    })
    .from(workflowStartReceipts)
    .where(eq(workflowStartReceipts.id, id))
    .get();

/** A run's audit entry of `action`, its pins named. */
export const runEntry = (row: RunRow, action: string): AuditEntry => ({
  actor: { type: "system" },
  action,
  target: { type: "workflow_run", id: row.id },
  detail: {
    workflow: row.workflowResourceId,
    version: row.version,
    manifestHash: row.manifestHash,
    buildHash: row.buildHash,
  },
});

/** How long a run may say `starting` before the repair sends it again. */
export const repairAfterMs = 60_000;
/** The longest wait before the repair sends a run's start again. */
export const maxStartBackoffMs = 30 * 60_000;
/**
 * The termination core owes the engine for run `id`, which core ended
 * while it was starting (as `ended`), as a statement for the batch that
 * ends it: written only if the row did end so, and kept until the engine
 * confirms (`repairResourceTerminations`). The row, ended, never changes
 * again, so it can't hold it; and the engine may have made an instance
 * the row never heard of (a start sent again as core ended it), which
 * would otherwise run on behind it.
 */
export const owedTermination = (
  db: DrizzleD1Database,
  id: string,
  ended: "cancelled" | "failed",
  now: Date
) =>
  db
    .insert(workflowResourceRunTerminations)
    .select(
      db
        .select({
          runId: workflowResourceRuns.id,
          attempts: sql<number>`0`.as("attempts"),
          nextAt: sql<Date>`${now.getTime()}`.as("next_at"),
        })
        .from(workflowResourceRuns)
        .where(
          and(
            eq(workflowResourceRuns.id, id),
            eq(workflowResourceRuns.status, ended)
          )
        )
    )
    .onConflictDoNothing();
