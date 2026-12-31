import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { InstanceStatus } from "@grasp-os/workerflow/contracts";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedWhere,
  storedEvent,
} from "../audit/outbox.ts";
import {
  workflowResourceRunControls,
  workflowResourceRuns,
} from "../db/core/schema.ts";
import { runEngine } from "./engine.ts";
import type { RunRow } from "./resource-run-rows.ts";
import { runOf, runEntry } from "./resource-run-rows.ts";
import { tellQueryFollowers } from "./run-changes.ts";
import { unended } from "./runs.ts";

// A page's pause, resume or cancel of a run, settled by what the engine did
// with it (threat model in resource-runs.ts).

/** A page's control of a run, as its receipt keeps it. */
export type ResourceControlRow =
  typeof workflowResourceRunControls.$inferSelect;

/**
 * Settles `control` of run `run` as `state`, if it is still admitted,
 * audited as it settles (by the system, naming the person who asked):
 * while the run hasn't ended, its snapshot moves on with it, in the same
 * batch, and the run's pages read it again. The page's apply and the
 * engine's notification can settle the same control at once: only the one
 * whose update changed the row audits it and moves the snapshot on.
 */
export const settleControl = async (
  env: Env,
  run: RunRow,
  control: Pick<ResourceControlRow, "id" | "kind" | "principalId">,
  state: "applied" | "superseded",
  /** What else settling it records, once, with its own event. */
  also?: AuditEntry
): Promise<void> => {
  const db = drizzle(env.DB);
  const entry = runEntry(run, `workflow.run.control_${state}`);
  const event = createAuditEvent(
    {
      ...entry,
      detail: {
        ...entry.detail,
        control: control.id,
        kind: control.kind,
        onBehalfOf: control.principalId,
      },
    },
    "core"
  );
  await auditedBatch(env, db, [
    db
      .update(workflowResourceRunControls)
      .set({ state, settledAt: new Date() })
      .where(
        and(
          eq(workflowResourceRunControls.id, control.id),
          eq(workflowResourceRunControls.state, "admitted")
        )
      ),
    // Stored only if the update just before it changed the row.
    outboxedEventWhere(db, event, sql`changes() > 0`),
    // And what else it records, with it, once.
    ...(also === undefined
      ? []
      : [outboxedWhere(db, also, storedEvent(event.id))]),
    db
      .update(workflowResourceRuns)
      .set({
        summaryRevision: sql`${workflowResourceRuns.summaryRevision} + 1`,
      })
      .where(
        and(
          eq(workflowResourceRuns.id, run.id),
          inArray(workflowResourceRuns.status, unended),
          storedEvent(event.id)
        )
      ),
  ]);
  await tellQueryFollowers(env, run.id);
};

/**
 * Settles run `row`'s admitted controls (a page's, apps/pages/workflows.ts)
 * by how it ended: its cancel `applied` when it was cancelled after the
 * receipt asked its stop, `superseded` when it ended otherwise first (on
 * its own, or by a builder's terminate before the receipt's stop went
 * out); a pause or resume still admitted, overtaken by the end. A run
 * that hasn't ended settles none. A cancel applied is audited as the
 * page's termination now, once, with its receipt: only a stop the engine
 * took and that ended the run is recorded as one (`applyCancel`).
 */
export const settleCancels = async (env: Env, row: RunRow): Promise<void> => {
  if (unended.includes(row.status)) {
    return;
  }
  const admitted = await drizzle(env.DB)
    .select()
    .from(workflowResourceRunControls)
    .where(
      and(
        eq(workflowResourceRunControls.runId, row.id),
        eq(workflowResourceRunControls.state, "admitted")
      )
    );
  for (const control of admitted) {
    // Applied only when it was cancelled and this receipt's stop was
    // asked: one a builder's terminate, say, ended first is superseded.
    // A stop core asks never rolls back (engine.ts terminates with
    // `rollback: false`), so one it took ends the run cancelled.
    const applied =
      control.kind === "cancel" &&
      row.status === "cancelled" &&
      control.stopRequestedAt !== null;
    const entry = runEntry(row, "workflow.run.terminated");
    // oxlint-disable-next-line no-await-in-loop -- one run's, a few
    await settleControl(
      env,
      row,
      control,
      applied ? "applied" : "superseded",
      applied
        ? {
            ...entry,
            actor: {
              type: "app",
              appId: appIdSchema.parse(control.appId),
              part: "page",
            },
            detail: { ...entry.detail, onBehalfOf: control.principalId },
          }
        : undefined
    );
  }
};

/** Whether the engine's `live` status is what a control of `kind` asked. */
const holdsFor = (
  kind: ResourceControlRow["kind"],
  live: InstanceStatus
): boolean =>
  kind === "pause"
    ? live.status === "paused"
    : kind === "resume" &&
      live.status !== "paused" &&
      live.status !== "waitingForPause";

/** Where the engine has a run, with the newest control generation it took. */
export interface ResourceControlState {
  readonly status: InstanceStatus;
  readonly fence: number | null;
}

/**
 * Settles run `runId`'s admitted pauses and resumes from `state`, the
 * engine's own word on which controls reached it, read together with its
 * status, never from a status alone: one of a generation the engine hasn't
 * taken yet (above `fence`) stays as it is; one of the generation it took
 * last is applied once the run is where it asked; one older was overtaken
 * by a newer control, and is superseded.
 */
export const settleResourceControls = async (
  env: Env,
  runId: string,
  state: ResourceControlState | undefined
): Promise<void> => {
  const fence = state?.fence ?? null;
  if (state === undefined || fence === null) {
    return;
  }
  const admitted = await drizzle(env.DB)
    .select()
    .from(workflowResourceRunControls)
    .where(
      and(
        eq(workflowResourceRunControls.runId, runId),
        eq(workflowResourceRunControls.state, "admitted"),
        inArray(workflowResourceRunControls.kind, ["pause", "resume"])
      )
    );
  const run = admitted.length === 0 ? undefined : await runOf(env, runId);
  if (run === undefined) {
    return;
  }
  for (const control of admitted) {
    if (control.generation < fence) {
      // oxlint-disable-next-line no-await-in-loop -- one run's, a few
      await settleControl(env, run, control, "superseded");
    } else if (
      control.generation === fence &&
      holdsFor(control.kind, state.status)
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one run's, a few
      await settleControl(env, run, control, "applied");
    }
  }
};

/**
 * Sends an admitted pause or resume (a page's, apps/pages/workflows.ts) to
 * the engine with its generation, which the engine takes only if no newer
 * control reached the run (engine.ts), and settles it from what the
 * engine then says it took (`settleResourceControls`). One a newer control
 * overtook in core, or of a run that has ended, is superseded unsent. A
 * run the engine has no record of yet is still starting: the receipt
 * stays admitted, and the repair sends it again once it has started. One
 * whose run the engine has ended is settled by that end's projection.
 */
export const applyResourceControl = async (
  env: Env,
  control: ResourceControlRow
): Promise<void> => {
  if (control.state !== "admitted" || control.kind === "cancel") {
    return;
  }
  const row = await runOf(env, control.runId);
  if (row === undefined) {
    return;
  }
  if (
    control.generation < row.controlGeneration ||
    !unended.includes(row.status)
  ) {
    await settleControl(env, row, control, "superseded");
    return;
  }
  const engine = runEngine(env);
  if ((await engine.status(row.id)) === undefined) {
    return;
  }
  await (control.kind === "pause"
    ? engine.pause(row.id, control.generation)
    : engine.resume(row.id, control.generation));
  await settleResourceControls(env, row.id, await engine.controlState(row.id));
};
