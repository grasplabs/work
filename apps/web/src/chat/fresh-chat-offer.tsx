import { Button } from "@grasp-os/ui/components/button";
import { InfoIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { showPageChat, startAfresh, startCompanyChat } from "./active-chat.ts";
import { openChat } from "./chat-layout.ts";
import { useGoToChat } from "./chat-link.ts";
import { slotOf } from "./chat-subject.ts";
import type { GlobalChat } from "./global-chat.tsx";
import { ChatNote } from "./note.tsx";

/**
 * Leaves the chat for a new one that keeps to the company's Brain, with
 * nothing of this one in it: about the same App or workflow, on its page,
 * where this one is about one; else where this one shows, or on Chat's
 * start from its own page. Only an ordinary chat has to be told to
 * (`startCompanyChat`). This one stays as it is.
 */
const useFreshChat = ({ slot, available, view }: GlobalChat): (() => void) => {
  const navigate = useNavigate();
  const goToChat = useGoToChat();
  const { pathname } = useLocation();
  const about = view.binding?.about ?? undefined;
  return () => {
    if (about === undefined && slot === "chat") {
      startCompanyChat(available ? pathname : "/");
      if (!available) {
        goToChat();
      }
      return;
    }
    const next = about === undefined ? slot : slotOf(about);
    startAfresh(next);
    if (about !== undefined && next !== slot) {
      // On its page already, the dock turns to it here.
      showPageChat(next);
      openChat();
      void (about.kind === "app"
        ? navigate({
            to: "/apps/$app",
            params: { app: about.id },
            search: { env: "draft" },
          })
        : navigate({
            to: "/workflows/$workflow",
            params: { workflow: about.id },
            search: {},
          }));
    }
  };
};

/**
 * Under a chat whose reads from the Brain kept its content from going
 * somewhere in its last turn (`ChatBinding.brainRefused`): why, and New
 * chat, which searches less of the Brain. Nothing is asked or carried over.
 */
export const FreshChatOffer = ({
  chat,
  focusBox,
}: {
  chat: GlobalChat;
  focusBox: () => void;
}) => {
  const { t } = useLingui();
  const startFresh = useFreshChat(chat);
  return (
    <ChatNote
      action={
        <Button
          onClick={() => {
            startFresh();
            // The new chat's box, once it shows.
            requestAnimationFrame(focusBox);
          }}
          size="sm"
          variant="outline"
        >
          {t`New chat`}
        </Button>
      }
      icon={InfoIcon}
    >
      {t`This chat used Brain information that can’t be shared here. A new chat searches only what everyone in your company can see in the Brain.`}
    </ChatNote>
  );
};
