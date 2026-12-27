import type { AnyBinding, WorkflowBinding } from "../bindings/binding-types.ts";
import type { EventDataOf, WorkflowEventReference } from "./workflow-events.ts";

/**
 * What an App's bindings give its functions, as one union: each binding
 * its actions reach and each workflow it starts. Its pages' bindings
 * (files, links) and `people` aren't among them: every kind reads the
 * people the same way (`ctx.people`), which the host refuses to an App
 * that doesn't declare them. A binding grants nothing: an admin's
 * permission does.
 */
export type Binding = AnyBinding | AnyWorkflow;

/** The event references of the workflows among `Bindings`. */
type BoundEvent<Bindings extends Binding> = WorkflowEventReference<
  `workflows.${BoundWorkflow<Bindings>["alias"]}`,
  string,
  // oxlint-disable-next-line typescript/no-explicit-any -- the data is only read, by `EventDataOf`
  any
>;

/**
 * `ctx.sendEvent`: stages the event `event` (one of a workflow among
 * `Bindings`) for run `runId` of its workflow, with `data` as that event
 * declares it, never inferred from the call. It resolves once staged, and
 * rejects with the host's refusal, which the handler may catch.
 */
export type SendEvent<Bindings extends Binding> = <
  Event extends BoundEvent<Bindings>,
>(
  event: Event,
  options: {
    readonly runId: string;
    readonly data: NoInfer<EventDataOf<Event>>;
  }
) => Promise<void>;

/** Any workflow declaration, whatever its args. */
// oxlint-disable-next-line typescript/no-explicit-any -- the args are only read, by `WorkflowArgs`
type AnyWorkflow = WorkflowBinding<string, any>;

/** The workflows among `Bindings`. */
type BoundWorkflow<Bindings extends Binding> = Extract<Bindings, AnyWorkflow>;

/** The args a caller starts workflow `Workflow` with. */
type WorkflowArgs<Workflow> =
  Workflow extends WorkflowBinding<string, infer Args> ? Args : never;

/**
 * A workflow start the host admitted: durable from the moment it resolves,
 * whatever happens to the caller next. It doesn't wait for the run.
 */
export interface RunHandle {
  /**
   * The start's receipt: the same for every attempt of the same start (an
   * action called again under the same idempotency key).
   */
  readonly startId: string;
  /** The run executing it. */
  readonly runId: string;
  /** The version of the workflow it started: the one its alias binds. */
  readonly version: number;
}

/**
 * What a start of `Workflow` takes: its args, which may be left out where
 * the args schema takes none (its default, say).
 */
type StartArgs<Workflow> =
  undefined extends WorkflowArgs<Workflow>
    ? [args?: WorkflowArgs<Workflow>]
    : [args: WorkflowArgs<Workflow>];

/**
 * `ctx.workflows`: each workflow among `Bindings`, by its alias, started with its args,
 * answering `Started`.
 */
export type Workflows<Bindings extends Binding, Started> = {
  readonly [Workflow in BoundWorkflow<Bindings> as Workflow["alias"]]: {
    readonly start: (...args: StartArgs<Workflow>) => Promise<Started>;
  };
};
