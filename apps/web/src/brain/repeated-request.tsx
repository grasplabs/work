import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { LockIcon } from "@grasp-os/ui/lib/icons";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useCoreRead } from "../apps/use-core-read.ts";
import { useGoToChat } from "../chat/chat-link.ts";
import { ErrorText } from "../error-text.tsx";
import { useAsk } from "./memories-asks.ts";
import { sayChanged } from "./memory-share.tsx";

/** Explore opens an existing private chat. No request text goes into
 * navigation, the active composer or a new message. */
export const RepeatedRequestNotice = () => {
  const { t } = useLingui();
  const goToChat = useGoToChat();
  const [revision, setRevision] = useState(0);
  // Deleting a chat from the sidebar invalidates the current route.
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe("onResolved", ({ hrefChanged }) => {
        if (!hrefChanged) {
          setRevision((before) => before + 1);
        }
      }),
    [router]
  );
  const loaded = useCoreRead(
    `repeated-request#${revision}`,
    async (session) => await session.brainMemories.repeatedRequest()
  );
  const request = loaded?.state === "ready" ? loaded.data : null;
  const { busy, failure, ask } = useAsk(`repeated-request#${request?.key}`);
  if (request === null) {
    return null;
  }
  const { key, opening, chats } = request;
  const refresh = () => {
    setRevision((before) => before + 1);
  };
  return (
    <Alert icon={LockIcon} live="off">
      <AlertTitle>
        <Plural
          value={chats}
          one="You made this request in # private chat"
          other="You made this request in # private chats"
        />
      </AlertTitle>
      <AlertDescription>
        {opening}
        <ErrorText>{failure}</ErrorText>
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={busy}
          onClick={() => {
            void ask(
              async (memories) => await memories.exploreRequest(key),
              (chatId) => {
                if (chatId === null) {
                  sayChanged(t`This suggestion is no longer available.`);
                  refresh();
                  return;
                }
                goToChat(chatId);
              }
            );
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <Trans>Explore</Trans>
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            void ask(async (memories) => {
              await memories.dismissRequest(key);
            }, refresh);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Trans>Dismiss</Trans>
        </Button>
      </AlertAction>
    </Alert>
  );
};
