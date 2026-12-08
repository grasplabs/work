import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import type { MessageStatus } from "@grasp-os/ui/components/message";

// What the chat's stream reports, in the words Damsko's chat parts take.
// Core streams a turn as its replies, their tool calls and code steps,
// and each step's result (`ChatMessage`, `ChatPartial`); Damsko's parts
// speak the AI SDK's vocabulary without depending on it: a Message's
// status, a step's, the box's. Every product
// state is mapped here, once, so the thread never decides it twice.

/** Where one answer of the agent's stands, as the thread knows it. */
export interface AnswerProgress {
  /** The agent works on it now. */
  live: boolean;
  /** It shows steps, words or a check already. */
  shows: boolean;
  /** How its last reply ended, once it did. */
  end: "done" | "cut_off" | "cancelled" | "failed" | undefined;
  /**
   * It failed for want of an AI provider: the answer offers to connect
   * one, which is no error.
   */
  providerMissing: boolean;
}

/**
 * An answer's Message status: thinking until something shows, streaming
 * while it is written, then how it ended. Cut off at the model's limit is
 * done (its words stand, a note says why they end); failed for want of a
 * provider is done too (the way to connect one stands under it).
 */
export const answerStatusOf = ({
  live,
  shows,
  end,
  providerMissing,
}: AnswerProgress): MessageStatus => {
  if (live) {
    return shows ? "streaming" : "thinking";
  }
  if (end === "failed") {
    return providerMissing ? "done" : "error";
  }
  return end === "cancelled" ? "stopped" : "done";
};

/**
 * Where one step of an answer (a tool call or a code step) stands:
 * `writing` while the model still writes its input, `running` once it
 * runs, then `done` or `failed`; `retried` for one that failed and a later
 * step of its turn recovered from (recovered.ts), which is no failure to
 * the person; `waiting` while what it does waits for the person's OK;
 * `stopped` for one the turn stopped before it finished; `refused` for a
 * call of a code step's code refused as expected (no permission, a run
 * that had ended), never a step of the answer's own.
 */
export type StepStatus =
  | "writing"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "retried"
  | "refused"
  | "stopped";

/**
 * How a change a step holds for the person stands, as its step says it:
 * waiting for them, being sent, or decided (`ChatHeldStep`).
 */
export type HeldStatus = Extract<StepStatus, "waiting" | "running" | "done">;

/** A step's status from its result and where its turn is. */
export const stepStatusOf = ({
  result,
  writing,
  running,
  recovered,
  held,
}: {
  /** Its result, once core sent one. */
  result: { failed: boolean } | undefined;
  /** The model still writes the reply the step is in. */
  writing: boolean;
  /** The agent works on the chat now. */
  running: boolean;
  /** It failed, and a later step of its turn recovered. */
  recovered: boolean;
  /**
   * While it holds a change for the person (`ChatHeldStep`), how that
   * stands as connect's record says: waiting for them, being sent, or
   * decided. Waiting or being sent, it stands so over its result.
   */
  held: HeldStatus | undefined;
}): StepStatus => {
  if (writing) {
    return "writing";
  }
  // Core keeps the step's result as it holds the change: it waits for the
  // person, or is being sent, whatever it returned, until it is decided.
  if (held === "waiting" || held === "running") {
    return held;
  }
  if (result !== undefined) {
    if (!result.failed) {
      return "done";
    }
    return recovered ? "retried" : "failed";
  }
  if (held !== undefined) {
    return held;
  }
  // Without a result once the agent stopped, it never finished.
  return running ? "running" : "stopped";
};

/** A finished step reads in the past tense: done, or failed and recovered. */
export const stepFinished = (status: StepStatus): boolean =>
  status === "done" || status === "retried";

/**
 * Grasp's answer in a chat while it hasn't ended: `working` on it, or
 * `waiting` on its person's decision on a change, which works on nothing.
 * A stop ends it either way.
 */
export type AnswerUnderWay = "working" | "waiting";

/**
 * Whether a change waits for the person's decision (`ChatHeldStep`): a
 * call of the step that holds it waits, not one already being sent.
 */
export const changeWaitsIn = (waits: ChatWaits | undefined): boolean => {
  const steps = waits === undefined ? undefined : waitingOf(waits, "step");
  return (
    steps !== undefined &&
    "found" in steps &&
    steps.found.some(({ calls }) =>
      calls.some(({ state }) => state === "waiting")
    )
  );
};

/**
 * The chat's answer while it hasn't ended, which its box offers Stop for
 * and a page it set up waits on: Grasp works on it (`running`), or its run
 * waits on the person's decision on a change (`changeWaitsIn`), waiting,
 * not working. A stop ends it either way, and the answer's end declines
 * the change; a message sent meanwhile queues.
 */
export const answerUnderWay = (view: {
  running: boolean;
  waits?: ChatWaits | undefined;
}): AnswerUnderWay | undefined => {
  if (view.running) {
    return "working";
  }
  return changeWaitsIn(view.waits) ? "waiting" : undefined;
};

/** Where the box to ask in stands, as Damsko's PromptInput takes it. */
export type PromptStatus = "ready" | "submitted" | "streaming" | "error";

/**
 * The box's status from the chat: `streaming` while Grasp answers and
 * nothing is typed, so Send is Stop; `submitted` while a question is on
 * its way to core and no answer runs yet, or none is typed; `error` once
 * the last question didn't go, its words kept; else `ready`, also while
 * Grasp answers with something typed, which Send sends for core to queue.
 * A stop on its way is still `streaming`: the answer runs until core says
 * it stopped.
 */
export const promptStatusOf = ({
  running,
  typed,
  busy,
  failed,
}: {
  /** Grasp answers in the chat now. */
  running: boolean;
  /** Something is typed in the box. */
  typed: boolean;
  /** A question or a stop is on its way to core. */
  busy: boolean;
  /** The last question didn't go. */
  failed: boolean;
}): PromptStatus => {
  if (running && !typed) {
    return "streaming";
  }
  if (busy) {
    return "submitted";
  }
  return failed ? "error" : "ready";
};
