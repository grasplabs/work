import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import {
  OpportunitiesPending,
  readOpportunities,
} from "../brain/opportunities-frame.tsx";
import { OpportunitiesPage } from "../brain/opportunities-page.tsx";

// Brain › Opportunities: what Grasp could automate or improve, from how the
// company's teams describe their work, for admins (GRA-1750).

const Opportunities = () => {
  const router = useRouter();
  return (
    <OpportunitiesPage
      read={Route.useLoaderData()}
      reread={async () => {
        // This page alone: the Brain's own read stays as it is.
        await router.invalidate({
          filter: (match) => match.routeId === Route.id,
          sync: true,
        });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/opportunities")({
  // Only the organization's admins: anyone else who follows a link here
  // goes to the Brain. Core refuses them all the same; this only spares
  // them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/brain", replace: true });
    }
  },
  pendingComponent: OpportunitiesPending,
  component: Opportunities,
  loader: async ({ abortController, context: { core } }) =>
    await readOpportunities(core, abortController.signal),
});
