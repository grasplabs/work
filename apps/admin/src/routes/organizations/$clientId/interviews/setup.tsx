import { createFileRoute } from "@tanstack/react-router";

import { InterviewersSetup } from "../../../../admin/interviewers.tsx";
import { useOrganization } from "../../../../admin/organization.tsx";

/** Interviews › Stephen’s setup: how Stephen is set up here. */
const Setup = () => {
  const { view, admin } = useOrganization();
  return (
    <InterviewersSetup
      clientId={admin.client.id}
      setupRead={admin.snapshot.setup}
      view={view}
    />
  );
};

export const Route = createFileRoute(
  "/organizations/$clientId/interviews/setup"
)({
  component: Setup,
});
