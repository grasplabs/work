import { actorOf } from "@grasp-os/shared/audit";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  workflowResourceErrors,
  workflowStateKeySchema,
  workflowStateMaxBytes,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowState,
  WorkflowStateEntry,
} from "@grasp-os/shared/workflow-resources";
import { runOfStepKey } from "@grasp-os/shared/workflows";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { mayReadWorkflowData, readableWorkflows } from "./app-provenance.ts";
import { auditedBatch, outboxed, outboxedWhere } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  runChatSources,
  runStateWriters,
  workflowResourceRuns,
  workflowResources,
  workflowState,
  workflowStateWrites,
} from "./db/core/schema.ts";
import { notNullFailed } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { workflowSourcesHold } from "./workflow-source-access.ts";
import { copiesEvidence } from "./workflows/resource-reads.ts";
import type { EvidenceState } from "./workflows/resource-reads.ts";
import {
  memoryEvidenceQuery,
  versionEvidenceQuery,
} from "./workflows/run-evidence.ts";

// What an independent workflow keeps between its runs (GRA-1552): a few
// JSON values by key, which a run reads once as it starts (its `state`)
// and a step sets once it succeeded. Workflows keep no data of their own
// beyond this: records belong in an App, which a workflow reaches through
// the App's functions. Threat model, and how each is closed:
//
// - One workflow reading or writing another's state: a write names only
//   its run and its step's key, never a workflow. The workflow is the
//   run's own, read from its row, and the receipt that lets the write land
//   requires, in the batch, that run of that workflow, not ended, and the
//   workflow live. A step's key names its run (`stepIdempotencyKey`), so a
//   key of another run is refused. A run's snapshot is read by its own
//   workflow's ID, which its start already holds. People read and reset it
//   only as its builders or the organization's admins: what one person's
//   run kept is no other user's, as its results aren't
//   (workflows/resource-runs.ts, workflow-own.ts).
// - Oversized values: keys are names (`workflowStateKeySchema`) and values
//   JSON; one workflow's state takes at most `workflowStateMaxBytes` in
//   all, counted in the batch that writes it, after its own writes and
//   whatever concurrent runs wrote, so no interleaving passes the cap:
//   past it the whole write is refused (`workflow.state_too_large`) and
//   nothing of it lands.
// - A write from a failed or retried step: the run host calls this only
//   for an attempt that succeeded and whose record it accepted. A step's
//   write lands once, by its idempotency key (the same on every attempt
//   and replay): a receipt written in the same batch, which any later
//   write of that key finds, so the first write stands and a replay after
//   a crash between the write and the journal writes nothing again, even
//   after the state was reset or another run wrote since.
// - Concurrent runs: each key's value is the last write that landed (the
//   database serializes batches). Nothing merges.
// - Erasure: state is the company's record of what its runs computed, as
//   their outputs are (D3, person-erasure-inventory.ts). It goes with its
//   workflow when the workflow is deleted, and its builders can empty it
//   any time.
// - A copy of what a run read outliving what it was read from (GRA-1996):
//   a step may keep part of what its run read in the Brain (a card, a
//   passage), checked as it writes (sealed-run.ts `stepRecording`), and
//   the source may be erased or narrowed, or a person erased, after. So a
//   key is read only while what the run that set it read is still the
//   company's to read (resource-reads.ts `copiesEvidence`): checked as
//   its builders and admins read the state, and as a run's start freezes
//   it. One refused is shown to them as withheld, never its value, and
//   read as unset by the run, its start's event counting it; one that
//   can't be checked now is shown as such, and the start fails rather
//   than reading it as unset, since that run would write over it. Its
//   value stays stored: a widened source brings it back, and an erasure
//   is never undone, so the key is never read again. Retention keeps that
//   run's evidence while a key names it (workflows/retention.ts), so the
//   check never passes for want of it. A copy follows what was read, not
//   the writing run's grants or person (decision Q4): it is read as its
//   reader reads the company.
// - What the audit log learns: each write and reset is recorded with the
//   run, step and sizes, never a key's value.

/** The most bytes a workflow's state takes, as SQL over its rows. */
const stateBytesSql = (workflowId: string) =>
  sql`(SELECT COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0)
    FROM workflow_state WHERE workflow_resource_id = ${workflowId})`;

