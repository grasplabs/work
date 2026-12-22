import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";

import { openChat } from "../chat/chat-layout.ts";
import { useCreationChat } from "../chat/use-creation-chat.ts";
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
  const { open, planning, instruction } = useCreationChat(
    "app",
    chat,
    fromIdea
  );
  return (
    <ItemShell
      bar={
        <CanvasBar back={{ label: t`Apps`, to: "/apps" }} name={t`New app`} />
      }
    >
      <AppBlueprintCanvas
        hint={chat === undefined ? t`Describe your app in chat.` : undefined}
      >
        {planning ? <Text>{instruction}</Text> : null}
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
