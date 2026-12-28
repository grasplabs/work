import type { ChatSummary } from "@grasp-os/shared/chat";
import { unmetNeeds } from "@grasp-os/shared/chat-plans";
import type {
  ChatBuilt,
  ChatPlanned,
  ChatPlanNeed,
} from "@grasp-os/shared/chat-plans";
import type {
  ChatQuestionCredential,
  ModelEffort,
} from "@grasp-os/shared/models";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { markMade } from "../../apps/made-tip.ts";
import { useHeldCoreRead } from "../../apps/use-core-read.ts";
import type { Loaded } from "../../core/load-from-core.tsx";
import { useCoreAction } from "../../core/use-core-action.ts";
import { formatList } from "../../format.ts";
import { PartNotLoaded } from "../../frame/part-not-loaded.tsx";
import { setActiveChat, useShownSlot } from "../active-chat.ts";
import { slotOf } from "../chat-subject.ts";
import { noNeeds, PlanCard } from "./plan-card.tsx";

// Making something new in a chat (any chat): the plan Grasp's agent
// proposes (plan-card.tsx), with Build it while it waits for the person,
// off while a connection it needs isn't there yet (read again whenever
// the window comes back, from connecting it on the integration's page).
// Build it makes what the plan lists. A chat started to make it is about it
// from then on: the person lands on it at once, with this chat docked
// beside it, where the agent goes on building it and the page says it is
// setting it up until it works (apps/app-workspace.tsx). Any other chat
// stays where it is, as it is about none of it, and its card opens what was
// made, whose own page has a chat of its own. That turn shows in the chat
// as any other.

/** What Build it asks with: the model, optional payer, and effort the box names, and the way to the box. */
export interface ThreadBuild {
  model: string | undefined;
  credential?: ChatQuestionCredential | undefined;
  effort: ModelEffort | undefined;
  /** Takes the person to the box, to say what to change about the plan. */
  onChangePlan: () => void;
  /** Opens a new App's plan full size, on the New app page. */
  onReview: () => void;
}

/** How many times the window came back to the page: when what was connected meanwhile is read again. */
const useReturns = (): number => {
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const back = (): void => {
      setReturns((before) => before + 1);
    };
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("focus", back);
    };
  }, []);
  return returns;
};

/**
 * What of `built` a chat is about, as `summary` says it stood before: the one
 * it was started to make, or is about already; none for any other chat.
 */
const homeOf = (
  { about, make }: Pick<ChatSummary, "about" | "make">,
  built: ChatBuilt
): ChatSubject | undefined => {
  const kind = about?.kind ?? make?.kind;
  if (kind !== "app" && kind !== "workflow") {
    return undefined;
  }
  const id = built[kind]?.id;
  return id === undefined || (about !== null && about.id !== id)
    ? undefined
    : { kind, id };
};

/**
 * Those of a plan's `needs` the person has no connection for, read again as
 * the window comes back; none known (`unmet`) until they are read. Nothing
 * is read for a plan that needs none, nor while nobody can act on it
 * (`waits`). A read that fails leaves what the last one said: `failed`
 * says why while the plan still waits for an answer, and `again` reads
 * once more.
 */
export const useUnmetNeeds = (
  needs: readonly ChatPlanNeed[],
  waits: boolean
): {
  unmet: ChatPlanNeed[] | undefined;
  failed: Loaded<unknown> | undefined;
  again: () => void;
} => {
  const reads = waits && needs.length > 0;
  const returns = useReturns();
  const { loaded, again } = useHeldCoreRead(
    `${reads}/${returns}`,
    async (session) => (reads ? await session.connections.list() : undefined)
  );
  const answer = loaded?.state === "ready" ? loaded.data : undefined;
  const [known, setKnown] = useState(answer);
  if (answer !== undefined && answer !== known) {
    setKnown(answer);
  }
  if (!reads) {
    return { unmet: [], failed: undefined, again };
  }
  const unmet = known === undefined ? undefined : unmetNeeds(needs, known);
  const failed =
    loaded === undefined || loaded.state === "ready" || unmet?.length === 0
      ? undefined
      : loaded;
  return { unmet, failed, again };
};

/** Build it and Change plan, Build it off while a connection is missing. */
const usePlanActions = ({
  chatId,
  plan,
  build,
  ready,
  unmet,
}: {
  chatId: string;
  plan: ChatPlanned;
  build: ThreadBuild | undefined;
  ready: boolean;
  unmet: readonly ChatPlanNeed[];
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { busy, failure, run } = useCoreAction();
  const missing = formatList(unmet.map(({ name }) => name));
  const land = (home: ChatSubject): void => {
    const { kind, id } = home;
    setActiveChat(chatId, slotOf(home));
    if (kind === "app") {
      markMade(id);
      void navigate({ to: "/apps/$app", params: { app: id } });
    } else {
      // Its canvas, where the chat that draws it is docked.
      void navigate({ to: "/workflows/$workflow", params: { workflow: id } });
    }
  };
  if (build === undefined) {
    return null;
  }
  const { model, credential, effort, onChangePlan, onReview } = build;
  return {
    busy,
    disabled: !ready || busy || model === undefined,
    reason: unmet.length === 0 ? undefined : t`Connect ${missing} first`,
    failure,
    onChangePlan,
    onReview,
    onBuild: async () => {
      if (!ready || busy || model === undefined) {
        return;
      }
      const home = await run(async (session) => {
        const summary = await session.chats.summary(chatId);
        const built = await session.chats.build(chatId, {
          plan: plan.callId,
          text: t`Build it`,
          model,
          ...(credential === undefined ? {} : { credential }),
          ...(effort === undefined ? {} : { effort }),
        });
        return homeOf(summary, built);
      });
      if (home !== undefined) {
        land(home);
      }
    },
  };
};

/**
 * A plan in the thread: its card, with the apps it `needs`, and while it waits for the person
 * (`waiting`, and the thread can build: `build`), Build it, which waits
 * for every connection the plan needs; after, what it made (`built`), each
 * a press away, but for the one whose page the chat stands beside.
 */
export const ThreadPlan = ({
  chatId,
  plan,
  needs = noNeeds,
  waiting,
  build,
  built,
}: {
  chatId: string;
  plan: ChatPlanned;
  needs?: readonly ChatPlanNeed[] | undefined;
  waiting: boolean;
  build: ThreadBuild | undefined;
  built: ChatBuilt | undefined;
}) => {
  const slot = useShownSlot();
  const made = (["app", "workflow"] as const).flatMap((kind) => {
    const id = built?.[kind]?.id;
    return id === undefined || slotOf({ kind, id }) === slot
      ? []
      : [{ kind, id }];
  });
  const { unmet, failed, again } = useUnmetNeeds(
    needs,
    waiting && build !== undefined
  );
  const actions = usePlanActions({
    build: waiting ? build : undefined,
    chatId,
    plan,
    ready: unmet?.length === 0,
    unmet: unmet ?? [],
  });
  return (
    <PlanCard
      actions={actions}
      made={made}
      plan={plan}
      unmet={unmet ?? []}
      unread={failed && <PartNotLoaded page={failed} onRetry={again} />}
    />
  );
};
