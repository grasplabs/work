import type { ChatMessage } from "@grasp-os/shared/chat";
import { Markdown } from "@grasp-os/ui/components/markdown";

import { DocumentCard } from "../chat/cards/document-card.tsx";
import { ChatDocuments } from "../chat/documents/reader.tsx";
import { documentsIn } from "../chat/documents/written.ts";
import { answerParts } from "../chat/thread/answer-parts.ts";
import { AnswerLinks } from "../chat/thread/answer-words.tsx";
import { citedAnswer, webPagesOf } from "../chat/thread/web-citations.ts";
import { Citations } from "../chat/thread/web-sources.tsx";

// A Soul's answer read on a card, with the chat's own hands: its words
// without what it said between its steps, the pages it cites, its links and
// the documents it wrote.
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
  const found = webPagesOf(replies, results);
  const { text, citations } = citedAnswer(body, found, false);
  return (
    <ChatDocuments messages={messages} over>
      <Citations value={citations}>
        <AnswerLinks>
          <Markdown headingLevel={3} live="off" size="sm">
            {text}
          </Markdown>
        </AnswerLinks>
      </Citations>
      {documentsIn(replies, results).map((document) => (
        <DocumentCard document={document} found={found} key={document.title} />
      ))}
    </ChatDocuments>
  );
};
