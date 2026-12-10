import { chatPlanKinds } from "@grasp-os/shared/chat";
import type { ChatPlanKind } from "@grasp-os/shared/chat";
import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute } from "@tanstack/react-router";

import { opportunityOf } from "../brain/opportunity-drafts.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { ChatStart, ideasOf } from "../chat/chat-start.tsx";
import { PageLoading } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { starterIdeaOf } from "../make/examples.ts";

// Chat's own page (chat/chat-start.tsx), and Make something's way in
// (`?make=app` or `?make=workflow`): the ideas to start
// from are read with the page for who builds, so it arrives whole in the
// page's fade (navigation.ts) and never moves after. The first question
// starts the chat with what to make, which the chat keeps. From an
// opportunity an admin drafts (`&opportunity=`, Brain › Opportunities),
// the box starts with its brief in place of the ideas. From an idea to
// start from (`&idea=`, the empty Apps and Workflows pages:
// make/make-start.tsx), the box starts with its sentence, for the person
// to change and send; an opportunity's brief comes first. Each chat has its
// own page (`/chats/$chatId`,
// chat/chat-link.ts); the person's other chats are in the sidebar and one
// ⌘K window away (chat/chat-switcher.tsx).

const Chat = () => {
  const { make, opportunity: opportunityId, idea } = Route.useSearch();
  const { ideas, opportunity } = Route.useLoaderData();
  return (
    <ChatStart
      idea={idea}
      opportunity={opportunity}
      opportunityId={opportunityId}
      ideas={ideas}
      make={make === undefined ? undefined : { kind: make }}
    />
  );
};

/** What the address says: what to make. */
interface ChatSearch {
  make?: ChatPlanKind;
  /** The opportunity whose brief the box starts with (Brain › Opportunities' Draft it). */
  opportunity?: string;
  /** The idea whose sentence the box starts with (examples.ts), one for what is made. */
  idea?: string;
}

/** What to make, as the address names it: an App or a workflow, or nothing. */
const makeOf = (value: unknown): ChatPlanKind | undefined =>
  chatPlanKinds.find((kind) => kind === value);

export const Route = createFileRoute("/_shell/")({
  // Its loader reads with Make something's ideas (chat/chat-start.tsx), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  // Chat's start is where to ask: no docked chat beside it, and no bar.
  staticData: { chat: chatPresence.hidden },
  validateSearch: (search: Record<string, unknown>): ChatSearch => {
    const make = makeOf(search.make);
    const opportunity =
      make !== undefined && typeof search.opportunity === "string"
        ? search.opportunity
        : undefined;
    // An idea only for what is made, and never over an opportunity's brief.
    const idea =
      make === undefined || opportunity !== undefined
        ? undefined
        : starterIdeaOf(make, search.idea)?.key;
    return {
      ...(make === undefined ? {} : { make }),
      ...(opportunity === undefined ? {} : { opportunity }),
      ...(idea === undefined ? {} : { idea }),
    };
  },
  loaderDeps: ({ search: { make, opportunity } }) => ({ make, opportunity }),
  // The ideas only for who builds, who makes, awaited: one plain read, so
  // the page comes whole, as it is laid out, its question, box and ideas
  // centred together. One that didn't load leaves the page without ideas,
  // never in error, and is never kept as read ahead (navigation.ts). One
  // that is slow shows the page's skeleton soon, as any page's
  // (navigation.ts), rather than hold the last page with no sign.
  // An opportunity only for the organization's admins, who alone read them.
  loader: async ({
    context: { core, identity },
    deps: { make, opportunity },
  }) => ({
    ideas:
      make === undefined ||
      opportunity !== undefined ||
      !canBuild(identity.role)
        ? undefined
        : await loadFromCore(
            core,
            async (session) => await ideasOf(session, make)
          ),
    opportunity:
      opportunity === undefined || !isAdmin(identity.role)
        ? undefined
        : loadFromCore(
            core,
            async (session) => await opportunityOf(session, opportunity)
          ),
  }),
  pendingComponent: PageLoading,
  component: Chat,
});
