import { declaredBinding } from "@grasp-os/runtime/host";
import type { FunctionManifest } from "@grasp-os/runtime/host";
import type { RunHandle } from "@grasp-os/runtime/server";
import { fileErrors } from "@grasp-os/shared/app-files";
import { connectErrors } from "@grasp-os/shared/connect";
import { internalErrors } from "@grasp-os/shared/errors";
import { functionArgsMaxBytes } from "@grasp-os/shared/function-limits";
import { jsonOf, functionErrors } from "@grasp-os/shared/functions";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { runFileErrors } from "@grasp-os/shared/run-files";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";

import { argumentIssues } from "./contract-values.ts";
import { hostError } from "./failures.ts";
import { admit, requireGoing, unboundRefusal } from "./gates.ts";
import type { Run } from "./invocation.ts";
import { bytesOf, isJsonArray } from "./json-values.ts";
import { refusingUse, sealedName, undeclaredUse } from "./refused-uses.ts";

// What a function sets going outside the App (host.ts): workflows it
// starts, events it sends their runs, people it tells.

/**
 * The start of workflow `alias` that `fn` asks for with `method`
 * and `args`, if it is an action or a mutation and the App declares a
 * workflow under the alias: its alias and its input, as the declaration
 * normalizes it, within the function input limit. `permission.not_allowed`
 * for anything else, `contract.invalid_args` for input the declaration
 * doesn't take.
 */
export const workflowStart = (
  run: Run,
  fn: FunctionManifest,
  request: { alias: unknown; method: unknown; args: unknown }
): { alias: string; input: Json } => {
  const { alias, method } = request;
  // A start is a change, never a read: a query starts nothing.
  const declaration =
    fn.kind === "query"
      ? undefined
      : declaredBinding(run.app.manifest, alias, "workflows");
  const args = jsonOf(request.args);
  const workflowName =
    declaration === undefined
      ? sealedName(run.app.manifest.bindings, alias)
      : declaration.alias;
  if (declaration === undefined) {
    throw refusingUse(functionErrors.create("permission.not_allowed"), {
      use: { kind: "workflow", name: workflowName },
      reason: "use_undeclared",
    });
  }
  if (
    method !== "start" ||
    args === undefined ||
    !isJsonArray(args) ||
    args.length > 1
  ) {
    throw refusingUse(functionErrors.create("permission.not_allowed"), {
      use: { kind: "workflow", name: workflowName },
      reason: "request_not_allowed",
    });
  }
  // No argument is no input, which JSON can't carry: the declared schema
  // decides it, its default included.
  const given = args.length === 0 ? undefined : args[0];
  if (given !== undefined && bytesOf(given) > functionArgsMaxBytes) {
    throw functionErrors.create("contract.input_too_large", {
      maxBytes: functionArgsMaxBytes,
    });
  }
  const schema = run.compiled.workflowArgs.get(declaration.alias);
  if (schema === undefined) {
    throw new Error("A declared workflow's args schema wasn't built");
  }
  const checked = schema["~standard"].validate(given);
  if ("then" in checked) {
    throw new Error("A workflow's args schema validated asynchronously");
  }
  if (checked.issues !== undefined) {
    throw functionErrors.create("contract.invalid_args", {
      issues: argumentIssues(checked.issues),
    });
  }
  const input = jsonOf(checked.value);
  if (input === undefined) {
    throw new Error("A validated value isn't JSON");
  }
  return { alias: declaration.alias, input };
};

/**
 * What a start's refusal becomes for App code, from an allow-list: the
 * workflow or its binding unavailable to the App, however (no binding,
 * no grant, a person who can't use the App now, a version gone, an app of
 * its own that can't be reached) as
 * `permission.unavailable`, never saying which; input the bound version
 * doesn't take, or a file in it the start can't hand its run, as
 * `permission.invalid_args`; the person's live runs at
 * their limit as the retryable `permission.budget_busy`; anything else
 * `internal.unexpected`, its cause logged.
 */
const startFailure = (error: unknown, requestId: string): Error => {
  // Stopped as it was about to be admitted (`requireGoing`): said as such.
  const stopped = functionErrors.codeOf(error);
  if (
    error instanceof Error &&
    (stopped === "function.cancelled" ||
      stopped === "function.deadline_exceeded")
  ) {
    return hostError(error);
  }
  const code = workflowResourceErrors.codeOf(error);
  if (code === "workflow.start_invalid") {
    return hostError(functionErrors.create("permission.invalid_args"));
  }
  if (code === "workflow.run_limit") {
    return hostError(functionErrors.create("permission.budget_busy"));
  }
  if (code === "workflow.start_conflict") {
    return hostError(functionErrors.create("permission.idempotency_conflict"));
  }
  // A file of the input it can't hand its run (GRA-976): one the person
  // can't read now, or past a run's limits. Never which, nor whether the
  // file exists.
  if (
    fileErrors.codeOf(error) !== undefined ||
    runFileErrors.codeOf(error) !== undefined
  ) {
    return hostError(functionErrors.create("permission.invalid_args"));
  }
  if (
    code !== undefined ||
    connectErrors.codeOf(error) === "connect.server_unavailable"
  ) {
    return hostError(functionErrors.create("permission.unavailable"));
  }
  log.error("function.workflow_start_failed", {
    requestId,
    ...errorFields(error),
  });
  return hostError(internalErrors.create("internal.unexpected", { requestId }));
};

