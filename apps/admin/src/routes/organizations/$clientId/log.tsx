import { createFileRoute } from "@tanstack/react-router";

import { fetchOrganizationAdded } from "../../../admin/deployer-reads.ts";
import { OrgLog } from "../../../admin/org-log.tsx";
import { useOrganization } from "../../../admin/organization.tsx";

const Log = () => {
  const { admin, view } = useOrganization();
  return (
    <OrgLog
      addedAt={Route.useLoaderData()}
      clientId={admin.client.id}
      view={view}
    />
  );
};

/**
 * An organization's Log (src/admin/org-log.tsx): what happened at the
 * company, as its core answered, and when Grasp added it, as the deployer's
 * audit log recorded it (`fetchOrganizationAdded`). What
 * staff search or choose in it stays in the page, never in its address.
 */
export const Route = createFileRoute("/organizations/$clientId/log")({
  loader: async ({ params }) =>
    await fetchOrganizationAdded({ data: { clientId: params.clientId } }),
  component: Log,
});
