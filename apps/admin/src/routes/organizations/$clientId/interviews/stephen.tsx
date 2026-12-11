import { createFileRoute } from "@tanstack/react-router";

import { InterviewersDoing } from "../../../../admin/interviewers.tsx";
import { useOrganization } from "../../../../admin/organization.tsx";

/** Interviews › Stephen: how he did. */
const Stephen = () => {
  const { view } = useOrganization();
  return <InterviewersDoing view={view} />;
};

export const Route = createFileRoute(
  "/organizations/$clientId/interviews/stephen"
)({
  component: Stephen,
});
