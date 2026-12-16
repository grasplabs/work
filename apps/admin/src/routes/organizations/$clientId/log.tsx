import { createFileRoute } from "@tanstack/react-router";

import { fetchOrganizationTrail } from "../../../admin/deployer-reads.ts";
import { OrgLog } from "../../../admin/org-log.tsx";
import { useOrganization } from "../../../admin/organization.tsx";

const Log = () => {
  const { admin, view } = useOrganization();
  return (
    <OrgLog
      clientId={admin.client.id}
      trail={Route.useLoaderData()}
      view={view}
    />
  );
};

/**
 * An organization's Log (src/admin/org-log.tsx): what happened at the
 * company, as its core answered, and what Grasp did to it in this admin,
 * as the admin's audit log recorded it (`fetchOrganizationTrail`). What
 * staff search or choose in it stays in the page, never in its address.
 */
export const Route = createFileRoute("/organizations/$clientId/log")({
  loader: async ({ params }) =>
    await fetchOrganizationTrail({ data: { clientId: params.clientId } }),
  component: Log,
});
