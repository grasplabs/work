import type {
  ChatBuilt,
  ChatPlanned,
  ChatWaitingKinds,
} from "@grasp-os/shared/chat";
import type { ModelEffort } from "@grasp-os/shared/models";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";

import { markMade } from "../apps/made-tip.ts";
import { setActiveChat } from "./active-chat.ts";
import { slotOf } from "./chat-subject.ts";
import { MakeActions } from "./make-card.tsx";
import { PlanCard } from "./plan-card.tsx";

// Making something new in a chat (any chat): the plan Grasp's agent
// proposes (plan-card.tsx), with Build it while it waits for the person,
// off while a connection it needs isn't there yet, as core works it out
// with what waits (`ChatWaitingKinds.plan`), again a moment after one is
// connected, on the integration's page.
// Build it makes what the plan lists and lands the person on it at once,
// the App first, with this chat docked beside it, where the agent goes on
// building it and the page says it is setting it up until it works
// (apps/app-workspace.tsx). That turn shows in the chat as any other.

/** What Build it asks with: the model and effort the box names, and the way to the box. */
export interface ThreadBuild {
  model: string | undefined;
  effort: ModelEffort | undefined;
  /** Takes the person to the box, to say what to change about the plan. */
  onChangePlan: () => void;
  /** The plan that waits, as core sends it with what it misses; none before. */
  plan: ChatWaitingKinds["plan"] | undefined;
}

/** Build it and Change the plan, Build it off while a connection is missing. */
const PlanActions = ({
  chatId,
  plan,
  build,
  ready,
}: {
  chatId: string;
  plan: ChatPlanned;
  build: ThreadBuild;
  ready: boolean;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const land = (built: ChatBuilt): void => {
    const { app, workflow } = built;
    if (app !== undefined) {
      setActiveChat(chatId, slotOf({ kind: "app", id: app.id }));
      markMade(app.id);
      void navigate({ to: "/apps/$app", params: { app: app.id } });
    } else if (workflow !== undefined) {
      setActiveChat(chatId, slotOf({ kind: "workflow", id: workflow.id }));
      // Its Steps, where the chat that draws it is docked.
      void navigate({
        to: "/workflows/$workflow",
        params: { workflow: workflow.id },
        search: { view: "flow" },
      });
    }
  };
  return (
    <MakeActions
      build={build}
      changeLabel={t`Change the plan`}
      label={t`Build it`}
      onDone={land}
      press={async (session, asked) =>
        await session.chats.build(chatId, { plan: plan.callId, ...asked })
      }
      ready={ready}
    />
  );
};

/**
 * A plan in the thread: its card, and while it waits for the person
 * (`waiting`, and the thread can build: `build`), Build it, which waits
 * for every connection the plan needs.
 */
export const ThreadPlan = ({
  chatId,
  plan,
  waiting,
  build,
}: {
  chatId: string;
  plan: ChatPlanned;
  waiting: boolean;
  build: ThreadBuild | undefined;
}) => {
  const unmet =
    build?.plan?.callId === plan.callId ? build.plan.unmet : undefined;
  return (
    <PlanCard
      actions={
        waiting && build !== undefined ? (
          <PlanActions
            build={build}
            chatId={chatId}
            plan={plan}
            ready={unmet?.length === 0}
          />
        ) : undefined
      }
      plan={plan}
      unmet={unmet ?? []}
    />
  );
};
