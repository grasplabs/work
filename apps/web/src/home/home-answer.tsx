import type { ChatMessage } from "@grasp-os/shared/chat";
import { Markdown } from "@grasp-os/ui/components/markdown";

import { answerParts } from "../chat/answer-parts.ts";
import { AnswerLinks } from "../chat/answer-words.tsx";
import { citedAnswer, webPagesOf } from "../chat/web-citations.ts";
import { Citations } from "../chat/web-sources.tsx";

// A Soul's answer read on a card, with the chat's own hands: its words
// without what it said between its steps, the pages it cites and its links.
// In a file of its own, as Home loads the drawing of Markdown only with an
// answer to show (home-notice-body.tsx).

/** `messages`: one answer's replies and the results of their steps. */
export const HomeAnswer = ({
  messages,
}: {
  messages: readonly ChatMessage[];
}) => {
  const replies = messages.filter((message) => message.role === "assistant");
  const results = messages.filter((message) => message.role === "result");
  const { body } = answerParts(
    replies,
    false,
    [],
    new Map(results.map((result) => [result.callId, result]))
  );
  const { text, citations } = citedAnswer(
    body,
    webPagesOf(replies, results),
    false
  );
  return (
    <Citations value={citations}>
      <AnswerLinks>
        <Markdown headingLevel={3} live="off" size="sm">
          {text}
        </Markdown>
      </AnswerLinks>
    </Citations>
  );
};
