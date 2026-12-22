import type { ChatSubject } from "@grasp-os/shared/subject";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { loadFromCore, nullIfRefused } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { stopViewing } from "./active-chat.ts";
import type { ShownPage } from "./active-chat.ts";
import type { ChatBuildsRead } from "./builds.tsx";
import { subjectOf, workedOn, slotOf } from "./chat-subject.ts";
import type { GlobalChat } from "./global-chat.tsx";

// What Grasp's chat is about, as its box says it (subject-bar.tsx): the
// App or workflow core bound it to, for good (`ChatBinding.about`), or the
// agent it once set up (`ChatSummary.make`), by name, wherever the chat shows;
// and, beside the person's own chat, what they have open, which goes with
// each question until they say not to.

/** What a chat is about for good. */
export interface ChatBound {
  kind: "app" | "workflow" | "agent";
  /** Its ID; none for an agent its chat hasn't made yet. */
  id: string | undefined;
  name: string;
  /** No destination for a historical agent or when already on the build page. */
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

/**
 * What `chat` is about, where that is an App or a workflow: core's word, a
 * chat about nothing included; before it has any, what its slot is for, but
 * not while the one the tab kept there is checked.
 */
const aboutOf = ({
  slot,
  home,
  view: { binding },
}: GlobalChat): ChatSubject | undefined => {
  if (binding !== undefined) {
    return workedOn(binding.about);
  }
  return slot === home.slot && home.checking ? undefined : subjectOf(slot);
};

export const useChatScope = (chat: GlobalChat): ChatScope => {
  const { t } = useLingui();
  const { page, builds } = chat;
  const about = aboutOf(chat);
  const setup = chat.summary?.make?.kind === "agent";
  const agentId = setup ? (chat.summary?.madeAgentId ?? undefined) : undefined;
  const agentName = useAgentName(agentId);
  if (setup) {
    return {
      bound: {
        kind: "agent",
        id: agentId,
        name: agentName ?? t`Agent`,
        here: true,
      },
      viewing: undefined,
    };
  }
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
  }
  return {
    bound,
    viewing:
      chat.viewing === undefined || page === undefined
        ? undefined
        : { kind: chat.viewing.kind, name: page.name, onStop: stopViewing },
  };
};
