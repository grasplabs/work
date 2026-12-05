import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { AfterToolsDecision, Extension } from "@earendil-works/pi-durable";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  HeldOutcome,
  PendingAction,
} from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { Identity } from "@grasp-os/shared/rpc";

import { declineIn, heldReadOf, keepHeldAnswer } from "./agent-connections.ts";
import { connectionRead } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { memberOf } from "./connections.ts";
import { confirmHeld } from "./pending-actions.ts";
import { ungrantedRead } from "./ungranted-reads.ts";

// A script that made a change needing its person's OK ends with it, and
// so does its turn (`heldEndsTurn`): the call answered `pending` at once,
// and nothing after it in the script ran; one such change waits per chat
// (chat-code-runs.ts `keepHeld`). The chat's object keeps it, and the
// decision as it comes, in one record (pending-write.ts), holding no
// process meanwhile, through any number of restarts and any wait. Once
// decided, the call runs if approved and is declined otherwise
// (`carryOutDecided`), and the chat's agent is told how it went, as a
// note its next turn reads.
//
// What holds wherever it stops:
// - Connect takes a held action once, and its key runs the call once: a
//   step cut off after the take runs again, finds the action taken, and
//   reads its stored answer by its key (`storedAnswer`), so nothing is
//   sent twice and nothing taken is dropped unanswered.
// - A call holds one decision: a second press, a second tab, or a
//   decision told twice is a duplicate, decided once.
// - Only the chat's own person decides: the chat's object takes a decision
//   only from its Workspace, which checks the chat is theirs, or from core
//   once connect decided it on their behalf (pending-actions.ts). The
//   decision runs the call with a capability core signs again for them
//   (`confirmHeld`), never one the agent's code can reach.

/**
 * How often a step reads the answer of a call connect is still carrying
 * out, and how long it first waits between reads, doubling after: about
 * half a minute in all, past which it says the call still waits.
 */
const outcomeReads = 7;
const outcomeWaitMs = 250;

/** Most characters of a person's message a call declined by it quotes. */
const reasonMaxChars = 200;

/**
 * A decision: run it with the input the person saw (`approve`), don't
 * (`decline`, with what they wrote instead when their message declined
 * it), or read how connect ended it (`settled`): decided outside the chat,
 * on a Teams card or in the Inbox; or ended there with its day
 * (`expired`), which connect keeps as declined.
 */
export interface HeldDecisionValue {
  decision: "approve" | "decline" | "settled" | "expired";
  inputHash?: string;
  reason?: string;
}

/** `message` as a decision, for a message that declined the step's call. */
export const declinedBy = (message: string): HeldDecisionValue => ({
  decision: "decline",
  reason: message.slice(0, reasonMaxChars),
});

/**
 * One held call's answer, as the step's result hands it to the model:
 * what it returned; why it failed, or that its outcome is unknown, with
 * what it said; or why it was not run.
 */
export type HeldAnswer =
  | { id: string; action: string; output: unknown }
  | { id: string; action: string; error: string; output: unknown }
  | { id: string; action: string; notRun: string };

/** Who decides a step's call, as core and connect know them. */
interface Decider {
  identity: Identity;
  person: ConnectionPerson;
}

/**
 * What the call of a step comes to: an answer, or a wait again, with why
 * when its confirmation was refused.
 */
type Carried = { answer: HeldAnswer } | { refused: string | null };

/** Why a call was refused, in core's words. */
const reasonOf = (error: unknown): string =>
  isExpectedError(error) ? error.code : "internal.unexpected";

/** What the step hands on of how connect ended the held call `id`. */
const answerOf = (
  id: string,
  action: string,
  outcome: HeldOutcome
): HeldAnswer => {
  if (outcome.state === "done") {
    return { id, action, output: JSON.parse(outcome.result.output) };
  }
  if (outcome.state === "failed") {
    return {
      id,
      action,
      error: outcome.reason,
      output: outcome.output === null ? null : JSON.parse(outcome.output),
    };
  }
  if (outcome.state === "unknown" || outcome.state === "resolved") {
    return { id, action, error: outcome.reason, output: null };
  }
  return {
    id,
    action,
    notRun:
      outcome.state === "declined"
        ? "the person declined it"
        : "it still waits for the person",
  };
};

