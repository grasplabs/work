import { createFileRoute } from "@tanstack/react-router";

import { fetchOrganizationTrail } from "../../../admin/deployer-reads.ts";
import { OrgLog } from "../../../admin/org-log.tsx";
import { useOrganization } from "../../../admin/organization.tsx";

const Log = () => (
  <OrgLog trail={Route.useLoaderData()} view={useOrganization().view} />
);

/**
 * An organization's Log (src/admin/org-log.tsx): what happened at the
 * company, as its core answered, and what Grasp did to it in this admin,
 * as the admin's audit log recorded it (`fetchOrganizationTrail`).
 */
export const Route = createFileRoute("/organizations/$clientId/log")({
  loader: async ({ params }) =>
    await fetchOrganizationTrail({ data: { clientId: params.clientId } }),
  component: Log,
});
