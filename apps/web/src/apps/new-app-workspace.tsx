import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { activeChat, setActiveChat, showSlot } from "../chat/active-chat.ts";
import { closeChat, openChat, useChatLayout } from "../chat/chat-layout.ts";
import { newAppSlot } from "../chat/chat-subject.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { pendingCard } from "../chat/make-card.tsx";
import { CanvasBar } from "../frame/canvas-bar.tsx";
import { ItemShell } from "../frame/item-shell.tsx";
import { AppBlueprintCanvas } from "./app-blueprint-canvas.tsx";

// Build it hands this chat to the App it creates (chat/build-progress.tsx).
export const NewAppWorkspace = ({
  chat,
  fromIdea,
}: {
  chat: string | undefined;
  fromIdea: boolean;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { slot, chatId, open, roomBeside, view } = useGlobalChat();
  const layout = useChatLayout();
  // A chosen example opens the box even on phones. Restore a closed panel on exit.
  const initial = useRef((roomBeside || fromIdea) && !layout.open);
  useEffect(() => {
    const openedHere = initial.current;
    showSlot(newAppSlot, undefined, { kind: "app" });
    if (openedHere) {
      openChat();
    }
    return () => {
      showSlot("chat");
      if (openedHere) {
        closeChat();
      }
    };
  }, []);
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

  return (
    <ItemShell
      bar={
        <CanvasBar back={{ label: t`Apps`, to: "/apps" }} name={t`New app`} />
      }
    >
      <AppBlueprintCanvas
        hint={chat === undefined ? t`Describe your app in chat.` : undefined}
      >
        {planning ? <Text>{instruction()}</Text> : null}
        {open ? null : (
          <Button
            onClick={() => {
              openChat();
            }}
            variant="outline"
          >
            <Trans>Open chat</Trans>
          </Button>
        )}
      </AppBlueprintCanvas>
    </ItemShell>
  );
};