const valuesSchema = z.record(workflowStateKeySchema, z.json());

/** The bytes of `text` in UTF-8, as SQLite's `length` of it as a blob. */
const bytesOf = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

/** The query of the state's rows of workflow `workflowId`, by key. */
const rowsQuery = (db: DrizzleD1Database, workflowId: string) =>
  db
    .select({
      key: workflowState.key,
      value: workflowState.value,
      runId: workflowState.runId,
      updatedAt: workflowState.updatedAt,
    })
    .from(workflowState)
    .where(eq(workflowState.workflowResourceId, workflowId))
    .orderBy(asc(workflowState.key));

type StateRow = Awaited<ReturnType<typeof rowsQuery>>[number];

/**
 * The state's rows of workflow `workflowId`, by key, each with how what
 * the run that set it read stands as `reader` reads the company
 * (`copiesEvidence`): one check of every run that set a key, however many
 * keys each set. The rows and the evidence of the runs that set them are
 * read in one batch, one snapshot of the database: read after, a reset or
 * an overwrite and a release of a writer past its details landing between
 * would leave its value with no evidence to refuse it (GRA-1996).
 */
const checkedRowsOf = async (
  env: Env,
  workflowId: string,
  reader: string
): Promise<(StateRow & { evidence: EvidenceState })[]> => {
  const db = drizzle(env.DB);
  // The runs that set its keys, and the runs whose kept state those
  // started from (`runStateWriters`, one hop): all their evidence, as one
  // read.
  const writers = sql`(SELECT ${workflowState.runId} FROM ${workflowState}
    WHERE ${workflowState.workflowResourceId} = ${workflowId})`;
  const startedFrom = sql`(SELECT ${runStateWriters.writerRunId} FROM ${runStateWriters}
    WHERE ${runStateWriters.runId} IN ${writers})`;
  const either = (runId: SQLiteColumn) =>
    sql`(${runId} IN ${writers} OR ${runId} IN ${startedFrom})`;
  const [rows, pins, versions, memories, startedFromRows] = await db.batch([
    rowsQuery(db, workflowId),
    db.select().from(runChatSources).where(either(runChatSources.runId)),
    versionEvidenceQuery(db, either),
    memoryEvidenceQuery(db, either),
    db
      .select({
        runId: runStateWriters.runId,
        writerRunId: runStateWriters.writerRunId,
      })
      .from(runStateWriters)
      .where(sql`${runStateWriters.runId} IN ${writers}`),
  ]);
  const evidence = await copiesEvidence(
    env,
    [...new Set(rows.map(({ runId }) => runId))].map((runId) => ({
      runId,
      workflowId,
    })),
    reader,
    { pins, versions, memories, writers: startedFromRows }
  );
  return rows.map((row) => ({
    ...row,
    evidence: evidence.get(row.runId) ?? "unchecked",
  }));
};

/**
 * What workflow `workflowId` keeps now that `reader`, the person a run
 * starts for, may read, by key: the snapshot the run reads once as it
 * starts, and keeps for every activation after. A key whose run read what
 * the company may no longer read is left out, read as unset, and counted
 * (`withheld`); one that can't be checked now fails the start, which
 * would otherwise read it as unset and may write over it. With the runs
 * that set the keys it reads (`writers`), whose evidence the run's own
 * checks then cover (`runStateWriters`, one hop).
 */
export const readableStateOf = async (
  env: Env,
  workflowId: string,
  reader: string
): Promise<{
  values: Record<string, Json>;
  withheld: number;
  writers: string[];
}> => {
  const rows = await checkedRowsOf(env, workflowId, reader);
  if (rows.some(({ evidence }) => evidence === "unchecked")) {
    throw workflowResourceErrors.create("workflow.state_unchecked");
  }
  const kept = rows.filter(({ evidence }) => evidence === "holds");
  return {
    values: Object.fromEntries(
      kept.map(({ key, value }) => [key, z.json().parse(JSON.parse(value))])
    ),
    withheld: rows.length - kept.length,
    writers: [...new Set(kept.map(({ runId }) => runId))],
  };
};

