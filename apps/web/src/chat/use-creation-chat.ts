import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { activeChat, setActiveChat, showSlot } from "./active-chat.ts";
import { pendingCard } from "./cards/make-card.tsx";
import { useCanvasFirst, useStudioChat } from "./chat-layout.ts";
import { newAppSlot, newWorkflowSlot } from "./chat-subject.ts";
import { useGlobalChat } from "./global-chat.tsx";

/** A creation chat follows the new workspace until Build hands it to the saved item. */
export const useCreationChat = (
  kind: "app" | "workflow",
  chat: string | undefined,
  fromIdea = false
) => {
  const { t } = useLingui();
  const creationSlot = kind === "app" ? newAppSlot : newWorkflowSlot;
  const navigate = useNavigate();
  const { slot, chatId, open, roomBeside, view } = useGlobalChat();
  // A chosen example opens the box even on phones.
  useStudioChat(roomBeside || fromIdea);
  // On a phone a new workflow shows its ways to start, not an empty chat.
  useCanvasFirst(kind === "workflow" && !roomBeside, chat !== undefined);
  useEffect(() => {
    showSlot(creationSlot, { kind });
    return () => {
      showSlot("chat");
    };
  }, [creationSlot, kind]);
  useEffect(() => {
    setActiveChat(chat, creationSlot);
  }, [chat, creationSlot]);
  useEffect(() => {
    // When the address itself changed the render can still show the old slot.
    if (
      slot === creationSlot &&
      chatId !== chat &&
      activeChat(creationSlot) === chatId
    ) {
      void navigate({
        to: kind === "app" ? "/apps/new" : "/workflows/new",
        search: { chat: chatId },
        replace: true,
      });
    }
  }, [slot, chat, chatId, navigate, kind, creationSlot]);

  const planning =
    slot === creationSlot && chatId === chat && chat !== undefined;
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
