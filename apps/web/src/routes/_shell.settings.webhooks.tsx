import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import {
  EventSourcesSettings,
  sourceStartsOf,
} from "../settings/event-sources.tsx";
import { SettingsError } from "../settings/section.tsx";

// Settings › Incoming events (at /settings/webhooks, kept for links), for
// the organization's admins: the event sources outside systems send
// events to (settings/event-sources.tsx), which stays mounted whatever the
// list's read came to, so a secret just shown outlives a read after it that
// fails. Core checks the role on every call.

const IncomingEventsPage = () => {
  const { sources, starts } = Route.useLoaderData();
  return <EventSourcesSettings page={sources} starts={starts} />;
};

/** The sources' card, as tall as its empty state. */
const IncomingEventsPending = () => (
  <PageSkeletonSettings help={false} sections={[3]} />
);

export const Route = createFileRoute("/_shell/settings/webhooks")({
  // Its loader reads with the sources' reads (settings/event-sources.tsx), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  // Only the organization's admins manage sources: anyone else who
  // follows a link here goes to their own settings. Core refuses them all
  // the same; this only spares them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  pendingComponent: IncomingEventsPending,
  errorComponent: SettingsError,
  component: IncomingEventsPage,
  loader: async ({ context: { core }, preload }) => {
    const sources = await loadFromCore(
      core,
      async (session) => await session.workflowResources.sources.list(),
      undefined,
      preload
    );
    // The workflows each listed source starts: read once for the page.
    const starts =
      sources.state === "ready"
        ? await sourceStartsOf(core, sources.data, preload)
        : sources;
    return { sources, starts };
  },
});
