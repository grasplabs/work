import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import { InterviewsLoading } from "../settings/interviews-loading.tsx";
import { readInterviews } from "../settings/interviews-read.ts";
import { InterviewsPanel } from "../settings/interviews.tsx";
import { SettingsError } from "../settings/section.tsx";

// Settings › Interviews, for the organization's admins: where the
// onboarding's interviews stand, team by team, and what of them needs the
// admin (settings/interviews.tsx). Core refuses it all to anyone who isn't
// an admin.

const Interviews = () => {
  const router = useRouter();
  return (
    <InterviewsPanel
      loaded={Route.useLoaderData()}
      reread={async () => {
        // This page alone, waited for: a change shows once it is read again.
        await router.invalidate({
          filter: (match) => match.routeId === Route.id,
          sync: true,
        });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/settings/interviews")({
  // Anyone else who follows a link here goes to their own settings: core
  // refuses them all the same, this only spares them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  pendingComponent: InterviewsLoading,
  errorComponent: SettingsError,
  component: Interviews,
  loader: async ({ abortController, context: { core } }) =>
    await readInterviews(core, abortController.signal),
});
