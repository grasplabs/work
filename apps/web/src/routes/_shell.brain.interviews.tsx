import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import {
  InterviewsFrame,
  InterviewsLoading,
} from "../brain/interviews-loading.tsx";
import { readInterviews } from "../brain/interviews-read.ts";
import { InterviewsPanel } from "../brain/interviews.tsx";

// Brain › Interviews, for the organization's admins: where the
// onboarding's interviews stand, team by team, and what of them needs the
// admin (brain/interviews.tsx). Core refuses it all to anyone who isn't
// an admin.

const Interviews = () => {
  const router = useRouter();
  return (
    <InterviewsFrame>
      <InterviewsPanel
        loaded={Route.useLoaderData()}
        reread={async () => {
          // This page alone, waited for: a change shows once it is read
          // again. The Brain's own read stays as it is.
          await router.invalidate({
            filter: (match) => match.routeId === Route.id,
            sync: true,
          });
        }}
      />
    </InterviewsFrame>
  );
};

export const Route = createFileRoute("/_shell/brain/interviews")({
  // Anyone else who follows a link here goes to the Brain: core refuses
  // them all the same, this only spares them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/brain", replace: true });
    }
  },
  pendingComponent: InterviewsLoading,
  component: Interviews,
  loader: async ({ abortController, context: { core } }) =>
    await readInterviews(core, abortController.signal),
});
