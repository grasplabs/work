import type { AnyBinding, ValueSchema } from "@grasp-os/runtime/app";
import { brainCatalog, isBrainOperation } from "@grasp-os/runtime/brain";
import {
  actionBinding,
  defaultBinding,
  readValueSchema,
} from "@grasp-os/runtime/host";
import type { FunctionManifest } from "@grasp-os/runtime/host";
import { appErrors } from "@grasp-os/shared/apps";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { internalErrors, isExpectedError } from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { functionArgsMaxBytes } from "@grasp-os/shared/function-limits";
import {
  effectErrors,
  jsonOf,
  functionErrors,
} from "@grasp-os/shared/functions";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { executionErrors } from "@grasp-os/shared/workflows";
import { z } from "zod";

import { schemaOfDescriptor, isNormalForm } from "./contract-values.ts";
import { hostError, trusted } from "./failures.ts";
import { admit, requireGoing, unboundRefusal } from "./gates.ts";
import type { Run } from "./invocation.ts";
import { bytesOf, isJsonArray } from "./json-values.ts";
import { refusingUse, sealedName, undeclaredUse } from "./refused-uses.ts";

// What an action asks of a resource bound to the App (host.ts): the request
// and the answer each held to the binding's contract, a failure to the
// refusals an App may see.

/** A model request. */
const modelRequestSchema = z.strictObject({
  prompt: z.string().min(1).max(100_000),
  instructions: z.string().max(20_000).optional(),
});

/** A request a resource's declaration doesn't allow. */
const notAllowed = () => functionErrors.create("permission.not_allowed");

/** An answer a resource's contract doesn't allow. */
const invalidResult = () =>
  functionErrors.create("contract.invalid_permission_result");

/**
 * Whether `method` with `args` is a `call` of one name `declares`, with an
 * object of arguments: a connection's action, a platform function.
 */
const isNamedCall = (
  method: unknown,
  args: readonly Json[],
  declares: (name: string) => boolean
): boolean => {
  const [name, callArgs] = args;
  return (
    method === "call" &&
    args.length === 2 &&
    typeof name === "string" &&
    declares(name) &&
    isRecord(callArgs)
  );
};

/**
 * Whether `declaration` allows Brain operation `method` with `args`: one
 * it declares, with one request. What the request holds is the recall's
 * own to check (brain/code-recall.ts), so an App's, a workflow's and a chat's
 * get the same answer to the same request.
 */
const allowsBrain = (
  declaration: Extract<AnyBinding, { "~binding": "brain" }>,
  method: unknown,
  args: readonly Json[]
): boolean =>
  declaration.operations.some((operation) => operation === method) &&
  args.length === 1;

/**
 * Whether `args` is an AI request: the request, and the descriptor of the
 * value its answer must be, when it asks for one, which must read as one
 * (`readValueSchema`, its bounds included).
 */
const isAiRequest = (args: readonly Json[]): boolean => {
  const [request, output] = args;
  if (
    args.length < 1 ||
    args.length > 2 ||
    !modelRequestSchema.safeParse(request).success
  ) {
    return false;
  }
  if (args.length === 1) {
    return true;
  }
  try {
    readValueSchema(output);
    return true;
  } catch {
    throw functionErrors.create("contract.invalid_args");
  }
};

/**
 * The request `method` with `args` makes of `declaration`, if the
 * declaration allows it: a connection one of its declared actions with an
 * object of arguments, the Brain one of its declared operations, the
 * model a prompt. `permission.not_allowed` otherwise.
 */
const allowedRequest = (
  declaration: AnyBinding,
  method: unknown,
  args: readonly Json[]
): void => {
  let allowed: boolean;
  if (declaration["~binding"] === "connectors") {
    const { actions } = declaration;
    allowed = isNamedCall(method, args, (name) => actions.includes(name));
  } else if (declaration["~binding"] === "brain") {
    allowed = allowsBrain(declaration, method, args);
  } else {
    allowed = method === "generate" && isAiRequest(args);
  }
  if (!allowed) {
    throw notAllowed();
  }
};

/** Whether `result` fits `schema` and is already in its normalized form. */
const isNormalized = (
  schema: ValueSchema<unknown, unknown>,
  result: Json
): boolean => {
  const checked = schema["~standard"].validate(result);
  return checked.issues === undefined && isNormalForm(checked.value, result);
};

/**
 * What a binding answered, if its contract allows it: the model's text,
 * or the value the request asked for; the Brain's hits or document. A
 * connection's answer is checked as JSON here; its action's own descriptor
 * comes with generated connector contracts.
 */
const checkedResourceResult = (
  declaration: AnyBinding,
  method: string,
  args: readonly Json[],
  result: Json
): Json => {
  let valid: boolean;
  if (declaration["~binding"] === "model") {
    // The output App code asked for, read for this request.
    const [, output] = args;
    valid =
      output === undefined
        ? typeof result === "string"
        : isNormalized(schemaOfDescriptor(output), result);
  } else if (declaration["~binding"] === "brain") {
    valid =
      isBrainOperation(method) &&
      brainCatalog[method].output.safeParse(result).success;
  } else {
    valid = true;
  }
  if (!valid) {
    throw invalidResult();
  }
  return result;
};

