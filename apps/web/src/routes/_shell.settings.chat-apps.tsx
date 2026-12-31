import { createFileRoute } from "@tanstack/react-router";

import type { Session } from "../core/core.ts";
import { loadFromCore, orNull } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { ChatAppsSettings } from "../settings/chat-apps-settings.tsx";
import { SettingsError } from "../settings/section.tsx";

// Usage may be unavailable without hiding the controls.
const readChatApps = async (session: Session) => {
  const [reach, week] = await Promise.all([
    session.connections.stephenReach(),
    orNull(async () => await session.stephenRequests.week()),
  ]);
  return { reach, week };
};

const ChatApps = () => {
  const page = Route.useLoaderData();
  return page.state === "ready" ? (
    <ChatAppsSettings {...page.data} />
  ) : (
    <NotLoadedState heading="h2" page={page} />
  );
};

const ChatAppsPending = () => (
  <PageSkeletonSettings sections={[2, { rows: 2, variant: "items" }]} />
);

export const Route = createFileRoute("/_shell/settings/chat-apps")({
  pendingComponent: ChatAppsPending,
  errorComponent: SettingsError,
  component: ChatApps,
  loader: async ({ abortController, context: { core } }) =>
    await loadFromCore(core, readChatApps, abortController.signal),
});
