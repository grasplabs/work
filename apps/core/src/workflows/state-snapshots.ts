import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { Swept } from "../clock/cleanup.ts";
import {
  workflowCandidateRuns,
  workflowStartReceipts,
  workflowStateSnapshots,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

// The snapshot of what a workflow kept between its runs, frozen as a run
// starts (workflow-state.ts, `readableStateOf`), which every activation of
// the run reads (sealed-run.ts). Each is stored once, by the SHA-256 of
// its canonical JSON (`workflow_state_snapshots`), and a start's receipt or
// a test run's row names it by that hash: runs of a workflow whose state
// didn't change between them share one row, so a frequent workflow's
// starts don't copy its whole state each. A snapshot is written in the
// same batch as the row that names it, so one named is always there, and
// retention removes those nothing names any more (`orphanedSnapshotsRemoved`)
// in a statement of its own, which a batch naming one again either runs
// before (it stays) or after (it is written again). A state that changes
// every run is stored once per start, at most `workflowStateMaxBytes`
// each, until retention reaches the start (`runRetentionDays` after its
// run ended): a workflow started every 5 minutes with its state at the cap
// holds about 540 MB at worst.

/** A snapshot, as its run freezes it: its hash, and its canonical JSON. */
export interface StateSnapshot {
  readonly hash: string;
  readonly body: string;
}

/** The most snapshots one sweep removes. */
const snapshotsPerSweep = 500;

/**
 * `state`, what a workflow keeps now (workflow-state.ts,
 * `readableStateOf`), as a snapshot to freeze.
 */
export const snapshotFrom = async (
  state: Readonly<Record<string, Json>>
): Promise<StateSnapshot> => {
  const body = canonicalJson(state);
  return { hash: await sha256Hex(body), body };
};

/**
 * The statement that stores `snapshot`, for the batch that writes the row
 * naming it: once, whoever stored the same before.
 */
export const snapshotStored = (
  db: DrizzleD1Database,
  snapshot: StateSnapshot,
  at: Date
) =>
  db
    .insert(workflowStateSnapshots)
    .values({ hash: snapshot.hash, body: snapshot.body, createdAt: at })
    .onConflictDoNothing();

const snapshotSchema = z.record(z.string(), z.json());

/** A stored snapshot's body as read: it, or why it isn't one. */
const parsedSnapshot = (
  body: string
): PromiseSettledResult<Record<string, Json>> => {
  try {
    return {
      status: "fulfilled",
      value: snapshotSchema.parse(JSON.parse(body)),
    };
  } catch (error) {
    return { status: "rejected", reason: error };
  }
};

/**
 * The snapshots `hashes` name that are stored, by hash: one statement
 * however many, the list bound as one value. Each read on its own: one
 * whose body isn't a snapshot is that hash's failure alone.
 */
export const snapshotsOf = async (
  env: Env,
  hashes: readonly string[]
): Promise<Map<string, PromiseSettledResult<Record<string, Json>>>> => {
  const rows = await drizzle(env.DB)
    .select({
      hash: workflowStateSnapshots.hash,
      body: workflowStateSnapshots.body,
    })
    .from(workflowStateSnapshots)
    .where(inList(workflowStateSnapshots.hash, hashes));
  return new Map(rows.map(({ hash, body }) => [hash, parsedSnapshot(body)]));
};

/** The snapshot `hash` names, if it is stored. */
export const snapshotOf = async (
  env: Env,
  hash: string
): Promise<Record<string, Json> | undefined> => {
  const snapshots = await snapshotsOf(env, [hash]);
  const snapshot = snapshots.get(hash);
  if (snapshot?.status === "rejected") {
    throw snapshot.reason;
  }
  return snapshot?.value;
};

/**
 * Removes up to `snapshotsPerSweep` snapshots that no start's receipt and
 * no test run names any more (their details removed, or their rows
 * swept), checked as the statement runs.
 */
export const orphanedSnapshotsRemoved = async (
  db: DrizzleD1Database
): Promise<Swept> => {
  const snapshots = workflowStateSnapshots;
  const unnamed = sql`NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts}
      WHERE ${workflowStartReceipts.stateHash} = ${snapshots.hash})
    AND NOT EXISTS (SELECT 1 FROM ${workflowCandidateRuns}
      WHERE ${workflowCandidateRuns.stateHash} = ${snapshots.hash})`;
  const removed = await db.delete(snapshots).where(
    sql`${snapshots.hash} IN (SELECT ${snapshots.hash} FROM ${snapshots}
        WHERE ${unnamed} LIMIT ${snapshotsPerSweep})
      AND ${unnamed}`
  );
  return {
    done: removed.meta.changes,
    full: removed.meta.changes === snapshotsPerSweep,
  };
};