/**
 * Sets `values` in the state of run `runId`'s workflow, for its step whose
 * idempotency key is `stepKey`, once: a later call with the same key writes
 * nothing, whatever it carries. For the run host, only after the step
 * succeeded and its record was accepted. Refused: values that aren't named
 * JSON (`workflow.state_invalid`), a state that would pass its cap
 * (`workflow.state_too_large`), a run that isn't one of a live workflow
 * (`workflow.run_unavailable`) or has ended (`workflow.run_ended`).
 */
export const writeWorkflowState = async (
  env: Env,
  runId: string,
  stepKey: string,
  values: Readonly<Record<string, Json>>,
  stillHolds?: () => boolean
): Promise<"stale" | undefined> => {
  if (runOfStepKey(stepKey) !== runId) {
    throw new Error("A step's key names another run than the one writing");
  }
  const parsed = valuesSchema.safeParse(values);
  if (!parsed.success) {
    throw workflowResourceErrors.create("workflow.state_invalid");
  }
  // Each value as its canonical JSON text, which `json_each` hands back
  // as it is: the one statement below writes every key.
  const entries = Object.entries(parsed.data).map(
    ([key, value]) => [key, canonicalJson(value)] as const
  );
  const texts = JSON.stringify(Object.fromEntries(entries));
  if (entries.length === 0) {
    return undefined;
  }
  const written = entries.reduce(
    (total, [key, text]) => total + bytesOf(key) + bytesOf(text),
    0
  );
  if (written > workflowStateMaxBytes) {
    throw workflowResourceErrors.create("workflow.state_too_large", {
      maxBytes: workflowStateMaxBytes,
    });
  }
  const db = drizzle(env.DB);
  const runNow = async () =>
    await db
      .select({
        endedAt: workflowResourceRuns.endedAt,
        workflowId: workflowResourceRuns.workflowResourceId,
        principal: workflowResourceRuns.principalId,
        policyGeneration: workflowResources.policyGeneration,
      })
      .from(workflowResourceRuns)
      .innerJoin(
        workflowResources,
        eq(workflowResources.id, workflowResourceRuns.workflowResourceId)
      )
      .where(eq(workflowResourceRuns.id, runId))
      .get();
  const run = await runNow();
  if (run === undefined) {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  const { workflowId, principal, policyGeneration } = run;
  const readable = await readableWorkflows(env, [workflowId], principal);
  const allowed = workflowSourcesHold(
    workflowId,
    policyGeneration,
    readable.get(workflowId),
    principal
  );
  if (stillHolds && !stillHolds()) {
    return "stale";
  }
  const writeId = crypto.randomUUID();
  const now = Date.now();
  // This batch's own receipt: every write below lands only while it holds.
  const mine = sql`EXISTS (SELECT 1 FROM workflow_state_writes
    WHERE step_key = ${stepKey} AND write_id = ${writeId})`;
  const step = stepKey.slice(stepKey.indexOf(":") + 1);
  try {
    await auditedBatch(env, db, [
      insertWhere(
        db,
        workflowStateWrites,
        {
          stepKey,
          workflowResourceId: workflowId,
          runId,
          writeId,
          bytes: 0,
          writtenAt: new Date(now),
        },
        sql`NOT EXISTS (SELECT 1 FROM workflow_state_writes WHERE step_key = ${stepKey})
              AND EXISTS (SELECT 1 FROM workflow_resource_runs WHERE id = ${runId}
                AND workflow_resource_id = ${workflowId} AND ended_at IS NULL)
              AND ${allowed}`
      ).onConflictDoNothing(),
      db
        .insert(workflowState)
        .select(
          db
            .select({
              workflowResourceId: sql`${workflowId}`.as("workflow_resource_id"),
              key: sql<string>`key`.as("key"),
              value: sql<string>`value`.as("value"),
              runId: sql`${runId}`.as("run_id"),
              updatedAt: sql`${now}`.as("updated_at"),
            })
            .from(sql`json_each(${texts})`)
            .where(mine)
        )
        .onConflictDoUpdate({
          target: [workflowState.workflowResourceId, workflowState.key],
          set: {
            value: sql`excluded.value`,
            runId: sql`excluded.run_id`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
      // The cap, over what this write left with every other's: NULL past
      // it, which the column refuses, and the whole batch with it.
      db
        .update(workflowStateWrites)
        .set({
          bytes: sql`(SELECT CASE WHEN total <= ${workflowStateMaxBytes}
            THEN total END FROM (SELECT ${stateBytesSql(workflowId)} AS total))`,
        })
        .where(
          sql`${workflowStateWrites.stepKey} = ${stepKey}
            AND ${workflowStateWrites.writeId} = ${writeId}`
        ),
      outboxedWhere(
        db,
        {
          actor: { type: "system" },
          action: "workflow.state.written",
          target: { type: "workflow_run", id: runId },
          detail: {
            workflow: workflowId,
            ...(step.length <= identifierMaxLength ? { step } : {}),
            keys: entries.length,
            bytes: written,
          },
        },
        mine
      ),
    ]);
  } catch (error) {
    if (notNullFailed(error, "workflow_state_writes.bytes")) {
      throw workflowResourceErrors.create("workflow.state_too_large", {
        maxBytes: workflowStateMaxBytes,
      });
    }
    throw error;
  }
  const receipt = await db
    .select({ writeId: workflowStateWrites.writeId })
    .from(workflowStateWrites)
    .where(eq(workflowStateWrites.stepKey, stepKey))
    .get();
  // Written now, or once before by this very step: either way it stands.
  if (receipt !== undefined) {
    return undefined;
  }
  const current = await runNow();
  if (current === undefined) {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  if (current.endedAt !== null) {
    throw workflowResourceErrors.create("workflow.run_ended");
  }
  // An unrelated share changes the generation too. Only a new
  // generation warrants another check, under the same step key and lease.
  if (current.policyGeneration !== policyGeneration) {
    return await writeWorkflowState(env, runId, stepKey, values, stillHolds);
  }
  throw workflowResourceErrors.create("workflow.call_denied");
};

/**
 * Workflow `id` as `by` may read and reset its state: its builders and the
 * organization's admins; `role.forbidden` for its other users.
 */
const requireStateReader = async (env: Env, by: Acting, id: unknown) => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  if (workflow.role !== "builder" && !isAdmin(by.role)) {
    throw roleErrors.create("role.forbidden");
  }
  return workflow;
};

/** Why a key's value isn't shown, by how its run's evidence stands. */
const withheldFor = {
  refused: "revoked",
  unchecked: "unchecked",
} as const satisfies Record<
  Exclude<EvidenceState, "holds">,
  WorkflowStateEntry["withheld"]
>;

/**
 * `rows` as the workflow's page shows them: a key whose value its reader
 * may no longer read, or can't be checked now, withheld, its value never
 * shown, nor counted in what it takes.
 */
const stateOf = (
  rows: readonly (StateRow & { evidence: EvidenceState })[]
): WorkflowState => {
  const entries: WorkflowStateEntry[] = rows.map((row) => {
    const shown = {
      key: row.key,
      runId: row.runId,
      updatedAt: row.updatedAt.toISOString(),
    };
    return row.evidence === "holds"
      ? { ...shown, value: z.json().parse(JSON.parse(row.value)) }
      : { ...shown, withheld: withheldFor[row.evidence] };
  });
  // Only of what is shown: a total with a withheld value in it would tell
  // its length (what the cap counts includes it).
  let bytes = 0;
  for (const { key, value, evidence } of rows) {
    if (evidence === "holds") {
      bytes += bytesOf(key) + bytesOf(value);
    }
  }
  return { entries, bytes };
};

/** What workflow `id` keeps between its runs, for its builders and admins. */
export const readWorkflowState = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowState> => {
  const workflow = await requireStateReader(env, by, id);
  if (!(await mayReadWorkflowData(env, workflow.id, by.userId))) {
    throw roleErrors.create("role.forbidden");
  }
  return stateOf(await checkedRowsOf(env, workflow.id, by.userId));
};

/**
 * Empties what workflow `id` keeps between its runs, for its builders and
 * admins, audited. A step that wrote before writes
 * nothing again.
 */
export const resetWorkflowState = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowState> => {
  const workflow = await requireStateReader(env, by, id);
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .delete(workflowState)
      .where(eq(workflowState.workflowResourceId, workflow.id)),
    outboxed(db, {
      actor: by.actor ?? actorOf(by),
      action: "workflow.state.reset",
      target: { type: "workflow_resource", id: workflow.id },
    }),
  ]);
  return stateOf([]);
};
