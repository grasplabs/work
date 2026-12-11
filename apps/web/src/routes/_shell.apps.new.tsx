import { canBuild } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { NewAppWorkspace } from "../apps/new-app-workspace.tsx";
import { chatPresence } from "../chat/chat-presence.ts";

// New app (apps/new-app-workspace.tsx): an App's workspace before there
// is an App, Grasp's chat docked beside it with a first sentence in its
// box. The Apps page's New app card comes here, and its empty start; an
// idea from there names itself (`idea`). One who can't build Apps goes to
// the Apps page.

const NewAppPage = () => {
  const { idea, chat } = Route.useSearch();
  return <NewAppWorkspace chat={chat} idea={idea} />;
};

export const Route = createFileRoute("/_shell/apps/new")({
  // The chat that makes the App is part of the page, docked beside it, as
  // on an App's workspace.
  staticData: { chat: chatPresence.docked },
  validateSearch: (
    search: Record<string, unknown>
  ): { idea?: string | undefined; chat?: string | undefined } => ({
    // An idea to start from (make/examples.ts), by its key.
    idea: typeof search.idea === "string" ? search.idea : undefined,
    // The chat a question here started, kept over a reload.
    chat: typeof search.chat === "string" ? search.chat : undefined,
  }),
  beforeLoad: ({ context: { identity } }) => {
    if (!canBuild(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/apps", replace: true });
    }
  },
  component: NewAppPage,
});
