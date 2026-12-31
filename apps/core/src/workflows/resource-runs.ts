import type { AuditEntry } from "@grasp-os/shared/audit";
import { isAdmin } from "@grasp-os/shared/roles";
import {
  workflowResourceErrors,
  workflowRunsListed,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowResourceRun,
  WorkflowRunStatus,
} from "@grasp-os/shared/workflow-resources";
import type { InstanceStatus } from "@grasp-os/workerflow/contracts";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { runsWithReadableSources } from "../apps/provenance.ts";
import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import type { Acting } from "../auth/identity.ts";
import { activeMember } from "../auth/membership-sql.ts";
import { holdsWorkflowSql } from "../brain/run-access.ts";
import { tellOfferedRunEnd } from "../channels/offered-runs.ts";
import {
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { conditionHolds, inList } from "../db/d1.ts";
import { aiWaitsOf } from "./ai-waits.ts";
import { runEngine } from "./engine.ts";
import { endedRunsResultWithheld } from "./resource-reads.ts";
import { settleCancels } from "./resource-run-controls.ts";
import type { RunRow } from "./resource-run-rows.ts";
import { runOf, runEntry } from "./resource-run-rows.ts";
import { requireWorkflowRole } from "./resources.ts";
import { detailsRemoved, removedText } from "./retention.ts";
import { tellQueryFollowers } from "./run-changes.ts";
import { sourcesOf } from "./run-view.ts";
import { unended } from "./runs.ts";
import type { EngineStatus } from "./runs.ts";

// Runs of independent workflows (platform specification 13.1, 14, 24):
// a start's receipt admits its run, under the receipt's own ID, in the
// same statement (starts.ts), for a version with an executable
// build (builds.ts). The run is pinned to that version, its
// manifest and its build, and acts for the person the start acted for,
// with the parameter values and bindings the start froze; nothing about
// it is read again from the workflow as it is now.
//
// Its row and its admission are in resource-run-rows.ts, sending it to the
// engine in resource-run-starts.ts, its code's activation in
// resource-run-activation.ts, a page's controls in resource-run-controls.ts,
// and ending it in resource-run-stops.ts. Here are the engine's word of it
// and its reads.
//
// Whose word the row takes, and whose clock, at each transition: one rule,
// so the row and the engine never disagree about a run in time.
//
// - Until the engine has the run (`starting`), core alone knows of it, so
//   core decides: a terminate ends it cancelled, and a start the engine
//   never confirmed ends failed (`workflow.start_unconfirmed`, kept as
//   the row's `failureCode`, as the engine has no error of it), both at
//   core's time. Each is written before anything is asked of the engine,
//   and every activation reads the row first (resource-run-activation.ts, `loadedRun`), so an
//   instance a late start makes runs nothing of an ended run.
// - Once the engine has it, the engine decides: the row takes the
//   engine's notifications, each with the engine's sequence and time
//   (`projectResourceRun`). Core's repair, which
//   asks the engine's status, only moves a row off `starting`, never ends
//   it: the status says nothing of when, and the end's own notification
//   follows. A terminate asks the engine, and takes the end the engine
//   confirms in answer, at once.
// - Readers go by the row and the run retention (`detailsRemoved`),
//   never by what the engine still holds.
//
// Threat model, and how each is closed:
//
// - A run with other authority than its start's. Its version, manifest,
//   build and principal are its row's, written with its receipt and
//   pinned by the database (migration 0089); its parameters and input are
//   the receipt's, frozen as the start was admitted. A parameter edit,
//   a new version or a changed grant after the start changes nothing it
//   runs; the engine's pin names the same manifest, and every activation
//   checks the row, the receipt and the pin agree before anything runs.
// - Code that isn't the version's. The build is loaded from the sealed
//   manifest the pin names, every hash checked (builds.ts), and
//   must be the identity the run was admitted for.
// - A start lost between its receipt and the engine. The run's row says
//   `starting` until the engine's first notification; a start sent again
//   under the same key, and the clock's repair, send it again, which the
//   engine takes once (its admission is keyed by the run's ID).
// - Output the workflow doesn't declare. The run's result must match its
//   version's output schema, by the SDK's own validator, or the run fails
//   (`workflow.output_invalid`).
// - A run getting past the quotas. Each run is the
//   root of its own lineage (quotas.ts), in the same tables, and each of
//   its steps' attempts is admitted by the same admission, against the
//   lineage's active time, host calls, age and steps and the client's
//   shares of attempts running at once: a retry, a restart or a replay
//   counts on, never afresh. A run its own start admitted is its
//   lineage's root. A run a trigger starts in another run's lineage (an
//   event or a stamped message of that run) joins that lineage, one level
//   deeper, admitted against its levels and descendant runs, but counts
//   on its workflow's account in it (quotas.ts,
//   `triggeredAccountClaimed`). A workflow's own
//   `limits` lower those: `maxSteps` the step limit and `maxModelCalls`
//   the model requests a lineage may make (the lower of each and the
//   host's, `loadedRun`, one request per call). A `maxActiveMs` isn't
//   lowered (generate.ts).

/** Where the engine says a run is, as its row has it. */
const projected: Record<InstanceStatus["status"], WorkflowRunStatus> = {
  queued: "running",
  running: "running",
  waiting: "running",
  waitingForPause: "running",
  rollingBack: "running",
  paused: "paused",
  complete: "completed",
  errored: "failed",
  terminated: "cancelled",
};

/** `entry`, naming `failureCode` when it records a failed end that has one. */
const withFailure = (
  entry: AuditEntry,
  status: WorkflowRunStatus,
  failureCode: string | null
): AuditEntry =>
  status === "failed" && failureCode !== null
    ? { ...entry, detail: { ...entry.detail, failureCode } }
    : entry;

const endActions: Partial<Record<WorkflowRunStatus, string>> = {
  completed: "workflow.run.completed",
  failed: "workflow.run.failed",
  cancelled: "workflow.run.cancelled",
};

/** Where the engine has a run's result: what it returned, or why it failed. */
export const engineResultOf = async (
  env: Env,
  id: string
): Promise<Pick<WorkflowResourceRun, "result" | "error">> => {
  const live = await runEngine(env).status(id);
  if (live?.status === "complete") {
    return { result: live.output };
  }
  if (live?.status === "errored") {
    return {
      error: { code: live.error.code ?? null, message: live.error.message },
    };
  }
  return {};
};

/**
 * Why a run failed as its row keeps it (`failureCode`): core's own reason
 * for a run the engine never had, or the engine's code once the engine no
 * longer holds the run.
 */
export const keptFailureOf = (code: string): WorkflowResourceRun["error"] => {
  const known = workflowResourceErrors.codeOf({ code });
  return {
    code,
    message:
      known === undefined
        ? "The run failed."
        : workflowResourceErrors.create(known).message,
  };
};

/**
 * `resultOf` for each of `rows` at once, by run ID: what it returned or
 * why it failed, or why that could not be read for it, that run's alone.
 * Their receipts are read in one statement and their evidence checked
 * together (`endedRunsResultWithheld`); the engine is asked for each.
 */
export const readRunResults = async (
  env: Env,
  rows: readonly RunRow[]
): Promise<
  Map<
    string,
    PromiseSettledResult<Pick<WorkflowResourceRun, "result" | "error">>
  >
> => {
  // The sweep's mark on its receipt too: details removed once stay removed,
  // whatever the retention says after.
  const read = await drizzle(env.DB)
    .select({
      id: workflowStartReceipts.id,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
      stateHash: workflowStartReceipts.stateHash,
    })
    .from(workflowStartReceipts)
    .where(
      inList(
        workflowStartReceipts.id,
        rows.map(({ id }) => id)
      )
    );
  const receipts = new Map(read.map((receipt) => [receipt.id, receipt]));
  const removed = (row: RunRow): boolean =>
    detailsRemoved({
      endedAt: row.endedAt,
      detailsRemovedAt: receipts.get(row.id)?.detailsRemovedAt ?? null,
    });
  // Only what the row's own end says: an output for a completed run, why
  // for a failed one, nothing for any other, whatever the engine holds (a
  // late start of a run core ended runs on to a failure of its own). A
  // completed run past its retention keeps nothing to say: the engine
  // isn't asked for an output nobody may read.
  const says = (row: RunRow): boolean =>
    (row.status === "completed" || row.status === "failed") &&
    !(removed(row) && row.status === "completed");
  // What it returned or why it failed may hold what it recalled, or what
  // the kept state it started from copied: withheld once the company may
  // no longer read that, as before it ended, or once the runs that set
  // that state weren't recorded (`endedRunResultWithheld`, GRA-1996).
  const checked = rows.filter((row) => says(row) && !removed(row));
  const withheld =
    checked.length === 0
      ? new Map<string, PromiseSettledResult<boolean>>()
      : await endedRunsResultWithheld(
          env,
          checked.map((row) => ({
            runId: row.id,
            workflowId: row.workflowResourceId,
            principal: row.principalId,
            stateHash: receipts.get(row.id)?.stateHash ?? null,
          }))
        );
  const results = await Promise.allSettled(
    rows.map(
      async (row): Promise<Pick<WorkflowResourceRun, "result" | "error">> => {
        if (!says(row)) {
          return {};
        }
        // Past its retention, a failed run says only the code its row
        // kept, if any: the engine, which may be unreachable, or no longer
        // hold it, isn't asked.
        if (removed(row)) {
          return { error: { code: row.failureCode, message: removedText } };
        }
        const held = withheld.get(row.id);
        if (held?.status === "rejected") {
          throw held.reason;
        }
        if (held?.value === true) {
          return {
            error: {
              code: "brain.revoked",
              message: workflowResourceErrors.create("brain.revoked").message,
            },
          };
        }
        let engine: Pick<WorkflowResourceRun, "result" | "error">;
        try {
          engine = await engineResultOf(env, row.id);
        } catch (error) {
          // The engine unreachable: a failure its row keeps the code of is
          // read from the row, a start core abandoned the same as any.
          if (row.status === "failed" && row.failureCode !== null) {
            return { error: keptFailureOf(row.failureCode) };
          }
          throw error;
        }
        if (row.status === "completed") {
          return engine.result === undefined ? {} : { result: engine.result };
        }
        // Core's reason for a run it ended, or the engine's code once the
        // engine no longer has the run: as the row keeps it.
        if (
          row.failureCode !== null &&
          engine.error?.code !== row.failureCode
        ) {
          return { error: keptFailureOf(row.failureCode) };
        }
        return engine.error === undefined ? {} : { error: engine.error };
      }
    )
  );
  return new Map(
    rows.map((row, at) => [
      row.id,
      results[at] ?? {
        status: "rejected",
        reason: new Error("The run's result was not read"),
      },
    ])
  );
};

/**
 * What run `row` returned or why it failed: where the engine has its
 * result, or else why its row says it failed (its `failureCode`: core's
 * reason, or the engine's code, kept as it ended). Once its retention, as
 * the deployment has it now, is over, or the sweep removed them from its
 * receipt (`detailsRemoved`, by the rows alone, as every reader of a run),
 * nothing of what it returned, and of why it
 * failed only the code: the engine keeps a run for the retention it was
 * admitted with, which may since have been shortened, or lengthened.
 */
export const resultOf = async (
  env: Env,
  row: RunRow
): Promise<Pick<WorkflowResourceRun, "result" | "error">> => {
  const results = await readRunResults(env, [row]);
  const settled = results.get(row.id);
  if (settled?.status !== "fulfilled") {
    throw settled?.reason ?? new Error("The run's result was not read");
  }
  return settled.value;
};

/**
 * Makes run `id`'s row say where the engine says it is: a notification no
 * newer than the last the row took changes nothing, and an ended run never
 * changes again. Its end is audited with the change, once. A failed end
 * keeps the engine's error code after the engine forgets the run.
 */
export const projectResourceRun = async (
  env: Env,
  id: string,
  engine: EngineStatus,
  failureCode: string | null = null
): Promise<void> => {
  const row = await runOf(env, id);
  if (row === undefined) {
    return;
  }
  if (!unended.includes(row.status)) {
    // Told again, as the engine tells an end until core takes it: what
    // follows an end is done again, so none of it is lost to a failure.
    await tellOfferedRunEnd(env, row);
    return;
  }
  const status = projected[engine.status];
  const ended = !unended.includes(status);
  const action = endActions[status];
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(workflowResourceRuns)
      .set({
        status,
        // Every status the engine takes: a wait opened or closed is one,
        // and a page's snapshot shows its waits (run-waits.ts).
        summaryRevision: sql`${workflowResourceRuns.summaryRevision} + 1`,
        ...(engine.sequence === undefined
          ? {}
          : { engineSequence: engine.sequence }),
        ...(ended ? { endedAt: new Date(engine.at) } : {}),
        ...(status === "failed" && failureCode !== null ? { failureCode } : {}),
      })
      .where(
        and(
          eq(workflowResourceRuns.id, id),
          inArray(workflowResourceRuns.status, unended),
          engine.sequence === undefined
            ? undefined
            : lt(workflowResourceRuns.engineSequence, engine.sequence)
        )
      ),
    // A failure names its code, as the run keeps it: a run that failed for
    // packages revoked, say, says so in the audit log.
    ...(action === undefined
      ? []
      : [
          outboxedIfChanged(
            db,
            withFailure(runEntry(row, action), status, failureCode)
          ),
        ]),
  ]);
  // A page's controls of it, settled by how it ended.
  const now = ended ? await runOf(env, id) : undefined;
  if (now !== undefined) {
    await settleCancels(env, now);
  }
  // Every status the engine takes is a revision of the run's snapshot.
  await tellQueryFollowers(env, id);
  // Last: a failure here has the engine tell the end again, which repeats
  // only this (above), never skipping what came before it.
  if (now !== undefined) {
    // Where a press on Stephen's card started it: told once, best effort.
    await tellOfferedRunEnd(env, now);
  }
};

