import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { lazy, Suspense, useEffect, useEffectEvent, useRef } from "react";

import {
  closePlan,
  newAppPlanIn,
  openPlan,
  usePlanOpen,
} from "../chat/cards/app-plan.ts";
import { pendingCard } from "../chat/cards/make-card.tsx";
import { openChat } from "../chat/chat-layout.ts";
import { newAppSlot } from "../chat/chat-subject.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { useCreationChat } from "../chat/use-creation-chat.ts";
import { CanvasBar } from "../frame/canvas-bar.tsx";
import { ItemShell } from "../frame/item-shell.tsx";
import { LoadingLines } from "../frame/page-states.tsx";
import { AppBlueprintCanvas } from "./app-blueprint-canvas.tsx";

// The page is a canvas beside the chat that plans the App. The plan opens
// by itself full size over it as it comes (chat/cards/app-plan.ts), each
// revision too; Back shows the canvas again, and Review on the plan's card the
// plan. Build it hands this chat to the App it creates
// (chat/cards/build-progress.tsx).

// Its Markdown loads only with a plan.
const NewAppPlanView = lazy(async () => {
  const { NewAppPlanView: view } = await import("./app-plan-view.tsx");
  return { default: view };
});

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
  const { view, roomBeside } = useGlobalChat();
  const plan = planning ? newAppPlanIn(view.messages) : undefined;
  const planOpen = usePlanOpen(newAppSlot) && plan !== undefined;
  // The plan that just came, or waits as the page opens: once each, so one
  // closed by Back stays closed as the chat works and stops again.
  const opened = useRef<string>(undefined);
  const waits = pendingCard(view.messages, view.running)?.callId;
  const came = plan?.callId === waits ? waits : undefined;
  const openCame = useEffectEvent((callId: string) => {
    if (opened.current !== callId) {
      opened.current = callId;
      openPlan(newAppSlot, roomBeside);
    }
  });
  useEffect(() => {
    if (came !== undefined) {
      openCame(came);
    }
  }, [came]);
  // Every chat of this page has the same slot: none finds another's plan open.
  useEffect(
    () =>
      chat === undefined
        ? undefined
        : () => {
            closePlan(newAppSlot);
            opened.current = undefined;
          },
    [chat]
  );
  return (
    <ItemShell
      bar={
        <CanvasBar
          back={{ label: t`Apps`, to: "/apps" }}
          // Over the canvas; over the plan, which scrolls, a line of its own.
          floats={!planOpen}
          name={t`New app`}
          title={planOpen ? t`New app` : undefined}
        />
      }
    >
      {planOpen ? (
        <Suspense fallback={<LoadingLines lines={6} />}>
          <NewAppPlanView
            onBack={() => {
              closePlan(newAppSlot);
            }}
            plan={plan}
          />
        </Suspense>
      ) : (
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
      )}
    </ItemShell>
  );
};
