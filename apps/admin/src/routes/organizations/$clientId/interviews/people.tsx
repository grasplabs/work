import { createFileRoute } from "@tanstack/react-router";

import { InterviewPeople } from "../../../../admin/interviews.tsx";
import { useOrganization } from "../../../../admin/organization.tsx";

/** Interviews › People: everyone by name, with their interview's numbers. */
const People = () => {
  const { view, admin } = useOrganization();
  return (
    <InterviewPeople
      clientId={admin.client.id}
      links={admin.snapshot.links}
      view={view}
    />
  );
};

export const Route = createFileRoute(
  "/organizations/$clientId/interviews/people"
)({
  component: People,
});