/** The most runs `listResourceRuns` answers: the newest. */
const runsListed = workflowRunsListed;

/**
 * Workflow `id`'s runs, newest first, the latest {@link runsListed}, for
 * anyone with a role, as `resourceRunFor` decides each: its builders (admins
 * among them) see every run, a user only their own, and learns nothing of
 * others'. Never what a run returned or why it failed: those are
 * `resourceRunFor`'s, under its own rule for who sees them.
 */
export const listResourceRuns = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowResourceRun[]> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const runs = workflowResourceRuns;
  const rows = await drizzle(env.DB)
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.workflowResourceId, workflow.id),
        workflow.role === "builder"
          ? undefined
          : eq(runs.principalId, by.userId)
      )
    )
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(runsListed);
  // A running run may wait for its AI provider (ai-waits.ts).
  const [waits, sources] = await Promise.all([
    aiWaitsOf(
      drizzle(env.DB),
      rows.flatMap(({ id: run, status }) => (status === "running" ? [run] : []))
    ),
    sourcesOf(
      drizzle(env.DB),
      rows.map(({ id: run }) => run)
    ),
  ]);
  return rows.map((row) => {
    const aiProvider = waits.get(row.id);
    return {
      id: row.id,
      workflowId: row.workflowResourceId,
      version: row.version,
      manifestHash: row.manifestHash,
      buildHash: row.buildHash,
      principal: row.principalId,
      source: sources.get(row.id) ?? "trigger",
      status: row.status,
      ...(aiProvider === undefined ? {} : { aiProvider }),
      createdAt: row.createdAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
    };
  });
};

