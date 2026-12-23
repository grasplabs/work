import type { ChatSubject } from "@grasp-os/shared/subject";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import type { Session } from "../core.ts";
import { loadFromCore, nullIfRefused } from "../load-from-core.tsx";
import type { Look } from "../teammates/look.ts";
import { useCore } from "../use-core.ts";
import { stopViewing } from "./active-chat.ts";
import type { ShownPage } from "./active-chat.ts";
import type { ChatBuildsRead } from "./builds.tsx";
import { subjectOf, workedOn, slotOf } from "./chat-subject.ts";
import type { GlobalChat } from "./global-chat.tsx";

// What Grasp's chat is about, as its box says it (subject-bar.tsx): the
// App or workflow core bound it to, or the teammate it is with, for good
// (`ChatBinding.about`), or the agent it once set up (`ChatSummary.make`),
// by name, wherever the chat shows; and, beside the person's own chat, what
// they have open, which goes with each question until they say not to.

/** The teammate a chat is with, for good. */
interface BoundTeammate {
  kind: "teammate";
  id: string;
  name: string;
  look: Look;
}

/** What a chat is about for good. */
interface BoundWork {
  kind: "app" | "workflow" | "agent";
  /** Its ID; none for an agent its chat hasn't made yet. */
  id: string | undefined;
  name: string;
  /** No destination for a historical agent or when already on the build page. */
  here: boolean;
}

export type ChatBound = BoundWork | BoundTeammate;

/** What a chat is about, and what the person has open beside it. */
export interface ChatScope {
  bound: ChatBound | undefined;
  viewing:
    | { kind: "app" | "workflow"; name: string; onStop: () => void }
    | undefined;
}

const readAgent = async (session: Session, id: string) =>
  await nullIfRefused(session.connections.agent(id));

const readTeammate = async (session: Session, id: string) => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  return await nullIfRefused(
    session.teammates.get({ teammateId: teammateIdSchema.parse(id) })
  );
};

/** What `read` says of `id`, read once for each; none before core said, or for one gone or refused. */
const useReadOf = <T>(
  id: string | undefined,
  read: (session: Session, id: string) => Promise<T | null>
): T | undefined => {
  const core = useCore();
  const [last, setLast] = useState<{ id: string; data: T }>();
  useEffect(() => {
    const left = new AbortController();
    const load = async (asked: string): Promise<void> => {
      const answer = await loadFromCore(
        core,
        async (session) => await read(session, asked),
        left.signal
      );
      // Out of reach says nothing new: what was read stays.
      if (left.signal.aborted || answer.state === "offline") {
        return;
      }
      setLast(
        answer.state === "ready" && answer.data !== null
          ? { id: asked, data: answer.data }
          : undefined
      );
    };
    if (id !== undefined) {
      void load(id);
    }
    return () => {
      left.abort();
    };
  }, [core, id, read]);
  return last?.id === id ? last?.data : undefined;
};

/** The teammate `chat` is with, once core said who that is. */
const useTeammate = ({
  view: { binding },
}: GlobalChat): BoundTeammate | undefined => {
  const about = binding?.about;
  const read = useReadOf(
    about?.kind === "teammate" ? about.id : undefined,
    readTeammate
  );
  if (read === undefined) {
    return undefined;
  }
  const { teammateId: id, name, hue, shape } = read;
  return { kind: "teammate", id, name, look: { hue, shape } };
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
  const agent = useReadOf(agentId, readAgent);
  const teammate = useTeammate(chat);
  if (setup) {
    return {
      bound: {
        kind: "agent",
        id: agentId,
        name: agent?.name ?? t`Agent`,
        here: true,
      },
      viewing: undefined,
    };
  }
  let bound: ChatBound | undefined = teammate;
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
