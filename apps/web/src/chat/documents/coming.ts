import type {
  ChatMessage,
  ChatPartial,
  ChatWriting,
} from "@grasp-os/shared/chat";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { linesOf } from "@grasp-os/shared/slides";

// A document the agent is writing, before there is one: its words as they
// come, only to be seen (cards/document-coming.tsx). What it is once its call
// is done is written.ts's.

type Reply = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

/**
 * The documents an answer that goes on is writing: those of the response
 * that streams in, and then, until each has its result, those of the one
 * just stored, so none is gone for a moment before its card is there.
 */
export const comingIn = ({
  live,
  partial,
  replies,
  results,
}: {
  live: boolean;
  partial: ChatPartial | null;
  replies: readonly Pick<Reply, "id" | "documents">[];
  results: readonly Pick<Result, "id" | "callId">[];
}): readonly ChatWriting[] => {
  if (!live || partial !== null) {
    return partial?.documents ?? [];
  }
  const { id: last = 0, documents = [] } = replies.at(-1) ?? {};
  return documents.flatMap((document) =>
    isChatSheet(document) ||
    results.some(({ id, callId }) => id > last && callId === document.callId)
      ? []
      : [document]
  );
};

/** A part is at least this long: more than the place its end is shown in holds. */
const partLength = 1200;

/** A line that begins a block of its own after an empty one, whatever comes behind its first character: never a list's or a fence's. */
const begins = /^[^\s\d*+\-`~]/u;

/**
 * `markdown` in parts, each whole blocks, so that only the last is read and
 * drawn again as more comes, however long the document is. Where a part
 * begins never changes once it has begun.
 */
export const partsOf = (markdown: string): string[] => {
  const parts: string[] = [];
  let part: string | undefined;
  let empty = false;
  for (const { line, plain } of linesOf(markdown)) {
    if (part === undefined) {
      part = line;
    } else if (
      plain &&
      empty &&
      part.length >= partLength &&
      begins.test(line)
    ) {
      parts.push(part);
      part = line;
    } else {
      part += `\n${line}`;
    }
    empty = plain && line.trim() === "";
  }
  return [...parts, part ?? ""];
};
