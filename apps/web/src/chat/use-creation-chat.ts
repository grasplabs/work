import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { activeChat, setActiveChat, showSlot } from "./active-chat.ts";
import { useStudioChat } from "./chat-layout.ts";
import { newAppSlot } from "./chat-subject.ts";
import { useGlobalChat } from "./global-chat.tsx";
import { pendingCard } from "./make-card.tsx";

/** A creation chat follows the new workspace until Build hands it to the saved item. */
export const useCreationChat = (
  kind: "app",
  chat: string | undefined,
  fromIdea = false
) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { slot, chatId, open, roomBeside, view } = useGlobalChat();
  // A chosen example opens the box even on phones.
  useStudioChat(roomBeside || fromIdea);
  useEffect(() => {
    showSlot(newAppSlot, { kind });
    return () => {
      showSlot("chat");
    };
  }, [kind]);
  useEffect(() => {
    setActiveChat(chat, newAppSlot);
  }, [chat]);
  useEffect(() => {
    // When the address itself changed the render can still show the old slot.
    if (
      slot === newAppSlot &&
      chatId !== chat &&
      activeChat(newAppSlot) === chatId
    ) {
      void navigate({
        to: "/apps/new",
        search: { chat: chatId },
        replace: true,
      });
    }
  }, [slot, chat, chatId, navigate]);

  const planning = slot === newAppSlot && chatId === chat && chat !== undefined;
  const instruction = () => {
    if (pendingCard(view.messages, view.running) !== undefined) {
      return t`Review the plan in chat.`;
    }
    return view.running ? t`Working on it` : t`Continue in chat.`;
  };

  return {
    open,
    planning,
    instruction: planning ? instruction() : undefined,
    running: planning && view.running,
  };
};