const busyDetailsSchema = z.object({
  retryAfterSeconds: z.int().positive().max(3600),
});

/** What a busy budget's refusal tells App code: when to ask again, if known. */
const busyDetails = (
  details: unknown
): { retryAfterSeconds: number } | undefined =>
  busyDetailsSchema.safeParse(details).data;

/** Which bound of a resource's a request reached, and when to ask again. */
const limitDetailsSchema = z.strictObject({
  limit: z.enum(["call", "minute", "day", "open"]),
  retryAfterSeconds: z.int().positive().max(60).optional(),
});

/** What a binding's adapter may refuse a request with, in the host's words. */
const adapterRefusals = [
  "permission.unavailable",
  "permission.not_allowed",
  "permission.awaiting_confirmation",
  "permission.item_not_found",
  "permission.invalid_args",
  "permission.declined",
  "permission.idempotency_conflict",
  "contract.invalid_permission_result",
] as const;

const isAdapterRefusal = (
  code: string | undefined
): code is (typeof adapterRefusals)[number] =>
  adapterRefusals.some((refusal) => refusal === code);

/**
 * Why an App's code may not write to the Brain (brain/app-write-gate.ts), and
 * the details each passes on: who called, the table, or what it reaches.
 */
const brainWriteRefusals = {
  "permission.brain_write_caller": z.strictObject({
    caller: z.enum(["agent", "code_mode", "workflow"]),
  }),
  "permission.brain_write_erased": z.undefined(),
  "permission.brain_write_not_user": z.undefined(),
  "permission.brain_write_table": z.strictObject({ table: z.string() }),
  "permission.brain_write_builders_table": z.strictObject({
    table: z.string(),
  }),
  "permission.brain_write_reach": z.strictObject({
    reach: z.enum(["connection", "team_brain", "app", "outside"]),
  }),
} as const;

/** Why the Brain refused a write's request, as it says (`issues`). */
const brainIssuesSchema = z.strictObject({
  issues: z.array(z.string()),
});

const isBrainWriteRefusal = (
  code: string | undefined
): code is keyof typeof brainWriteRefusals =>
  code !== undefined && Object.hasOwn(brainWriteRefusals, code);

/** What a refusal its code alone says becomes; undefined for any other. */
const plainRefusal = (code: string | undefined): CodedError | undefined => {
  if (code === "permission.denied") {
    return functionErrors.create("permission.unavailable");
  }
  // A workflow run's attempt let go of before the request left core
  // (`BindingCaller.requireHolds`): nothing was sent.
  if (code === "execution.stale_attempt") {
    return executionErrors.create("execution.stale_attempt");
  }
  // What a draft's preview never does, or has no sample data for
  // (apps/drafts/sample-resources.ts).
  if (code === "app.preview_side_effect" || code === "app.preview_no_sample") {
    return appErrors.create(code);
  }
  // What a binding's adapter, core's own code, says of a request it
  // refused or couldn't complete, each in the function host's own words.
  return isAdapterRefusal(code) ? functionErrors.create(code) : undefined;
};

/**
 * What a provider's failure becomes, from an allow-list: an outcome the
 * provider couldn't confirm (`effect.outcome_unknown`, connect's
 * `connect.outcome_unknown` included) as that, kept so nobody repeats the
 * effect under a fresh key; a binding whose grant was revoked
 * (`permission.denied`) as `permission.unavailable`; a refusal a binding's
 * adapter made in the host's words (an unavailable resource, a budget used
 * up, an effect held for its person, an item it doesn't have, arguments or
 * an answer its contract doesn't allow) as that; anything else
 * `internal.unexpected`, its cause logged. Never the provider's own code,
 * message or details (a connection's ID, the provider's status).
 */
const providerFailure = (error: unknown, requestId: string): Error => {
  const code = isExpectedError(error) ? error.code : undefined;
  if (code === "effect.outcome_unknown" || code === "connect.outcome_unknown") {
    return hostError(effectErrors.create("effect.outcome_unknown"));
  }
  const refusal = plainRefusal(code);
  if (refusal !== undefined) {
    return hostError(refusal);
  }
  // Why its code may not write to the Brain, with what names it.
  if (isBrainWriteRefusal(code)) {
    const details = brainWriteRefusals[code].safeParse(
      isExpectedError(error) ? error.details : undefined
    );
    return hostError(
      functionErrors.create(
        code,
        details.success && details.data !== undefined ? details.data : undefined
      )
    );
  }
  // A memory the Brain refused for what its code asked (a credential in an
  // identifier, or in a name an entity is found by: brain/app-writes.ts),
  // saying why: the only detail
  // passed on, each issue naming a field, never its value. Any other
  // request it refuses comes as `permission.invalid_args`
  // (`inHostBrainWords`), or, saying no why, as unexpected (below).
  const why =
    code === "brain.request_invalid" && isExpectedError(error)
      ? brainIssuesSchema.safeParse(error.details)
      : undefined;
  if (why?.success === true) {
    return hostError(
      brainSourceErrors.create("brain.request_invalid", why.data)
    );
  }
  // Room held by runs under way, a provider's rate: worth trying again,
  // after the wait computed, the only detail passed on.
  if (code === "permission.budget_busy" || code === "permission.rate_limited") {
    return hostError(
      functionErrors.create(
        code,
        busyDetails(isExpectedError(error) ? error.details : undefined)
      )
    );
  }
  // A bound of the resource's reached: which one, and for a minute's, when
  // it starts again, the only details passed on.
  if (code === "permission.limit_reached") {
    return hostError(
      functionErrors.create(
        code,
        limitDetailsSchema.safeParse(
          isExpectedError(error) ? error.details : undefined
        ).data
      )
    );
  }
  log.error("function.permission_failed", {
    requestId,
    code,
    ...errorFields(error),
  });
  return hostError(internalErrors.create("internal.unexpected", { requestId }));
};

