import type { ChatMake } from "@grasp-os/shared/chat";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { pageTransitionAs } from "../navigation.ts";
import { chatLink } from "./chat-link.ts";
import { openedStarting } from "./chat-starts.ts";
import { lacksModel } from "./composer.tsx";
import { useGlobalChat } from "./global-chat.tsx";
import { useStarterReason } from "./starter-tip.tsx";
import { useAsk } from "./use-ask.ts";

// A starter always asks in a fresh chat, never the one open beside a page.
// Only the start page has a composer to glide into that chat or take back
// the prompt if core refuses it.
export const useNewChat = (place: "start" | "page") => {
  const { offered, modelsUnavailable, retry } = useGlobalChat();
  const navigate = useNavigate();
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
      onChat: (chatId) => {
        if (!alive.current) {
          return;
        }
        openedStarting(chatId);
        void navigate({
          ...chatLink(chatId),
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
    void ask(question, [], [], { make, restore: place === "start" });
  };
  return {
    composer,
    modelsUnavailable,
    retry,
    start: { reason, send: reason === undefined ? send : undefined },
  };
};
