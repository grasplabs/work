import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { appIdeaOf } from "../apps/app-ideas.ts";
import type { AppIdea } from "../apps/app-ideas.ts";
import { NewAppWorkspace } from "../apps/new-app-workspace.tsx";
import {
  briefOf,
  opportunityOf,
  useStartFrom,
} from "../brain/opportunity-drafts.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { newAppSlot } from "../chat/chat-subject.ts";
import { lacksModel } from "../chat/composer.tsx";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { loadFromCore } from "../load-from-core.tsx";

const NewAppPage = () => {
  const { chat, idea } = Route.useSearch();
  const { opportunity } = Route.useLoaderData();
  const { i18n } = useLingui();
  const { slot, chatId, composer } = useGlobalChat();
  // Only fill the blank New app box. The panel can still be switching
  // from another chat when the brief arrives.
  const ready =
    slot === newAppSlot && chatId === undefined && !lacksModel(composer.model);
  useStartFrom(ready ? opportunity : undefined, (read) => {
    if (read.form === "app" && composer.text === "") {
      composer.onText(briefOf(read, "app", i18n));
    }
  });
  return (
    <NewAppWorkspace
      chat={chat}
      fromIdea={idea !== undefined || opportunity !== undefined}
    />
  );
};

export const Route = createFileRoute("/_shell/apps/new")({
  // The chat that makes the App is part of the page, docked beside it, as
  // on an App's workspace.
  staticData: { chat: chatPresence.docked },
  validateSearch: (
    search: Record<string, unknown>
  ): { chat?: string; idea?: AppIdea["key"]; opportunity?: string } => {
    // A resumed chat always takes precedence over an example.
    // Clear unused keys explicitly so TanStack Router's merge with raw
    // parent search cannot leak an empty or overridden param to loaderDeps.
    if (typeof search.chat === "string" && search.chat !== "") {
      return { chat: search.chat, idea: undefined, opportunity: undefined };
    }
    if (typeof search.opportunity === "string" && search.opportunity !== "") {
      return {
        chat: undefined,
        idea: undefined,
        opportunity: search.opportunity,
      };
    }
    const idea = appIdeaOf(search.idea);
    return {
      chat: undefined,
      idea: idea?.key,
      opportunity: undefined,
    };
  },
  loaderDeps: ({ search: { opportunity } }) => ({ opportunity }),
  loader: ({ context: { core, identity }, deps: { opportunity } }) => ({
    opportunity:
      opportunity === undefined || !isAdmin(identity.role)
        ? undefined
        : loadFromCore(
            core,
            async (session) => await opportunityOf(session, opportunity)
          ),
  }),
  beforeLoad: ({ context: { identity } }) => {
    if (!canBuild(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/apps", replace: true });
    }
  },
  component: NewAppPage,
});
