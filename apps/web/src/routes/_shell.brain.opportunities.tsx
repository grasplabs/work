import { isAdmin } from "@grasp-os/shared/roles";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";

import {
  OpportunitiesPending,
  readOpportunities,
} from "../brain/opportunities-frame.tsx";
import { OpportunitiesPage } from "../brain/opportunities-page.tsx";
import { opportunitiesSearchOf } from "../brain/opportunities-view.ts";

// Brain › Opportunities: what Grasp could automate or improve, from how the
// company's teams describe their work, for admins (GRA-1750).

const Opportunities = () => {
  const router = useRouter();
  const navigate = useNavigate();
  const { opportunity } = opportunitiesSearchOf(Route.useSearch());
  return (
    <OpportunitiesPage
      onOpen={(routine, replace) => {
        void navigate({
          to: "/brain/opportunities",
          search: routine === undefined ? {} : { opportunity: routine },
          ...(replace === true ? { replace } : {}),
        });
      }}
      opened={opportunity}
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
  validateSearch: opportunitiesSearchOf,
  pendingComponent: OpportunitiesPending,
  component: Opportunities,
  loader: async ({ abortController, context: { core } }) =>
    await readOpportunities(core, abortController.signal),
});