/**
 * Run `runId` of workflow `id`'s record, for `by`, who may read it: the
 * person it acts for, while they have a role in the workflow, or one of
 * its builders. Anyone else, and a run of another workflow, is refused as
 * one that doesn't exist (`workflow.run_unavailable`).
 */
export const readableRun = async (
  env: Env,
  by: Acting,
  id: unknown,
  runId: unknown
): Promise<RunRow> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const row = typeof runId === "string" ? await runOf(env, runId) : undefined;
  if (row?.workflowResourceId !== workflow.id) {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  // Someone else's run, only to its workflow's builders (admins among
  // them): a user sees their own, and learns nothing of others'.
  if (row.principalId !== by.userId && workflow.role !== "builder") {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  return row;
};

/**
 * Run `runId` of workflow `id`, for `by`, who may read it (`readableRun`).
 * What it returned or why it failed only for the person it acts for and
 * the organization's admins: it can hold what the run read for them.
 */
export const resourceRunFor = async (
  env: Env,
  by: Acting,
  id: unknown,
  runId: unknown
): Promise<WorkflowResourceRun> => {
  const row = await readableRun(env, by, id, runId);
  // A running run may wait for its AI provider (ai-waits.ts).
  const [waits, sources] = await Promise.all([
    aiWaitsOf(drizzle(env.DB), row.status === "running" ? [row.id] : []),
    sourcesOf(drizzle(env.DB), [row.id]),
  ]);
  const aiProvider = waits.get(row.id);
  // How many kept keys it started without, as its receipt froze it.
  const receipt = await drizzle(env.DB)
    .select({ stateWithheld: workflowStartReceipts.stateWithheld })
    .from(workflowStartReceipts)
    .where(eq(workflowStartReceipts.id, row.id))
    .get();
  const stateWithheld = receipt?.stateWithheld ?? null;
  const run: WorkflowResourceRun = {
    id: row.id,
    workflowId: row.workflowResourceId,
    version: row.version,
    manifestHash: row.manifestHash,
    buildHash: row.buildHash,
    principal: row.principalId,
    source: sources.get(row.id) ?? "trigger",
    status: row.status,
    ...(aiProvider === undefined ? {} : { aiProvider }),
    ...(stateWithheld === null ? {} : { stateWithheld }),
    createdAt: row.createdAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
  };
  const seesDetails = by.userId === row.principalId || isAdmin(by.role);
  if (!seesDetails || row.endedAt === null || row.status === "cancelled") {
    return run;
  }
  const unchecked = new Set<string>();
  const readable = await runsWithReadableSources(
    env,
    by.userId,
    [{ workflowId: row.workflowResourceId, app: null }],
    unchecked
  );
  if (readable.length > 0) {
    const details = await resultOf(env, row);
    // Connect and the engine both yielded. A session's role and teams
    // can now be stale. Another person's details still require an admin.
    const role = holdsWorkflowSql(env, by.userId, row.workflowResourceId);
    const allowed =
      row.principalId === by.userId
        ? role
        : sql`(${role} AND ${activeMember(env, by.userId, ["admin"])})`;
    if (await conditionHolds(env, allowed)) {
      return { ...run, ...details };
    }
  }
  return {
    ...run,
    resultWithheld: unchecked.has(row.workflowResourceId)
      ? "unchecked"
      : "refused",
  };
};
