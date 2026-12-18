import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { loadFromCore, nullIfRefused } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { stopViewing } from "./active-chat.ts";
import type { ShownPage } from "./active-chat.ts";
import type { ChatBuildsRead } from "./builds.tsx";
import { newAgentSlot, slotOf, subjectOf } from "./chat-subject.ts";
import type { GlobalChat } from "./global-chat.tsx";

// What Grasp's chat is about, as its box says it (subject-bar.tsx): the
// App or workflow core bound it to, for good (`ChatBinding.about`), or the
// agent it sets up (`ChatSummary.make`), by name, wherever the chat shows;
// and, beside the person's own chat, what they have open, which goes with
// each question until they say not to.

/** What a chat is about for good. */
export interface ChatBound {
  kind: "app" | "workflow" | "agent";
  /** Its ID; none for an agent its chat hasn't made yet. */
  id: string | undefined;
  name: string;
  /** Whether the open page is where it is built: nowhere to go. */
  here: boolean;
}

/** What a chat is about, and what the person has open beside it. */
export interface ChatScope {
  bound: ChatBound | undefined;
  viewing:
    | { kind: "app" | "workflow"; name: string; onStop: () => void }
    | undefined;
}

/** The name of agent `id`, once core said it; none for one gone or refused. */
const useAgentName = (id: string | undefined): string | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{ id: string; name: string }>();
  useEffect(() => {
    const left = new AbortController();
    const load = async (agentId: string): Promise<void> => {
      const agent = await loadFromCore(
        core,
        async (session) =>
          await nullIfRefused(session.connections.agent(agentId)),
        left.signal
      );
      if (agent.state === "ready" && agent.data !== null) {
        setRead({ id: agentId, name: agent.data.name });
      }
    };
    if (id !== undefined) {
      void load(id);
    }
    return () => {
      left.abort();
    };
  }, [core, id]);
  return read?.id === id ? read?.name : undefined;
};

/** What the person's own lists call `kind` `id`; none until they are read, or for one not in them. */
const listedName = (
  { builds }: ChatBuildsRead,
  kind: "app" | "workflow",
  id: string
): string | undefined => {
  if (kind === "app") {
    return builds?.apps.find((app) => app.id === id)?.name;
  }
  const workflow = builds?.workflows.find((each) => each.id === id);
  return workflow === undefined ? undefined : workflowLabel(workflow);
};

const nameOnPage = (
  page: ShownPage | undefined,
  slot: string
): string | undefined => (page?.slot === slot ? page.name : undefined);

/** What `chat` is about and what is open beside it, as its box shows it. */
export const useChatScope = (chat: GlobalChat): ChatScope => {
  const { t } = useLingui();
  const { slot, page, view, summary, builds } = chat;
  // Core's word first; before the first question, what its slot is for.
  const about = view.binding?.about ?? subjectOf(slot);
  const setsUp =
    about === undefined &&
    slot !== newAgentSlot &&
    summary?.make?.kind === "agent";
  const agentId = setsUp ? (summary.madeAgentId ?? undefined) : undefined;
  const agentName = useAgentName(agentId);
  let bound: ChatBound | undefined;
  if (about !== undefined) {
    const { kind, id } = about;
    const own = slotOf(about);
    bound = {
      kind,
      id,
      // Gone, or not the person's any more: still what the chat is about.
      name:
        nameOnPage(page, own) ??
        listedName(builds, kind, id) ??
        (kind === "app" ? t`App` : t`Workflow`),
      here: page?.slot === own && page.at === "building",
    };
  } else if (setsUp) {
    bound = {
      kind: "agent",
      id: agentId,
      name: agentName ?? (agentId === undefined ? t`New agent` : t`Agent`),
      here: false,
    };
  }
  return {
    bound,
    viewing:
      chat.viewing === undefined || page === undefined
        ? undefined
        : { kind: chat.viewing.kind, name: page.name, onStop: stopViewing },
  };
};
