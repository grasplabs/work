import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { loadFromCore } from "../core/load-from-core.tsx";
import { CalmPage } from "../frame/calm-page.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { EventSourcesSettings } from "../settings/event-sources.tsx";
import { WebhooksHeader } from "../settings/webhooks-header.tsx";

// Workflows › Webhooks, for the organization's admins: the event sources
// outside systems send events to (settings/event-sources.tsx), which stays
// mounted whatever the list's read came to, so a secret just shown outlives
// a read after it that fails. Core checks the role on every call.

const WebhooksPage = () => (
  <CalmPage>
    <EventSourcesSettings page={Route.useLoaderData()} />
  </CalmPage>
);

/** The header, and the webhooks' card waiting. */
const WebhooksPending = () => (
  <CalmPage>
    <WebhooksHeader />
    <PageSkeletonSettings
      sections={[{ rows: 3, title: false, variant: "items" }]}
    />
  </CalmPage>
);

export const Route = createFileRoute("/_shell/workflows/webhooks")({
  // Only the organization's admins manage webhooks: anyone else who
  // follows a link here goes to the Workflows. Core refuses them all the
  // same; this only spares them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/workflows", replace: true });
    }
  },
  pendingComponent: WebhooksPending,
  component: WebhooksPage,
  // One read: each source comes with the workflows it starts.
  loader: async ({ context: { core } }) =>
    await loadFromCore(
      core,
      async (session) => await session.workflowResources.sources.list()
    ),
});
