import type { WorkflowRunStatus } from "@grasp-os/shared/workflow-resources";
import type { RunSource, RunStatus } from "@grasp-os/shared/workflows";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// How a run stands, in words and as a Badge's tone: one vocabulary wherever
// a run shows (a workflow's runs, the Runs log, Traces, a test, the
// activity). Core says it two ways, a workflow's own runs (the engine's
// `WorkflowRunStatus`) and the Runs log (`RunStatus`, which knows a run
// waits for a decision), so both are worded here, the same word for the
// same thing. "Paused" stays a workflow's word alone: a run its engine
// holds is waiting, never paused.

/** Every way core says a run stands. */
export type AnyRunStatus = RunStatus | WorkflowRunStatus;

// Each in a context of its own: a run's status, not a workflow's.
export const runStatusLabels: Readonly<
  Record<AnyRunStatus, MessageDescriptor>
> = {
  queued: msg({ message: "Starting", context: "status of a workflow run" }),
  starting: msg({ message: "Starting", context: "status of a workflow run" }),
  running: msg({ message: "Running", context: "status of a workflow run" }),
  waiting: msg({
    message: "Waiting for a decision",
    context: "status of a workflow run",
  }),
  paused: msg({ message: "Waiting", context: "status of a workflow run" }),
  completed: msg({ message: "Done", context: "status of a workflow run" }),
  failed: msg({ message: "Failed", context: "status of a workflow run" }),
  cancelled: msg({ message: "Stopped", context: "status of a workflow run" }),
};

/** What started a run, in words: how a run is told from the others of its workflow. */
export const runSourceLabels: Readonly<Record<RunSource, MessageDescriptor>> = {
  person: msg({ message: "By hand", context: "what started a run" }),
  app: msg({ message: "From an app", context: "what started a run" }),
  agent: msg({ message: "By an agent", context: "what started a run" }),
  schedule: msg({ message: "On schedule", context: "what started a run" }),
  connector: msg({ message: "From an event", context: "what started a run" }),
  email: msg({ message: "From an email", context: "what started a run" }),
  webhook: msg({ message: "From a webhook", context: "what started a run" }),
  trigger: msg({ message: "Automatically", context: "what started a run" }),
};

/**
 * How a test stands that ran to its end but whose result the reader isn't
 * shown (kept from them, or gone): over, and no word that it went well.
 */
export const endedLabel = msg({
  message: "Ended",
  context: "status of a workflow run",
});

/** Whether `run`, a test, ran to its end with no result to show for it. */
export const endsUnseen = (run: {
  status: AnyRunStatus;
  result?: unknown;
}): boolean => run.status === "completed" && run.result === undefined;

/**
 * How a run's status stands as a Badge: warning only where it waits for
 * someone's decision, success once done, destructive where it failed, a plain
 * fact while it goes on, waits on its own (a timer, an event) or after it
 * was stopped.
 */
export const runToneOf = (status: AnyRunStatus): BadgeVariant => {
  if (status === "waiting") {
    return "warning";
  }
  if (status === "completed") {
    return "success";
  }
  return status === "failed" ? "destructive" : "default";
};
