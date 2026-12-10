import type { BrainEntityRef } from "@grasp-os/shared/brain-memories";
import { createFileRoute, useRouteContext } from "@tanstack/react-router";

import { MemoriesPage } from "../brain/memories-page.tsx";
import { decidesRequests } from "../inbox/waiting.ts";

// Brain › Memories: a shelf of what the new Brain remembers that the
// person may read, and each thing's document, with where each memory
// came from and the facts sources disagree on (GRA-1746). The person's
// teams are whom they may share a memory of their own with (GRA-1815).
// An entity in the address shows its document, as a card or the Sources
// page links to one (GRA-1991): it reads it as the person may read it
// now, so an address names nothing they may not see.

interface MemoriesSearch {
  store?: BrainEntityRef["store"];
  entity?: string;
}

const Memories = () => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const { store, entity } = Route.useSearch();
  return (
    <MemoriesPage
      decides={decidesRequests(identity)}
      teams={identity.teams}
      {...(store === undefined || entity === undefined
        ? {}
        : { open: { store, id: entity } })}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/memories")({
  validateSearch: (search: Record<string, unknown>): MemoriesSearch => {
    const store = (["own", "shared"] as const).find(
      (each) => each === search.store
    );
    return {
      ...(store === undefined ? {} : { store }),
      ...(typeof search.entity === "string" && search.entity !== ""
        ? { entity: search.entity }
        : {}),
    };
  },
  component: Memories,
});
