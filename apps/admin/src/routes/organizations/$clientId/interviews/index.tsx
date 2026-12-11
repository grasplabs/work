import { createFileRoute } from "@tanstack/react-router";

import { InterviewTeams } from "../../../../admin/interviews.tsx";
import { useOrganization } from "../../../../admin/organization.tsx";

/** The team that is open, in the address. */
interface TeamsSearch {
  team?: string;
}

/** Interviews › Teams: where every team stands, or one team whole. */
const Teams = () => {
  const { view, admin } = useOrganization();
  const { team } = Route.useSearch();
  // Titles are on the company's list, which the model's people don't carry.
  const titles = new Map(
    (admin.snapshot.roster?.people ?? []).map((person) => [
      person.id,
      person.title,
    ])
  );
  return (
    <InterviewTeams
      clientId={admin.client.id}
      team={team}
      titles={titles}
      view={view}
    />
  );
};

export const Route = createFileRoute("/organizations/$clientId/interviews/")({
  // An id of digits comes parsed as a number.
  validateSearch: (search: Record<string, unknown>): TeamsSearch => {
    const { team } = search;
    if (typeof team === "number") {
      return { team: String(team) };
    }
    return typeof team === "string" && team !== "" ? { team } : {};
  },
  component: Teams,
});