/**
 * An action's start of one of the App's workflows (`workflowStart`), under
 * `key` (derived from the action's call key and its place among its starts),
 * through core's `WorkflowStarts` for the invocation, after the one gate
 * (`admit`): its handle once admitted. `permission.unavailable` where core
 * starts no workflow for the call.
 */
export const startCall = async (
  run: Run,
  fn: FunctionManifest,
  request: { alias: unknown; method: unknown; args: unknown },
  key: readonly string[],
  /** Runs the start itself as an effect under way (`runAction`). */
  sending: <Answer>(work: () => Promise<Answer>) => Promise<Answer>
): Promise<Json> => {
  const { alias, input } = workflowStart(run, fn, request);
  await admit(run.invocation);
  const starts = run.invocation.workflows;
  if (starts === undefined) {
    throw unboundRefusal(run.invocation);
  }
  requireGoing(run);
  let handle: RunHandle;
  try {
    handle = await sending(
      async () =>
        // Asked again just before it is admitted.
        await starts.start(alias, input, key.join(":"), () => {
          requireGoing(run);
        })
    );
  } catch (error) {
    throw startFailure(error, run.invocation.requestId);
  }
  return {
    startId: handle.startId,
    runId: handle.runId,
    version: handle.version,
  };
};

/**
 * The person or team and the notification a send to people asks for
 * (`[to, notification]`, the runner's `ctx.notifyPeople`), or
 * `permission.not_allowed` for any other request of `peopleAlias`.
 */
export const peopleArgs = (method: unknown, args: unknown): [Json, Json] => {
  const asked = jsonOf(args);
  if (
    method !== "notify" ||
    asked === undefined ||
    !isJsonArray(asked) ||
    asked.length !== 2
  ) {
    throw functionErrors.create("permission.not_allowed");
  }
  const [to = null, notification = null] = asked;
  return [to, notification];
};

/**
 * An action's send to people, under `key` (derived from the action's call
 * key and its place among its sends), through core's `PeopleNotifications`
 * for the invocation, after the one gate (`admit`): how many were told.
 * `permission.unavailable` where core tells nobody for the call.
 */
export const notifyPeopleCall = async (
  run: Run,
  request: { method: unknown; args: unknown },
  key: readonly string[],
  /** Runs the send itself as an effect under way (`runAction`). */
  sending: <Answer>(work: () => Promise<Answer>) => Promise<Answer>
): Promise<Json> => {
  const [to, notification] = peopleArgs(request.method, request.args);
  await admit(run.invocation);
  const { notifyPeople: people } = run.invocation;
  if (people === undefined) {
    throw unboundRefusal(run.invocation);
  }
  requireGoing(run);
  const receipt = await sending(
    async () => await people.send(to, notification, key.join(":"))
  );
  return { delivered: receipt.delivered };
};

/**
 * The event `fn`, a mutation, sends under workflow
 * `alias` with `args` (`[event, runId, data]`, the runner's
 * `ctx.sendEvent` with the alias of the event its generated reference
 * names), if the App declares the workflow: the event's alias (which
 * core resolves in the release it runs, and refuses unless that release
 * declares it), the run and the data. `permission.not_allowed` for
 * anything else.
 */
export const workflowEventSend = (
  run: Run,
  fn: FunctionManifest,
  request: { alias: unknown; args: unknown }
): { workflow: string; event: string; runId: Json; data: Json } => {
  const args = jsonOf(request.args);
  const declared =
    fn.kind === "mutation"
      ? declaredBinding(run.app.manifest, request.alias, "workflows")
      : undefined;
  const workflowName = sealedName(run.app.manifest.bindings, request.alias);
  if (declared === undefined) {
    // Named by what the alias is in the App: a connection's is no workflow.
    throw refusingUse(functionErrors.create("permission.not_allowed"), {
      use: undeclaredUse(run, request.alias),
      reason: "use_undeclared",
    });
  }
  const [eventAlias, runId, data] =
    args !== undefined && isJsonArray(args) ? args : [];
  if (
    args === undefined ||
    !isJsonArray(args) ||
    args.length !== 3 ||
    typeof eventAlias !== "string"
  ) {
    throw refusingUse(functionErrors.create("permission.not_allowed"), {
      use: { kind: "workflow", name: workflowName },
      reason: "request_not_allowed",
    });
  }
  return {
    workflow: declared.alias,
    event: eventAlias,
    runId: runId ?? null,
    data: data ?? null,
  };
};

/**
 * What a sent event's refusal becomes for App code: its own refusal
 * when core raised one of the function host's codes (an event its
 * release doesn't resolve, data its contract refuses), anything else
 * `internal.unexpected`, its cause logged.
 */
export const sendEventFailure = (error: unknown, requestId: string): Error => {
  if (error instanceof Error && functionErrors.codeOf(error) !== undefined) {
    return hostError(error);
  }
  log.error("function.workflow_send_event_failed", {
    requestId,
    ...errorFields(error),
  });
  return hostError(internalErrors.create("internal.unexpected", { requestId }));
};
