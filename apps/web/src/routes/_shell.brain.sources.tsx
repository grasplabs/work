import { isAdmin } from "@grasp-os/shared/roles";
import {
  createFileRoute,
  useNavigate,
  useRouteContext,
} from "@tanstack/react-router";

import { useBrainData } from "../brain/brain-data.ts";
import { SourcesPage } from "../brain/sources-page.tsx";
import { searchOf, sourcesSearchOf, viewOf } from "../brain/sources-view.ts";

// Brain › Sources: every source the person may read, of every kind, on a
// shelf per who the Brain may answer with it for, and its search
// (GRA-1734). The address names the shelf (`scope`) and the source open
// in the inspector at a version (`producer`, `id`, `version`), so a link
// opens it; whether the person may read it is core's to answer as the
// inspector asks. The Brain's own sources and the connections are the
// ones the brain's layout already read (`brain.read`).

const Sources = () => {
  const { workspace } = useBrainData();
  const { identity } = useRouteContext({ from: "/_shell" });
  const navigate = useNavigate();
  return (
    <SourcesPage
      admin={isAdmin(identity.role)}
      connections={workspace.connections.filter(
        ({ status }) => status === "connected"
      )}
      onView={(view, replace) => {
        void navigate({
          to: "/brain/sources",
          search: searchOf(view),
          ...(replace === true ? { replace } : {}),
        });
      }}
      sources={workspace.sources}
      teams={identity.teams}
      view={viewOf(Route.useSearch())}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/sources")({
  validateSearch: sourcesSearchOf,
  component: Sources,
});
