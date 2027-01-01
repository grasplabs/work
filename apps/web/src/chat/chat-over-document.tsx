import { useRef, useState } from "react";

import { boxOf, ChatConversation, ChatFooter } from "./chat-body.tsx";
import type { OverDocument } from "./documents/reader.tsx";
import { TalkOver } from "./documents/talk-over.tsx";
import type { TalkNow } from "./documents/talk-over.tsx";
import type { GlobalChat } from "./global-chat.tsx";

/** The chat going on over a document of its own that is open: its box, which shares its draft with the chat's own, and its thread. */
export const ChatOverDocument = ({
  chat,
  file,
  ...now
}: { chat: GlobalChat } & OverDocument & TalkNow) => {
  const box = useRef<HTMLDivElement>(null);
  // The file the person took out of the box: its questions are about nothing in particular.
  const [left, setLeft] = useState<string>();
  const about =
    left === file.reference
      ? undefined
      : {
          ...file,
          onRemove: () => {
            setLeft(file.reference);
          },
        };
  return (
    <TalkOver
      {...now}
      box={
        <div ref={box}>
          <ChatFooter chat={chat} listening over={{ about }} />
        </div>
      }
      thread={
        <ChatConversation
          chat={chat}
          compact
          focusBox={() => {
            boxOf(box.current)?.focus();
          }}
          seen
        />
      }
    />
  );
};
