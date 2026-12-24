import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import {
  teammateDraftAnswerSchema,
  teammateDraftRequestSchema,
  teammateErrors,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { z } from "zod";

import { signInConfig } from "../auth/config.ts";
import { memberOf } from "../auth/identity.ts";
import { teammateObject } from "../durable-objects.ts";
import { live } from "../teammate-access.ts";
import { requireRunStands } from "./resource-authority.ts";
import type { CallingRun } from "./resource-authority.ts";
import type { Effect, TeammateCall } from "./resource-calls.ts";

// A run of an independent workflow asking a Soul for a draft:
// `ctx.teammates.<alias>.draft(args)` in its code, a `grasp.teammate` call to
// its host (resource-calls.ts, `makeCall`). It gives the Soul work as a
// colleague does on its page, through its own object's `assign`
// (teammate.ts), as the person the run acts for.
//
// Threat model of this step's own, and how each is closed:
//
// - Work its person may not give. Any colleague may give any Soul work, so
//   there is no grant to ask for: the run's person must be one, now
//   (`workflow.teammate_no_person`: never a guest, nor Grasp's staff), decided
//   before anything of the Soul is read.
// - A workflow handing what one person may read to another: an editor's own
//   Soul, given a colleague's mail. The Soul's owner and backup read the
//   request, so each must be able to read the workflow's sources, its
//   connections and the Brain's teams (`mayReadWorkflowData`), decided by
//   `assign` on the Soul as it writes (`workflow.teammate_may_not_read`),
//   and again for whoever opens, lists or counts the draft: another owner or
//   backup, or a source narrowed since, hides it (`workflowsShown` in
//   teammate-access.ts). Not covered, as for a run's own page: what
//   somebody typed to start it, and rows of an App its role narrows. What
//   the Soul wrote never comes back to the run.
// - Words an editor or an outsider wrote, read as the person's own. The
//   request keeps the workflow and the run, and its card says a workflow
//   asked on the person's behalf, to everybody who sees it.
// - Runs that fill a desk. Each draft counts as one of the run's model calls
//   (`sending`: sealed-run.ts), unless the ask was refused (`tookNothing`);
//   each trigger starts at most
//   `triggeredRunsPerHour` runs an hour (runs.ts), and the Soul's owner can
//   pause it, which stops the next draft at once.
// - A draft asked for twice. The effect's key, the same in every attempt and
//   replay of a step, keys the request: `assign` answers the draft it made
//   for it, whatever became of that draft or of what the Soul takes since. A
//   call that ran out of time, or failed with no code of ours, may have made
//   one, so no catch goes on past it (resource-errors.ts).
// - A Soul deleted since the workflow was published: its object isn't asked,
//   so none is made for it.

/** What a call says of its arguments that don't fit, by field, never a value. */
const requireRequest = (call: TeammateCall) =>
  workflowResourceErrors.parse(
    "workflow.call_invalid",
    z.strictObject({ arguments: teammateDraftRequestSchema }),
    { arguments: call.arguments }
  ).arguments;

/** What a call takes, as JSON Schema: what a step of one still lacks is read off it. */
export const teammateDraftInput = z.toJSONSchema(teammateDraftRequestSchema, {
  io: "input",
});

/** Whether a step's `args` write out a `to` that is no address: known before any run. */
export const writesToNoAddress = (args: unknown): boolean =>
  isRecord(args) &&
  typeof args.to === "string" &&
  !teammateDraftRequestSchema.shape.to.safeParse(args.to).success;

const unavailable = () =>
  workflowResourceErrors.create("workflow.teammate_unavailable");

/**
 * What the run is told of `error`, a refusal by the Soul, in a run's words:
 * that it isn't there to ask, that nobody can write to this address (one of
 * Grasp's own, one of somebody who left), or to try again, as something
 * changed while it was asked. Any other (it is paused, it may not write
 * outside, a customer's data was removed) as it is.
 */
const toldOf = (error: unknown): unknown => {
  const code = teammateErrors.codeOf(error);
  if (code === "teammate.not_found") {
    return unavailable();
  }
  if (code === "teammate.conflict") {
    return teammateErrors.create("teammate.unavailable");
  }
  return code === "teammate.forbidden" ||
    code === "teammate.invalid" ||
    code === "teammate.address_refused"
    ? workflowResourceErrors.create("workflow.call_invalid", {
        issues: ["arguments.to: A Soul can't write to this address."],
      })
    : error;
};

/**
 * Whether `error` says that nothing was made: a refusal of the Soul's or the
 * workflow's own. Out of time, or failed in any other way, a draft may stand.
 */
export const tookNothing = (error: unknown): boolean =>
  teammateErrors.codeOf(error) !== undefined ||
  workflowResourceErrors.codeOf(error) !== undefined;

/**
 * What a test run's call answers: `answer`, its step's sample, held to what a
 * real call answers, its arguments to what one takes. No Soul is asked.
 */
export const candidateTeammateAnswer = (
  call: TeammateCall,
  answer: Json
): Json => {
  requireRequest(call);
  return workflowResourceErrors.parse(
    "workflow.call_invalid",
    z.strictObject({ output: teammateDraftAnswerSchema }),
    { output: answer }
  ).output;
};

/** Asks the Soul `call` names for a draft, as the effect `effect` of `run`: see the header. */
export const callTeammate = async (
  env: Env,
  run: CallingRun,
  call: TeammateCall,
  effect: Pick<Effect, "key" | "requireHolds" | "sending">
): Promise<{ id: string; url: string }> => {
  const request = requireRequest(call);
  const teammateId = teammateIdSchema.parse(call.teammate);
  await requireRunStands(env, run);
  const [member, person] = await Promise.all([
    memberOf(env, run.principal),
    env.DB.prepare("select email from users where id=?")
      .bind(run.principal)
      .first<{ email: string }>(),
  ]);
  if (member === undefined || member.staff || person === null) {
    throw workflowResourceErrors.create("workflow.teammate_no_person");
  }
  const origin = signInConfig(env)?.origin;
  if (origin === undefined) {
    throw new Error("This deployment has no address of its own");
  }
  const by = { userId: run.principal, email: person.email, staff: false };
  let id: string | null;
  try {
    // Before its object is asked: none is made for one that is gone.
    await live(env, by.userId, { teammateId });
    effect.requireHolds();
    effect.sending?.();
    ({ draftId: id } = await teammateObject(env, teammateId).assign(
      by,
      {
        teammateId,
        ...request,
        files: [],
        suggestTimes: false,
        key: effect.key,
      },
      { workflow: run.workflowId, run: run.runId }
    ));
  } catch (error) {
    throw toldOf(error);
  }
  if (id === null) {
    throw unavailable();
  }
  const page = new URL("/teammates", origin);
  page.searchParams.set("item", teammateId);
  page.searchParams.set("draft", id);
  return { id, url: page.href };
};
