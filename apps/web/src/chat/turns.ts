import type { ChatMessage, ChatPartial } from "@grasp-os/shared/chat";
import type { ChatCode, ChatToolCall } from "@grasp-os/shared/chat-tools";

// How long Grasp worked on each question, from what the thread already
// knows: when the question was asked, when each reply and step result
// came, and how long the model took to write each reply, as pi times it.
// A question and what answers it are a turn: the agent may answer in
// several replies, with code steps and their results between them, until
// the next question. A change its code held for the person ends the
// agent's work on it until they decide, and the reply that hears the
// decision joins the same question: waiting for the person is no work.

type Asked = Extract<ChatMessage, { role: "user" }>;
type Answer = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

/** A question and the replies to it, oldest first, with their steps' results. */
export interface Turn {
  asked: Asked;
  replies: Answer[];
  results: Result[];
}

/** The chat's turns, oldest first; anything before its first question is none. */
export const turnsOf = (messages: readonly ChatMessage[]): Turn[] => {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ asked: message, replies: [], results: [] });
    } else if (message.role === "assistant") {
      turns.at(-1)?.replies.push(message);
    } else if (message.role === "result") {
      turns.at(-1)?.results.push(message);
    }
  }
  return turns;
};

/** What a response did: its code steps and the calls of its tools. */
export type Stepped = Pick<ChatPartial, "code" | "tools">;

/** One step of an answer, in the order the response made it. */
type StepOf =
  | { kind: "tool"; call: ChatToolCall }
  | { kind: "code"; code: ChatCode };

/** A response's steps in the order it made them: the calls of its tools before each code step, then those after its last. */
export const stepsOf = (reply: Stepped): StepOf[] =>
  [...reply.code, undefined].flatMap((code, before) => [
    ...reply.tools
      .filter(({ codeBefore }) =>
        code === undefined ? codeBefore >= before : codeBefore === before
      )
      .map((call): StepOf => ({ kind: "tool", call })),
    ...(code === undefined ? [] : [{ kind: "code" as const, code }]),
  ]);

/**
 * How long Grasp worked on a turn, in milliseconds, from its question to
 * its last reply: each reply and step result counts from what came before
 * it, but a reply after the first counts no more than its model took to
 * write it (`durationMs`), so a wait before its request began, for the
 * person's decision on a change, isn't work. Undefined for a turn with no
 * reply, or one too short to say (under a tenth of a second).
 */
export const workedMs = ({
  asked,
  replies,
  results,
}: Turn): number | undefined => {
  const [first] = replies;
  if (first === undefined) {
    return undefined;
  }
  const said = [...replies, ...results].toSorted((a, b) => a.id - b.id);
  let ms = 0;
  let before = Date.parse(asked.at);
  for (const each of said) {
    const at = Date.parse(each.at);
    const since = at - before;
    ms +=
      each !== first &&
      each.role === "assistant" &&
      each.durationMs !== undefined
        ? Math.min(since, each.durationMs)
        : since;
    before = at;
    if (each === replies.at(-1)) {
      break;
    }
  }
  return Number.isFinite(ms) && ms >= 100 ? ms : undefined;
};

/**
 * How long Grasp worked on each question, in milliseconds, by the ID of
 * the question's first reply: the line over that reply says it. The
 * question it still works on counts up to its last reply kept, so its
 * line only ever grows: the same run going on after a change it held was
 * decided starts from what it worked before the wait.
 */
export const workedFor = (turns: readonly Turn[]): Map<number, number> => {
  const worked = new Map<number, number>();
  for (const turn of turns) {
    const [first] = turn.replies;
    const ms = workedMs(turn);
    if (first !== undefined && ms !== undefined) {
      worked.set(first.id, ms);
    }
  }
  return worked;
};
