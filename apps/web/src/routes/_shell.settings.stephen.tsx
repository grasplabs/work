import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import type { Session } from "../core.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore, orNull } from "../load-from-core.tsx";
import { SettingsError } from "../settings/section.tsx";
import { StephenSettings } from "../settings/stephen-settings.tsx";

// Usage and workflows may each be unavailable without hiding the controls.
const readFirstAccess = async (session: Session) => {
  const [reach, classes, week, workflows] = await Promise.all([
    session.connections.stephenReach(),
    session.connections.toolClasses(),
    orNull(async () => await session.stephenRequests.week()),
    orNull(async () => await session.workflowResources.askableWorkflows()),
  ]);
  return { reach, classes, week, workflows };
};

const Stephen = () => {
  const page = Route.useLoaderData();
  return page.state === "ready" ? (
    <StephenSettings {...page.data} />
  ) : (
    <NotLoadedState heading="h2" page={page} />
  );
};

const StephenPending = () => (
  <PageSkeletonSettings sections={[1, { rows: 2, variant: "items" }, 6]} />
);

export const Route = createFileRoute("/_shell/settings/stephen")({
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  pendingComponent: StephenPending,
  errorComponent: SettingsError,
  component: Stephen,
  loader: async ({ abortController, context: { core } }) =>
    await loadFromCore(core, readFirstAccess, abortController.signal),
});
