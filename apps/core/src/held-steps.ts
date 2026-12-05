import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { AfterToolsDecision, Extension } from "@earendil-works/pi-durable";
import { connectErrors } from "@grasp-os/shared/connect";
import type { HeldOutcome as ConnectOutcome } from "@grasp-os/shared/connect";

import { heldCallOf, heldReadOf } from "./agent-connections.ts";
import type { AgentScope } from "./agent-scope.ts";
import type { HeldOutcome } from "./chat-held-calls.ts";
import { memberOf } from "./connections.ts";

// A script that made a change needing its person's OK ends with it, and
// so does its turn (`heldEndsTurn`): the call answered `pending` at once,
// and nothing after it in the script ran; the chat waits on one such
// change at a time (pending-write.ts), holding no process meanwhile,
// through any number of restarts and any wait. What becomes of it is its
// holder's alone: connect's, which takes a held action once, whoever
// decides it (the chat's card, the Inbox, a Teams card, its day's end),
// and keeps how it ended by its key. The chat hears what became of it
// once (chat-harness.ts `#react`): from what its holder answers
// (`connectionAnswer`), told to the agent as a note its next turn reads.

/** Most characters of a person's message a call declined by it quotes. */
const reasonMaxChars = 200;

/**
 * One held call's answer, as the step's result hands it to the model:
 * what it returned; why it failed, or that its outcome is unknown, with
 * what it said; or why it was not run.
 */
export type HeldAnswer =
  | { id: string; action: string; output: unknown }
  | { id: string; action: string; error: string; output: unknown }
  | { id: string; action: string; notRun: string };

/**
 * What became of the write the chat waits on, as the chat hears it: told
 * by its holder, with how it ended when it said (`told`; asked again, it
 * says nothing more); or declined there by the chat itself, as its person
 * stopped (`stop`), wrote instead (`words`), or lost a permission it rests
 * on (`revoked`).
 */
export type HeldEnding =
  | { by: "told"; outcome?: HeldOutcome }
  | { by: "stop" }
  | { by: "words"; text: string }
  | { by: "revoked" };

/** The answer of a call whose wait ended with its company's day. */
const expired = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  notRun:
    "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
});

/** The answer of a call its person declined by writing `text` instead. */
export const wroteInstead = (
  id: string,
  action: string,
  text: string
): HeldAnswer => ({
  id,
  action,
  notRun: `the person wrote instead: ${text.slice(0, reasonMaxChars)}`,
});

/** The answer of a call its person declined. */
const declined = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  notRun: "the person declined it",
});

/** What the step hands on of how connect ended the held call `id`. */
const answerOf = (
  id: string,
  action: string,
  outcome: Exclude<ConnectOutcome, { state: "waiting" }>,
  told: HeldOutcome | undefined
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
  // Declined: connect keeps one that ended with its day so too.
  return told === "expired" ? expired(id, action) : declined(id, action);
};

/**
 * Whether connect still holds the action `id` for `personId`, waiting;
 * `true` too while that can't be read.
 */
const stillHeld = async (
  env: Env,
  personId: string,
  id: string
): Promise<boolean> => {
  try {
    const decider = await memberOf(env, personId);
    return (
      decider === null ||
      (await env.CONNECT.pendingAction({ person: decider.person, id })) !== null
    );
  } catch {
    return true;
  }
};

/** What a held call's answer rests on, to keep as a direct call's is. */
export interface HeldKept {
  connectionId: string;
  action: string;
  /** The grant the read was allowed under (`HeldRead.read`). */
  read: string;
}

/**
 * How connect ended the held call `id` of the chat of `scope`, read by
 * its key (`heldReadOf`): its answer, and, for one that ran, what to keep
 * of it; `undefined` while it isn't decided, or is being carried out. A
 * call connect no longer knows ended without running. What connect `told`
 * the chat, if it did, says it when the read fails: told, connect decided
 * it; asked, a read that fails leaves the chat waiting while connect still
 * holds it, else says its outcome isn't known.
 */
export const connectionAnswer = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string,
  told: HeldOutcome | undefined
): Promise<{ answer: HeldAnswer; kept?: HeldKept } | undefined> => {
  try {
    const { outcome, connectionId, action, read } = await heldReadOf(
      env,
      scope,
      id
    );
    if (outcome.state === "waiting") {
      return undefined;
    }
    const answer = answerOf(id, action, outcome, told);
    return outcome.state === "done" || outcome.state === "failed"
      ? { answer, kept: { connectionId, action, read } }
      : { answer };
  } catch (error) {
    if (connectErrors.codeOf(error) === "connect.pending_not_found") {
      return {
        answer: {
          id,
          action: "",
          notRun:
            "it no longer waits and was not run: ask for it afresh if it is still wanted",
        },
      };
    }
    // Asked, and unread (its permission gone, say): decided all the same
    // once connect no longer holds it for its person, which it says.
    if (told === undefined && (await stillHeld(env, scope.personId, id))) {
      return undefined;
    }
    const action = await heldCallOf(env, scope, id).then(
      (held) => held.action,
      () => ""
    );
    if (told === "declined") {
      return { answer: declined(id, action) };
    }
    if (told === "expired") {
      return { answer: expired(id, action) };
    }
    // Taken by connect, and how it ended can't be read: it may have gone
    // out, so its outcome isn't known, never that it didn't run.
    return {
      answer: { id, action, error: "connect.outcome_unknown", output: null },
    };
  }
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