/**
 * The most bytes of a resource's answer to one request, as UTF-8 JSON:
 * what a workflow step may carry, not a public function's output. It
 * reaches App code, never the caller as it is: what the action returns is
 * held to the output limit (`checkedReturn`), so a larger answer must be
 * cut down or paginated first.
 */
const resourceResultMaxBytes = platformLimits.stepPayloadBytes;

/**
 * One request of a resource the App declares, as `alias` names it, from
 * an action: only a use its declaration allows (`allowedRequest`), its
 * arguments JSON within the function input limit, through the binding
 * core resolved for it, which must be of the declared kind and serve the
 * declared contract (refused otherwise, and without a binding:
 * `unboundRefusal`). Its answer is checked against the contract before App
 * code gets it. A provider's own failure reaches App code only as an expected
 * error the adapter raised (`effect.outcome_unknown` among them), never as
 * its message.
 */
export const resourceCall = async (
  run: Run,
  fn: FunctionManifest,
  request: { alias: unknown; method: unknown; args: unknown },
  key: readonly string[],
  /** Runs the request itself as an effect under way (`runAction`). */
  sending: <Answer>(work: () => Promise<Answer>) => Promise<Answer>
): Promise<Json> => {
  const { alias, method } = request;
  // Only an action reaches outside the App (its channel alone routes here,
  // checked again), and only through a permission the App declares for
  // it: never a workflow, a pages' permission or `people`; or, declaring
  // none under the Brain's alias, the Brain's reads (GRA-2218).
  const declared =
    fn.kind === "action" ? actionBinding(run.app.manifest, alias) : undefined;
  const byDefault =
    fn.kind === "action" && declared === undefined
      ? defaultBinding(run.app.manifest.bindings, alias)
      : undefined;
  const declaration = declared ?? byDefault;
  const resourceName = sealedName(run.app.manifest.bindings, alias);
  if (declaration === undefined) {
    throw refusingUse(functionErrors.create("permission.not_allowed"), {
      use: undeclaredUse(run, alias),
      reason: "use_undeclared",
    });
  }
  const notAllowedRequest = () =>
    refusingUse(functionErrors.create("permission.not_allowed"), {
      use: { kind: "permission", name: resourceName },
      reason: "request_not_allowed",
    });
  if (typeof method !== "string") {
    throw notAllowedRequest();
  }
  const args = jsonOf(request.args);
  if (args === undefined || !isJsonArray(args)) {
    throw notAllowedRequest();
  }
  if (bytesOf(args) > functionArgsMaxBytes) {
    throw functionErrors.create("contract.input_too_large", {
      maxBytes: functionArgsMaxBytes,
    });
  }
  try {
    allowedRequest(declaration, method, args);
  } catch (error) {
    // What its declaration doesn't allow; a declared operation's request
    // outside its contract is the arguments' fault, as it was.
    throw functionErrors.codeOf(error) === "permission.not_allowed"
      ? notAllowedRequest()
      : error;
  }
  // The one gate (`admit`): the same admission a mutation's commit runs,
  // so a request is made only while the caller may still act.
  await admit(run.invocation);
  // Core's own resolution: what it refuses with is the host's.
  const bound = await trusted(
    async () =>
      await run.invocation.resources?.(declaration, byDefault !== undefined)
  );
  const contract =
    declaration["~binding"] === "connectors" ? declaration.contract : null;
  if (
    bound === undefined ||
    bound.kind !== declaration["~binding"] ||
    bound.contract !== contract
  ) {
    throw unboundRefusal(run.invocation, "app.preview_no_sample");
  }
  requireGoing(run);
  const answered = await sending(async () => {
    try {
      return await bound.call(method, args, {
        requestId: run.invocation.requestId,
        deadline: run.invocation.deadline,
        idempotencyKey: key.join(":"),
      });
    } catch (error) {
      throw providerFailure(error, run.invocation.requestId);
    }
  });
  const result = jsonOf(answered);
  if (result === undefined || bytesOf(result) > resourceResultMaxBytes) {
    throw functionErrors.create("contract.invalid_permission_result");
  }
  return checkedResourceResult(declaration, method, args, result);
};
