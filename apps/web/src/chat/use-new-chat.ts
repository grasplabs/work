import type { ChatMake } from "@grasp-os/shared/chat-plans";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { pageTransitionAs, useCodeAhead } from "../navigation.ts";
import { setActiveChat } from "./active-chat.ts";
import { preloadThread } from "./chat-body.tsx";
import { openChat } from "./chat-layout.ts";
import { chatLink } from "./chat-link.ts";
import { openedStarting } from "./chat-starts.ts";
import { lacksModel } from "./composer/composer.tsx";
import { useAsk } from "./composer/use-ask.ts";
import { useStarterChat } from "./global-chat.tsx";
import { useStarterReason } from "./starter-tip.tsx";

// A starter always asks in a fresh chat, never the one open beside a page.
// Only the start page and Stephen's own (stephen-start.tsx) have a composer to
// glide into that chat or take back the prompt if core refuses it.
export const useNewChat = (
  place: "page" | "start" | "stephen" | { onDock: () => void }
) => {
  const boxed = place === "start" || place === "stephen";
  const { offered, modelsUnavailable, retry, canDock } = useStarterChat();
  const navigate = useNavigate();
  // Load the route and conversation while the starter is on screen so
  // the first question can paint as soon as the chat opens.
  useCodeAhead("/_shell/chats/$chatId");
  useEffect(() => {
    void preloadThread();
  }, []);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { composer, ask, opening } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      ...(offered?.personalModels === undefined
        ? {}
        : { personalModels: offered.personalModels }),
      ...(offered?.organizationModels === undefined
        ? {}
        : { organizationModels: offered.organizationModels }),
      ...(offered?.endpointLabels === undefined
        ? {}
        : { endpointLabels: offered.endpointLabels }),
      onChat: (chatId, named) => {
        if (!alive.current) {
          return;
        }
        if (typeof place === "object" && canDock) {
          place.onDock();
          setActiveChat(chatId, "chat");
          openChat("docked");
          return;
        }
        openedStarting(chatId, named);
        void navigate({
          ...chatLink(chatId),
          ...(place === "stephen" ? { state: { withStephen: chatId } } : {}),
          ...(place === "start" ? pageTransitionAs("chat-ask") : {}),
        });
      },
    }
  );
  const reason = useStarterReason(
    modelsUnavailable,
    lacksModel(composer.model),
    opening || composer.busy
  );
  const send = (question: string, make?: ChatMake) => {
    void ask(question, [], [], { make, restore: boxed });
  };
  return {
    composer,
    modelsUnavailable,
    retry,
    start: { reason, send: reason === undefined ? send : undefined },
  };
};
