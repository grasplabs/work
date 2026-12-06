import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { AfterToolsDecision, Extension } from "@earendil-works/pi-durable";
import type { ChatHeldStep } from "@grasp-os/shared/chat";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  HeldOutcome as ConnectOutcome,
  HeldCall,
} from "@grasp-os/shared/connect";

import { heldCallOf, heldReadOf } from "./agent-connections.ts";
import type { HeldRead } from "./agent-connections.ts";
import type { AgentScope } from "./agent-scope.ts";
import type { HeldOutcome } from "./chat-held-calls.ts";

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

/**
 * The answer of a call its person declined; or, `skipped`, one declined
 * unrun as an earlier change on its chat app card didn't work.
 */
const declined = (id: string, action: string, skipped = false): HeldAnswer => ({
  id,
  action,
  notRun: skipped
    ? "not run: an earlier change on its card didn't work"
    : "the person declined it",
});

/**
 * The answer of a call whose outcome isn't known: it may have gone out,
 * so never that it didn't run, which would invite sending it again.
 */
const unknownAnswer = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  error: "connect.outcome_unknown",
  output: null,
});

/** What the step hands on of how connect ended the held call `id`. */
const answerOf = (
  id: string,
  action: string,
  outcome: Exclude<ConnectOutcome, { state: "waiting" | "sending" }>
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
  return outcome.state === "expired"
    ? expired(id, action)
    : declined(id, action);
};

/** What a held call's answer rests on, to keep as a direct call's is. */
export interface HeldKept {
  connectionId: string;
  action: string;
  /** The grant the read was allowed under (`HeldRead.read`). */
  read: string;
}

/** What connect told the chat of a held call, as the state it read. */
const toldState = (
  told: HeldOutcome | undefined
): HeldCall["state"] | undefined => {
  if (told === "declined" || told === "skipped") {
    return "declined";
  }
  if (told === "expired") {
    return told;
  }
  return told === undefined ? undefined : "unknown";
};

/** Whether `read` is how connect says a held call stands (`heldCallOf`). */
const isHeldCall = (read: unknown): read is HeldCall =>
  typeof read === "object" && read !== null && "state" in read;

/** Whether connect has no record of a held call at all, as `failure` says. */
const notFound = (failure: unknown): boolean =>
  connectErrors.codeOf(failure) === "connect.pending_not_found";

/**
 * What the chat hears of the held call `id` whose answer can't be read
 * now (`error`: its permission gone, connect out of reach): how connect
 * says it stands, which needs no capability (`heldCallOf`). Still waiting,
 * or being sent, it is asked again later (`undefined`). Ended, its answer
 * unread: declined or expired as connect says, else of unknown outcome.
 * Connect out of reach too: as connect `told` the chat, if it did, else
 * asked again later. Connect without any record of it: unknown.
 */
const unreadAnswer = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string,
  told: HeldOutcome | undefined,
  failure: unknown
): Promise<{ answer: HeldAnswer } | undefined> => {
  const held = notFound(failure)
    ? failure
    : await heldCallOf(env, scope, id).catch((error: unknown) => error);
  if (notFound(held)) {
    return { answer: unknownAnswer(id, "") };
  }
  const read = isHeldCall(held) ? held : undefined;
  const state = read?.state ?? toldState(told);
  const action = read?.action ?? "";
  if (state === undefined || state === "waiting" || state === "sending") {
    return undefined;
  }
  if (state === "declined") {
    return { answer: declined(id, action, told === "skipped") };
  }
  return {
    answer:
      state === "expired" ? expired(id, action) : unknownAnswer(id, action),
  };
};

/**
 * How the held call `id` of the chat of `scope` stands, as connect's one
 * record of it says now (`heldCallOf`, which needs no capability), with
 * what that record names it by and why one that failed did: what the
 * chat's pages draw its card from (`ChatHeldStep`), so a decided one says
 * what was decided on any page, a reload too. One connect has no record
 * of at all is of unknown outcome, never "not done", and named by nothing.
 */
export const heldStateOf = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string
): Promise<Omit<ChatHeldStep["calls"][number], "id">> => {
  let held: HeldCall;
  try {
    held = await heldCallOf(env, scope, id);
  } catch (error) {
    if (notFound(error)) {
      return { state: "unknown" };
    }
    throw error;
  }
  const { state, action, connectionId, connectionName, title, reason } = held;
  return {
    state,
    named: {
      action,
      connectionId,
      connectionName,
      ...(title === undefined ? {} : { title }),
    },
    ...(state === "failed" && reason !== undefined ? { reason } : {}),
  };
};

/**
 * How connect ended the held call `id` of the chat of `scope`, read by
 * its key (`heldReadOf`) from connect's one record of it: its answer,
 * and, for one that ran, what to keep of it; `undefined` while it waits
 * for its person or is being sent. A call connect has no record of at all
 * is of unknown outcome, never "not run". One whose answer can't be read
 * now is heard as `unreadAnswer` says.
 */
export const connectionAnswer = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string,
  told: HeldOutcome | undefined
): Promise<{ answer: HeldAnswer; kept?: HeldKept } | undefined> => {
  let read: HeldRead | undefined;
  try {
    read = await heldReadOf(env, scope, id);
  } catch (error) {
    return await unreadAnswer(env, scope, id, told, error);
  }
  if (read === undefined) {
    return undefined;
  }
  const { outcome, connectionId, action } = read;
  if (outcome.state === "waiting" || outcome.state === "sending") {
    return undefined;
  }
  const answer =
    outcome.state === "declined"
      ? declined(id, action, told === "skipped")
      : answerOf(id, action, outcome);
  // Only what the call itself answered rests on what it read.
  const answered =
    outcome.state === "done" ||
    (outcome.state === "failed" && outcome.output !== null);
  return answered
    ? { answer, kept: { connectionId, action, read: read.read } }
    : { answer };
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
 * the round that held it is its last, however soon it was decided. A
 * script's own calls after it are refused by its run (chat-code-runs.ts
 * `keepHeld`).
 */
export const heldEndsTurn = (turn: { holds: () => boolean }): Extension =>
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
        afterTools: () =>
          turn.holds() ? { tasks: [hookTask(HeldEndsRun, null)] } : undefined,
      }),
    ],
  });
