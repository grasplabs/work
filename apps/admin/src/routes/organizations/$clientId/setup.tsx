import { createFileRoute, notFound } from "@tanstack/react-router";

import {
  fetchClientMail,
  fetchClientSetup,
  fetchClientHosting,
  fetchHostingUse,
  fetchProvisioningProgress,
} from "../../../admin/deployer-reads.ts";
import { OrgSetup, setupTabs } from "../../../admin/setup.tsx";
import type { SetupTab } from "../../../admin/setup.tsx";
import { fetchClientAiStatus } from "../../../clients/org-functions.ts";

const Setup = () => {
  const { clientId } = Route.useParams();
  const { setup, hosting, progress, mail, aiStatus, hostingUse } =
    Route.useLoaderData();
  const { tab = "status" } = Route.useSearch();
  // Shown whether or not its core answered: being set up, it has none yet.
  return (
    <OrgSetup
      aiStatus={aiStatus}
      clientId={clientId}
      hosting={hosting}
      hostingUse={hostingUse}
      // Another company's Setup starts anew, its AI read for itself.
      key={clientId}
      mail={mail}
      progress={progress}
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
    // Its use, from Cloudflare's analytics, as apart and as seldom.
    const hostingUse = (async () => {
      if (cause === "stay") {
        return null;
      }
      try {
        return await fetchHostingUse({ data });
      } catch {
        return null;
      }
    })();
    // Each on its own: one that fails says so in its place, and the rest
    // of the Setup shows (src/admin/setup.tsx).
    const [setup, hosting, progress, mail] = await Promise.allSettled([
      fetchClientSetup({ data }),
      fetchClientHosting({ data }),
      fetchProvisioningProgress({ data }),
      fetchClientMail({ data }),
    ]);
    if (setup.status === "rejected") {
      return { setup, hosting, progress, mail, aiStatus, hostingUse };
    }
    if (setup.value === null) {
      throw notFound();
    }
    return {
      setup: { status: "fulfilled" as const, value: setup.value },
      hosting,
      progress,
      mail,
      aiStatus,
      hostingUse,
    };
  },
  // Never preloaded (a link pointed at, or focused): its reads are the
  // admin's heaviest, and its tabs are links of their own. It loads once
  // opened.
  preload: false,
  component: Setup,
});
