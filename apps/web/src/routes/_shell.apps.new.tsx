import { canBuild } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { NewAppWorkspace } from "../apps/new-app-workspace.tsx";
import { chatPresence } from "../chat/chat-presence.ts";

const NewAppPage = () => {
  const { chat } = Route.useSearch();
  return <NewAppWorkspace chat={chat} />;
};

export const Route = createFileRoute("/_shell/apps/new")({
  // The chat that makes the App is part of the page, docked beside it, as
  // on an App's workspace.
  staticData: { chat: chatPresence.docked },
  validateSearch: (
    search: Record<string, unknown>
  ): { chat?: string | undefined } => ({
    // The chat a question here started, kept over a reload.
    chat:
      typeof search.chat === "string" && search.chat !== ""
        ? search.chat
        : undefined,
  }),
  beforeLoad: ({ context: { identity } }) => {
    if (!canBuild(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/apps", replace: true });
    }
  },
  component: NewAppPage,
});
