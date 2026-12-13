import {
  createFileRoute,
  useNavigate,
  useRouteContext,
} from "@tanstack/react-router";

import { MemoriesPage } from "../brain/memories-page.tsx";
import {
  memoriesSearch,
  memoriesSearchOf,
  memoriesViewOf,
} from "../brain/memories-view.ts";

// Brain › Memories: a shelf of what the new Brain remembers that the
// person may read, each thing open in the page's panel with where each
// memory came from (GRA-1746), and To check: the facts sources disagree on
// that are the person's to settle, settled one after another. The
// person's teams are whom they may share a memory of their own with
// (GRA-1815). The address names the pill (`view`) and the entity open
// (`store`, `entity`), as a card or the Sources page links to one
// (GRA-1991): it reads it as the person may read it now, so an address
// names nothing they may not see.

const Memories = () => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const navigate = useNavigate();
  return (
    <MemoriesPage
      onView={(view, replace) => {
        void navigate({
          to: "/brain/memories",
          search: memoriesSearch(view),
          ...(replace === true ? { replace } : {}),
        });
      }}
      teams={identity.teams}
      view={memoriesViewOf(Route.useSearch())}
      viewer={identity}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/memories")({
  validateSearch: memoriesSearchOf,
  component: Memories,
});