/**
 * How connect ended the held call `id`, read by its key, with what it
 * answered kept as a direct call's is (`keepHeldAnswer`): the one way to
 * an answer once connect took the action, whoever took it.
 */
const storedAnswer = async (
  env: Env,
  scope: AgentScope,
  id: string,
  waitUntil: (work: Promise<unknown>) => void,
  /** Its action, where the step knows it: kept should the read fail. */
  known = ""
): Promise<HeldAnswer> => {
  try {
    let held = await heldReadOf(env, scope, id);
    // Taken, and still being carried out: by this step before a restart
    // cut it off, or by a press elsewhere. Read again as it ends.
    for (
      let read = 1;
      held.outcome.state === "waiting" && read < outcomeReads;
      read += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      await scheduler.wait(outcomeWaitMs * 2 ** (read - 1));
      // oxlint-disable-next-line no-await-in-loop -- see above
      held = await heldReadOf(env, scope, id);
    }
    const { outcome, connectionId, action, read } = held;
    // Taken, and no answer yet: whether it took effect isn't known, and
    // its key keeps it from being sent again.
    if (outcome.state === "waiting") {
      return { id, action, error: "connect.outcome_unknown", output: null };
    }
    if (outcome.state === "done" || outcome.state === "failed") {
      await keepHeldAnswer(
        env,
        scope,
        {
          connectionId,
          action,
          read,
          ...(outcome.state === "done" ? { result: outcome.result } : {}),
        },
        waitUntil
      );
    }
    return answerOf(id, action, outcome);
  } catch {
    // Taken by connect, and how it ended can't be read: it may have gone
    // out, so its outcome isn't known, never that it didn't run.
    return {
      id,
      action: known,
      error: "connect.outcome_unknown",
      output: null,
    };
  }
};

/** The answer of a call whose wait ended with its company's day. */
const expired = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  notRun:
    "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
});

/** What a call's grant is, as its answer's source names it. */
const readOf = (held: PendingAction): string =>
  held.permissionId === null
    ? ungrantedRead(held.connectionId)
    : connectionRead(held.connectionId, held.action, held.resource);

/**
 * Runs the held action `held` its person approved, with the input they
 * saw: its answer, or, refused before it ran while connect keeps it
 * waiting (its permission gone, its input changed, its provider out of
 * reach), why, to wait again.
 */
