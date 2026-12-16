import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { InterviewPeople } from "../../../../admin/interviews.tsx";
import { useOrganization } from "../../../../admin/organization.tsx";
import { showOf } from "../../../../admin/people-filter.ts";
import type { PersonShow } from "../../../../admin/people-filter.ts";

/** Who the list shows, in the address: a state, and one team. */
interface PeopleSearch {
  show?: PersonShow;
  team?: string;
}

/** Interviews › People: everyone by name, with their interview's numbers. */
const People = () => {
  const { view, admin } = useOrganization();
  const { show = "all", team } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <InterviewPeople
      clientId={admin.client.id}
      filter={{ show, team }}
      links={admin.snapshot.links}
      onFilterChange={(next) => {
        void navigate({
          replace: true,
          search: {
            ...(next.show === "all" ? {} : { show: next.show }),
            ...(next.team === undefined ? {} : { team: next.team }),
          },
        });
      }}
      view={view}
    />
  );
};

export const Route = createFileRoute(
  "/organizations/$clientId/interviews/people"
)({
  // A state that isn't one shows everyone; an id of digits comes parsed as a number.
  validateSearch: (search: Record<string, unknown>): PeopleSearch => {
    const show = showOf(search.show);
    const { team } = search;
    let teamId: string | undefined;
    if (typeof team === "number") {
      teamId = String(team);
    } else if (typeof team === "string" && team !== "") {
      teamId = team;
    }
    return {
      ...(show === undefined ? {} : { show }),
      ...(teamId === undefined ? {} : { team: teamId }),
    };
  },
  component: People,
});
