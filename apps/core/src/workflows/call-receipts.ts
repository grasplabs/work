import type { AuditEntry } from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import type { CallingRun } from "./resource-authority.ts";

// What every call a run's task makes leaves in the audit log
// (resource-calls.ts, resource-decisions.ts), and how one is refused.

export const callInvalid = (issue: string) =>
  workflowResourceErrors.create("workflow.call_invalid", { issues: [issue] });

export const callDenied = () =>
  workflowResourceErrors.create("workflow.call_denied");

/** Keeps `entry` in the audit log, or fails before anything more. */
export const audited = async (env: Env, entry: AuditEntry): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [outboxed(db, entry)]);
};

/**
 * A receipt of call `call` of task `task` of `run`, under key `key` where
 * its effect has one (`workflow.run.called`): what it went through
 * (`through`: its binding and approval, or the App and function it called,
 * by ID) and `outcome`, never an argument or answer.
 */
export const callReceipt = (
  run: CallingRun,
  { task, call, key }: { task: string; call: string; key?: string },
  through: Readonly<Record<string, string | number>>,
  outcome: string
): AuditEntry => ({
  actor: { type: "system" },
  action: "workflow.run.called",
  target: { type: "workflow_run", id: run.runId },
  detail: {
    workflow: run.workflowId,
    version: run.version,
    task,
    call,
    ...through,
    ...(key === undefined ? {} : { key }),
    person: run.principal,
    outcome,
  },
});

/**
 * Keeps a call's outcome receipt, which follows its started one, kept
 * before anything was sent: a failure to keep it is logged, never put in
 * place of what the call came to.
 */
export const receiptKept = async (
  env: Env,
  run: CallingRun,
  task: string,
  entry: AuditEntry
): Promise<void> => {
  try {
    await audited(env, entry);
  } catch (error) {
    log.error("workflow.run_receipt_unkept", {
      runId: run.runId,
      task,
      outcome: String(entry.detail?.outcome),
      ...errorFields(error),
    });
  }
};