const approved = async (
  env: Env,
  scope: AgentScope,
  { identity, person }: Decider,
  held: PendingAction,
  inputHash: string,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => {
  try {
    const result = await confirmHeld(env, identity, held, {
      person,
      id: held.id,
      inputHash,
    });
    await keepHeldAnswer(
      env,
      scope,
      {
        connectionId: held.connectionId,
        action: held.action,
        read: readOf(held),
        input: JSON.parse(held.input),
        result,
      },
      waitUntil
    );
    return {
      answer: {
        id: held.id,
        action: held.action,
        output: JSON.parse(result.output),
      },
    };
  } catch (error) {
    const code = connectErrors.codeOf(error);
    // Taken already, or taken now and sent: connect keeps its answer.
    if (code === "connect.pending_not_found" || wasTaken(error)) {
      return {
        answer: await storedAnswer(env, scope, held.id, waitUntil, held.action),
      };
    }
    if (code === "connect.pending_expired") {
      return { answer: expired(held.id, held.action) };
    }
    const still = await env.CONNECT.pendingAction({ person, id: held.id });
    // No longer held: taken, here or elsewhere, or declined meanwhile, as
    // connect keeps it.
    return still === null
      ? {
          answer: await storedAnswer(
            env,
            scope,
            held.id,
            waitUntil,
            held.action
          ),
        }
      : { refused: reasonOf(error) };
  }
};

/**
 * Declines the held action `held` in connect, then answers `answer`; or,
 * when connect had it decided meanwhile (a press elsewhere took it, and
 * it may have run), as it ended there.
 */
const declined = async (
  env: Env,
  scope: AgentScope,
  person: ConnectionPerson,
  held: PendingAction,
  answer: HeldAnswer,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => ({
  answer: (await declineIn(env, person, held.id))
    ? answer
    : await storedAnswer(env, scope, held.id, waitUntil, held.action),
});

/**
 * Carries out the held call `id` of a step as its person decided it
 * (`decided`): its answer, or why it waits again.
 */
const carryOut = async (
  env: Env,
  scope: AgentScope,
  decider: Decider,
  id: string,
  { decision, inputHash, reason }: HeldDecisionValue,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => {
  const held = await env.CONNECT.pendingAction({
    person: decider.person,
    id,
  });
  // Ended with its day, as connect ended it as it was asked to run it
  // elsewhere (a Teams card, a page of the release before). Connect keeps
  // such a call as declined, which is never said as the person's choice;
  // one a press took meanwhile is as it ended.
  if (decision === "expired") {
    if (held !== null) {
      return await declined(
        env,
        scope,
        decider.person,
        held,
        expired(id, held.action),
        waitUntil
      );
    }
    const ended = await storedAnswer(env, scope, id, waitUntil);
    return { answer: "notRun" in ended ? expired(id, ended.action) : ended };
  }
  // Decided in connect already, here or anywhere: as it ended there.
  if (held === null) {
    return { answer: await storedAnswer(env, scope, id, waitUntil) };
  }
  if (decision === "approve") {
    return await approved(
      env,
      scope,
      decider,
      held,
      inputHash ?? "",
      waitUntil
    );
  }
  if (decision === "settled") {
    // Told decided while connect still holds it: it waits on.
    return { refused: null };
  }
  return await declined(
    env,
    scope,
    decider.person,
    held,
    {
      id,
      action: held.action,
      notRun:
        reason === undefined
          ? "the person declined it"
          : `the person wrote instead: ${reason}`,
    },
    waitUntil
  );
};

/**
 * Carries out the held call `id` of a step as `decided`: its answer, or
 * why it waits again, its confirmation refused. `scope.runId` is the run
 * the answer is kept with. A person no longer a member decides nothing:
 * the call is not run.
 */
export const carryOutDecided = async (
  env: Env,
  scope: AgentScope,
  id: string,
  decided: HeldDecisionValue,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => {
  const decider = await memberOf(env, scope.personId);
  if (decider === null) {
    return { answer: { id, action: "", notRun: "permission.person_inactive" } };
  }
  return await carryOut(env, scope, decider, id, decided, waitUntil);
};

/**
 * The task that ends a turn's run after the round in which its code held
 * a change for its person: pi ends a run after a round only when every
 * call of it asked to, or an `afterTools` task did, whatever else the
 * round called.
 */
const HeldEndsRun = defineTask<null, { phase: "end" }, AfterToolsDecision>({
  name: "grasp.held-ends-run",
  version: 1,
  initial: () => ({ phase: "end" }),
  phases: {
    end: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true } },
        }),
        context
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    );
  },
});

/** What the model reads of a call refused after a change that waits. */
const heldRefusal =
  "Not run: a change this turn made waits for the person's OK, so the turn ends here.";

/**
 * Ends the turn's run once its code held a write for its person that
 * still stands (`holds`, read from the write's record as each call asks):
 * no call of the model's runs after it, in the same round or later, and
 * the round that held it is its last, unless the turn goes on to answer
 * what its person wrote instead (`endsHere`). A script's own calls after
 * it are refused by its run (chat-code-runs.ts `keepHeld`).
 */
export const heldEndsTurn = (turn: {
  holds: () => boolean;
  endsHere: () => Promise<boolean>;
}): Extension =>
  defineExtension({
    name: "grasp.held-ends-turn",
    tasks: [HeldEndsRun],
    hooks: [
      hook(ToolTask, {
        beforeTool: (call) =>
          call.parent === undefined && turn.holds()
            ? { block: heldRefusal }
            : undefined,
      }),
      hook(GenerationTask, {
        afterTools: async () =>
          (await turn.endsHere())
            ? { tasks: [hookTask(HeldEndsRun, null)] }
            : undefined,
      }),
    ],
  });
