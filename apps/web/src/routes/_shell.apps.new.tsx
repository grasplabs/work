import { canBuild } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { appIdeaOf } from "../apps/app-ideas.ts";
import type { AppIdea } from "../apps/app-ideas.ts";
import { NewAppWorkspace } from "../apps/new-app-workspace.tsx";
import { chatPresence } from "../chat/chat-presence.ts";

const NewAppPage = () => {
  const { chat, idea } = Route.useSearch();
  return <NewAppWorkspace chat={chat} fromIdea={idea !== undefined} />;
};

export const Route = createFileRoute("/_shell/apps/new")({
  // The chat that makes the App is part of the page, docked beside it, as
  // on an App's workspace.
  staticData: { chat: chatPresence.docked },
  validateSearch: (
    search: Record<string, unknown>
  ): { chat?: string; idea?: AppIdea["key"] } => {
    // A resumed chat always takes precedence over an example.
    if (typeof search.chat === "string" && search.chat !== "") {
      return { chat: search.chat, idea: undefined };
    }
    const idea = appIdeaOf(search.idea);
    return {
      chat: undefined,
      idea: idea?.key,
    };
  },
  beforeLoad: ({ context: { identity } }) => {
    if (!canBuild(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/apps", replace: true });
    }
  },
  component: NewAppPage,
});
