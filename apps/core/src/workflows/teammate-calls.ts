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
// its host (resource-calls.ts, `makeCall`). It gives the Soul work just as a
// colleague does on its page: through its own object's `assign`
// (teammate.ts), as the person the run acts for.
//
// Threat model, and how each is closed:
//
// - A workflow giving a Soul work its person may not. There is no grant to
//   ask for, as any colleague may give any Soul work: the run's person must
//   be one, now. The rule is `assign`'s own, which decides it as the draft
//   is made: an active member (never a guest, nor Grasp's staff, who have no
//   place in the company), a Soul that is there, whose owner still works
//   here and hasn't paused it, and an address outside the company only where
//   its owner lets it write outside. A run whose person can't is told so
//   (`workflow.teammate_no_person`), before anything of the Soul is read.
// - A start that no longer stands: the person out of the workflow, the
//   workflow deleted, a trigger switched off. Refused as any call of a run
//   is (`requireRunStands`).
// - A workflow somebody else may edit that uses my Soul. It gives them
//   nothing they lack: each of them may give that Soul work already, and the
//   draft names the person the run acts for as who asked. What the Soul
//   knows and wrote goes to its owner and backup alone: the run hears the
//   draft's ID and its page's address, which opens for whoever may open it
//   and nobody else.
// - Mail from outside that starts run after run and fills a desk. Each
//   trigger starts at most `triggeredRunsPerHour` runs an hour (runs.ts),
//   the Soul writes two drafts at a time, and its owner can pause it, which
//   stops the next call at once. There is no limit of this step's own.
// - Text of that mail steering what the Soul writes. The request is data to
//   the model that writes, never instructions beyond a colleague's
//   (teammate-writing.ts), and nothing is sent: the draft waits for the
//   Soul's owner or backup, who sees who asked, the request as it was given,
//   to whom it goes, whether that is outside the company, and what the Soul
//   went by.
// - A draft asked for twice. The effect's key, the same in every attempt of
//   a step and in every replay, keys the request: `assign` answers the draft
//   it made for it the first time, whatever became of it since.
// - Another Soul than the document's. Its ID is the sealed call's, never the
//   isolate's; one deleted since the workflow was published is there for
//   nobody (`workflow.teammate_unavailable`), and its object isn't asked, so
//   none is made for it.
// - What the run may no longer read leaving in the request: checked before
//   the call, as for any call that hands out (resource-calls.ts).
// - Evidence. The Soul's own event (`teammate.assigned`) names the person,
//   the workflow and the run; the run's receipts name the Soul, its key and
//   the outcome. None holds the address, the subject or the request.
// - A test run writing on a desk. It never comes here: it is answered with
//   its step's sample (`candidateTeammateAnswer`).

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

const unavailable = () =>
  workflowResourceErrors.create("workflow.teammate_unavailable");

/**
 * What the run is told of `error`, a refusal by the Soul: that it isn't there
 * to ask, or that it may not write to this address, in a run's words; any
 * other (it is paused, it may not write outside) as it is.
 */
const toldOf = (error: unknown): unknown => {
  const code = teammateErrors.codeOf(error);
  if (code === "teammate.not_found") {
    return unavailable();
  }
  return code === "teammate.forbidden" || code === "teammate.invalid"
    ? workflowResourceErrors.create("workflow.call_invalid", {
        issues: ["arguments.to: The Soul can't write to this address."],
      })
    : error;
};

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
  effect: Pick<Effect, "key" | "requireHolds">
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
  const origin = signInConfig(env)?.origin;
  if (
    member === undefined ||
    member.staff ||
    person === null ||
    origin === undefined
  ) {
    throw workflowResourceErrors.create("workflow.teammate_no_person");
  }
  const by = { userId: run.principal, email: person.email, staff: false };
  let id: string | null;
  try {
    const { generation } = await live(env, by.userId, { teammateId });
    effect.requireHolds();
    ({ draftId: id } = await teammateObject(env, teammateId).assign(
      by,
      {
        teammateId,
        generation,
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
