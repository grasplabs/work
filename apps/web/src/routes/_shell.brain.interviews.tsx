import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import {
  InterviewsFrame,
  InterviewsLoading,
} from "../brain/interviews-loading.tsx";
import { readInterviews } from "../brain/interviews-read.ts";
import { InterviewsPanel } from "../brain/interviews.tsx";
import { useReread } from "../core/use-reread.ts";

// Brain › Interviews, for the organization's admins: where the
// onboarding's interviews stand, team by team, and what of them needs the
// admin (brain/interviews.tsx). Core refuses it all to anyone who isn't
// an admin.

const Interviews = () => {
  const reread = useReread(Route.id);
  return (
    <InterviewsFrame>
      <InterviewsPanel loaded={Route.useLoaderData()} reread={reread} />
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
