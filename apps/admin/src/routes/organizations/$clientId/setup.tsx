import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import { OrgSetup, setupTabs } from "../../../admin/setup.tsx";
import type { SetupTab } from "../../../admin/setup.tsx";
import {
  fetchClientAiStatus,
  fetchClientSetup,
} from "../../../clients/functions.ts";
import {
  fetchClientHosting,
  fetchProvisioningProgress,
} from "../../../hosting/functions.ts";

/** The organization's page, whose read of its core the Setup shows how Stephen fares from. */
const organization = getRouteApi("/organizations/$clientId");

const Setup = () => {
  const { clientId } = Route.useParams();
  const { setup, hosting, progress, aiStatus } = Route.useLoaderData();
  const opened = organization.useLoaderData();
  const { tab = "status" } = Route.useSearch();
  if (opened.state !== "open") {
    // An offboarded organization's page shows no section.
    return null;
  }
  // Shown whether or not its core answered: being set up, it has none yet.
  return (
    <OrgSetup
      aiStatus={aiStatus}
      clientId={clientId}
      hosting={hosting}
      // Another company's Setup starts anew, its AI read for itself.
      key={clientId}
      progress={progress}
      read={opened.read}
      setup={setup}
      tab={tab}
    />
  );
};

/**
 * An organization's Setup: its own Grasp as this admin runs it, and
 * what someone at Grasp does to it (src/admin/setup.tsx), on the tab its
 * search names, how it stands first. Where the admin's own client page
 * (`/clients/$clientId`) was.
 */
export const Route = createFileRoute("/organizations/$clientId/setup")({
  // Being set up, or not answering, its core has nothing for it: it shows from what the admin recorded.
  staticData: { withoutCore: true },
  // A tab it doesn't have is left out: the router keeps what this doesn't name.
  validateSearch: (search: Record<string, unknown>): { tab?: SetupTab } => {
    const tab = setupTabs.find((each) => each === search.tab);
    return { tab: tab === "status" ? undefined : tab };
  },
  loader: async ({ params, cause }) => {
    const data = { clientId: params.clientId };
    // Not awaited: a slow or unreachable core never holds up the Setup,
    // and a read that fails shows as unknown. Not asked again when the
    // Setup open reads itself again (`stay`), as each step of a deploy is
    // written: it keeps the answer it opened with.
    const aiStatus = (async () => {
      if (cause === "stay") {
        return null;
      }
      try {
        return await fetchClientAiStatus({ data });
      } catch {
        return null;
      }
    })();
    // Each on its own: one that fails says so in its place, and the rest
    // of the Setup shows (src/admin/setup.tsx).
    const [setup, hosting, progress] = await Promise.allSettled([
      fetchClientSetup({ data }),
      fetchClientHosting({ data }),
      fetchProvisioningProgress({ data }),
    ]);
    if (setup.status === "rejected") {
      return { setup, hosting, progress, aiStatus };
    }
    if (setup.value === null) {
      throw notFound();
    }
    return {
      setup: { status: "fulfilled" as const, value: setup.value },
      hosting,
      progress,
      aiStatus,
    };
  },
  // Never preloaded (a link pointed at, or focused): its reads are the
  // admin's heaviest, and its tabs are links of their own. It loads once
  // opened.
  preload: false,
  component: Setup,
});
