import type {
  ChatAsked,
  ChatAskItem,
  ChatMessage,
} from "@grasp-os/shared/chat";

import { formatList } from "../format.ts";

/** Whether a tool refused call `callId`: its result among `messages` failed (core's `refusedCallOf`). */
export const isRefused = (
  callId: string,
  messages: readonly ChatMessage[]
): boolean =>
  messages.some(
    (message) =>
      message.role === "result" && message.failed && message.callId === callId
  );

/** What `reply` asked the person: nothing when the tool refused the call. */
export const askedOf = (
  reply: ChatMessage | undefined,
  messages: readonly ChatMessage[]
): ChatAsked | undefined =>
  reply?.role !== "assistant" ||
  reply.asked === undefined ||
  isRefused(reply.asked.callId, messages)
    ? undefined
    : reply.asked;

/**
 * The questions waiting for the person's answers: those the chat's latest
 * reply asked (`askedOf`), while nothing runs and nothing was said since.
 */
export const pendingAsk = (
  messages: readonly ChatMessage[],
  running: boolean
): ChatAsked | undefined =>
  running
    ? undefined
    : askedOf(
        messages.findLast(({ role }) => role !== "result"),
        messages
      );

/**
 * What the person answered to one question: the options they picked, by
 * index, and their own words, while they chose to answer so (`own`).
 */
export interface AskAnswer {
  picked: readonly number[];
  own?: string;
}

export const unanswered: AskAnswer = { picked: [] };

/**
 * One answer as the person's message says it: what they picked, as the
 * options read, and their own words.
 */
const answerText = (item: ChatAskItem, { picked, own }: AskAnswer): string =>
  item.kind === "choice"
    ? formatList([
        ...picked.flatMap((index) => item.options[index]?.label ?? []),
        ...(own === undefined || own.trim() === "" ? [] : [own.trim()]),
      ])
    : (own?.trim() ?? "—");

/**
 * The answers as the person's message: the one answer alone to a single
 * question, which answers what was just asked; otherwise each numbered,
 * one a line, after the question it answers, quoted as they saw it, so
 * the message reads as it was meant wherever it is read again: a chat
 * opened later, its summary, their memory and the brain.
 */
export const answersText = (
  asked: ChatAsked,
  given: readonly AskAnswer[]
): string => {
  const [only] = asked.questions;
  if (asked.questions.length === 1 && only !== undefined) {
    return answerText(only, given[0] ?? unanswered);
  }
  return asked.questions
    .map(
      (item, index) =>
        `${index + 1}. ${item.kind === "choice" ? item.question : item.label} — ${answerText(item, given[index] ?? unanswered)}`
    )
    .join("\n");
};
