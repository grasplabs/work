import type { ChatView } from "./follow-chat.ts";

// Which turns of a chat repair what its page shows: those Fix with Grasp
// asked for in this tab (chat/composer/use-ask.ts, `"repair"`), known by the
// key each question went with. A page says that a problem is being fixed only
// while one of them runs, never because the chat answers something else, and
// never from a guess: a repair asked for elsewhere, or before the page
// loaded, shows as the problem it still is.

/** The keys of the questions that asked for a repair (`ChatQuestion.key`). */
const asked = new Set<string>();

/** The question with `key` asks for a repair. */
export const repairAsked = (key: string): void => {
  asked.add(key);
};

/**
 * Whether the turn of `view` under way repairs: it answers, or checks what
 * it wrote for, a question that asked for that, once core has the question
 * in the chat. Not one queued behind another answer, one another question
 * followed, nor one in Plan mode, whose turn changes nothing.
 */
export const isRepairing = ({
  messages,
  running,
  checking,
}: Pick<ChatView, "messages" | "running" | "checking">): boolean => {
  if (!(running || checking)) {
    return false;
  }
  const question = messages.findLast((message) => message.role === "user");
  return (
    question?.key !== undefined &&
    question.planMode !== true &&
    asked.has(question.key)
  );
};
