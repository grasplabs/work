import type { CatalogSource } from "./connector-catalog.ts";
import type { Public } from "./teammates.ts";
import type { WorkflowRunStatus } from "./workflow-resources.ts";
import type { RunAiProviderWait } from "./workflows.ts";
// A workflow's diagram (platform specification 13.10 and 22.7): drawn
// only from a definition that passed the profile, never a second model of
// it. Every declared path is in it, each task by its stable ID; showing it
// runs nothing. What a run did is laid over it from the run's own journal
// (`WorkflowRunTrace`), never guessed from the diagram.

/**
 * The app a `call` step acts in, as far as the person reading the diagram
 * may know it: a connection's catalog entry (its source and ID, never the
 * connection, its account or who approved it), once an admin approved
 * the connection that serves the step, while that connection is there;
 * an App's title, for someone who may open that App; or a Soul's name and
 * look, for a colleague of it.
 */
export type DiagramApp =
  | { kind: "connection"; source: CatalogSource; id: string }
  | { kind: "app"; title: string }
  | ({ kind: "teammate" } & Pick<
      Public,
      "teammateId" | "name" | "hue" | "shape" | "variant"
    >);

/** One task, as declared, with the scopes it holds. */
export interface DiagramTask {
  /** Its stable ID. */
  id: string;
  /** JSON Pointer to it in the definition. */
  pointer: string;
  /** Its step type (`call`, `generate`, `decide`, `waitForEvent`, `wait`, `forEach`, `repeat`, `if`, `try`, `raise`, `end`, `value`). */
  kind: string;
  /** Its `title`, if any: display text only. */
  label: string | null;
  /**
   * What it does, as literal source says it: the connection and action,
   * the error code raised, the event permission. Null when the
   * source says it through an expression or doesn't say.
   */
  detail: string | null;
  /** Whether an `if` decides at run time whether it runs. */
  guarded: boolean;
  /** The app a `call` step acts in, where it is known ({@link DiagramApp}); null otherwise. */
  app: DiagramApp | null;
  /** What of Grasp's own a `call` step reaches instead of an app: the Brain, the run's files, or a Soul. Absent on any other step. */
  builtin?: "brain" | "files" | "teammate";
  scopes: DiagramScope[];
}

/**
 * A list of steps a step holds: an `if`'s `then` and `else`, a `try`'s
 * `try` and its catch's steps, a loop's steps on each iteration (`each`).
 */
export interface DiagramScope {
  kind: "then" | "else" | "try" | "catch" | "each";
  /** The name of the path an `if`'s `then` is (its `case`), a loop's local variable. */
  name: string | null;
  /** Whether a case's `when`, or a loop's `while`, decides at run time. */
  guarded: boolean;
  tasks: DiagramTask[];
}

export interface WorkflowDiagram {
  tasks: DiagramTask[];
}

/** Where a run stands at one task, as its journal records the task's steps. */
export type TraceState = "reached" | "running" | "waiting" | "failed";

/**
 * One durable step of a task, as the run's journal records it, in the
 * order the run reached it: what a run's step detail shows. Metadata only,
 * as the rest of a trace: no value the step read or made, and a failure
 * only by a code the platform defines (any other reads
 * `workflow.step_failed`), never its message.
 */
export interface TraceStep {
  /** Its place in the run, never another step's: tells two steps apart. */
  ordinal: number;
  /** The task it is a step of, by ID. */
  task: string;
  /**
   * The loop item it ran in, as its step's name places it
   * (`<for>.<index>`, nested loops joined by `/`); null outside a loop.
   */
  item: string | null;
  state: TraceState;
  /**
   * How many attempts it made, as far as the journal tells: a try's
   * retries of it included, each an attempt more of the same step.
   */
  attempts: number;
  /** When the journal first recorded it. */
  startedAt: string;
  /** When it completed or failed for good; null while it hasn't. */
  endedAt: string | null;
  /** Why it failed for good, once it did. */
  errorCode: string | null;
}

/**
 * What a run did, laid over its own version's diagram: each task its
 * journal reached, by ID, and how that stands. Only what the engine
 * journaled, as metadata: never a value the run read or made, and never
 * which way a decision went beyond the tasks it then reached. A task
 * whose `if` was false still reaches its step, which says so only by
 * what follows.
 */
export interface WorkflowRunTrace {
  runId: string;
  version: number;
  status: WorkflowRunStatus;
  /** The diagram of the run's own version, as it was published. */
  diagram: WorkflowDiagram;
  tasks: { task: string; state: TraceState; attempts: number }[];
  /** Each of its tasks' steps, in the order the run reached them. */
  steps: TraceStep[];
  /**
   * True when its journal holds more than one trace reads: what it shows
   * is the first part of the run.
   */
  truncated: boolean;
  /**
   * The run's retention is over, or its
   * details were swept: nothing of what it reached is shown.
   */
  detailsRemoved: boolean;
  /**
   * While it runs, a step of it waiting for its AI provider (as the run
   * says it, `WorkflowResourceRun.aiProvider`): so what follows its trace
   * sees a wait begin and end, which its status, still running, doesn't.
   */
  aiProvider?: RunAiProviderWait;
}

/**
 * What a test run of a draft's checkpoint did, step by step: its steps
 * name tasks of the checkpoint it ran (`WorkflowCandidateRun`), whose
 * diagram the draft shows.
 */
export interface WorkflowCandidateTrace {
  runId: string;
  draftRevision: number;
  status: WorkflowRunStatus;
  steps: TraceStep[];
  /** True when its journal holds more than one trace reads. */
  truncated: boolean;
}
