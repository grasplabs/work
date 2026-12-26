import { isRecord } from "@grasp-os/shared/json";
import type {
  DiagramTask,
  TraceStep,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowCandidateRun } from "@grasp-os/shared/workflow-resources";

import { stepName, stepTitle } from "./canvas/step-words.ts";
import { stepRecordAt } from "./draft-document.ts";
import type { EmailStart } from "./sample-email.ts";
import type { Called } from "./test-calls.ts";
import type { TypedParts } from "./test-samples.ts";
import type { Scope } from "./test-values.ts";

// One run of a draft's test: what it was started on, how it goes, and the
// stop step it ended at.

/** The steps that wait, which a test goes past at once. */
export const waitKinds: ReadonlySet<string> = new Set(["wait", "waitForEvent"]);

/** A recent run whose input a test takes, and when that run started. */
export interface PastInput {
  run: string;
  /** Not known for one its page asked to test. */
  at?: string | undefined;
}

/** What a test starts on: the example typed in its window, a sample email to one of its email triggers, or what recent runs started with, all of them or one. */
export type On =
  | { kind: "example" }
  | { kind: "email"; start: EmailStart }
  | { kind: "recent"; only?: PastInput | undefined };

/** What a test was started on: the draft's text, its steps and the samples then, whatever they became since. */
export interface Tested {
  /** What was typed for it. */
  given: TypedParts;
  revision: number;
  source: string;
  tasks: readonly DiagramTask[];
  /** What its steps call. */
  called: Called;
  /** What its expressions read, as far as that is known here. */
  scope: Scope;
}

/** That a run ended at a stop step, as its draft says to, and which, where that is proven. */
interface Stop {
  step: DiagramTask | undefined;
}

/** A test run as read last, the steps it took, and the stop step it ended at, if it did. */
export interface Shown {
  run: WorkflowCandidateRun;
  trace: WorkflowCandidateTrace;
  stop: Stop | undefined;
}

/** The stop steps that give the error `run` failed with. */
export const stopsFor = (
  { error }: WorkflowCandidateRun,
  tasks: readonly DiagramTask[]
): DiagramTask[] =>
  tasks.filter(
    ({ kind, detail }) =>
      kind === "raise" && detail !== null && detail === error?.code
  );

/**
 * The steps whose own failure may be what failed `run`: core shows a
 * step's code where the platform defines it, any other as
 * `workflow.step_failed`. One that failed otherwise was recovered from, as
 * was one another step started after: a run goes one step at a time.
 */
export const mayHaveFailed = (
  { error }: WorkflowCandidateRun,
  { steps }: WorkflowCandidateTrace
): TraceStep[] =>
  steps.filter(
    ({ state, errorCode, endedAt }) =>
      state === "failed" &&
      (errorCode === "workflow.step_failed" ||
        errorCode === (error?.code ?? null)) &&
      !steps.some(
        ({ startedAt }) =>
          endedAt !== null && Date.parse(startedAt) > Date.parse(endedAt)
      )
  );

/**
 * The stop that ended `run`, by the error it gave: the one step that gives
 * that code, or the one that gives it with those very words. Several that
 * give the same are never told apart: then only that one of them did. None
 * where a step's own failure may have given it instead, or a trace cut
 * short can't say.
 */
export const stopOf = (
  run: WorkflowCandidateRun,
  trace: WorkflowCandidateTrace,
  { source, tasks }: Tested
): Stop | undefined => {
  const { error } = run;
  if (
    run.status !== "failed" ||
    trace.truncated ||
    mayHaveFailed(run, trace).length > 0
  ) {
    return undefined;
  }
  const raises = stopsFor(run, tasks);
  if (raises.length === 0) {
    return undefined;
  }
  const said =
    raises.length === 1
      ? raises
      : raises.filter(({ pointer }) => {
          const given = stepRecordAt(source, pointer)?.error;
          return isRecord(given) && given.message === error?.message;
        });
  return { step: said.length === 1 ? said[0] : undefined };
};

/** `trace` with the stop its run ended at, which leaves none of its own, so the canvas shows the way there. */
export const withStop = ({ run, trace, stop }: Shown): WorkflowCandidateTrace =>
  stop?.step === undefined
    ? trace
    : {
        ...trace,
        steps: [
          ...trace.steps,
          {
            ordinal:
              Math.max(-1, ...trace.steps.map((step) => step.ordinal)) + 1,
            task: stop.step.id,
            item: null,
            state: "failed",
            attempts: 1,
            startedAt: run.endedAt ?? run.createdAt,
            endedAt: null,
            errorCode: run.error?.code ?? null,
          },
        ],
      };

/** The name of the step `step` is of. */
export const nameOf = (
  tasks: readonly DiagramTask[],
  step: TraceStep | undefined
): string | undefined => {
  if (step === undefined) {
    return undefined;
  }
  const task = tasks.find(({ id }) => id === step.task);
  return task === undefined ? stepTitle(step.task, null) : stepName(task);
};
