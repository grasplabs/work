import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AgentsLookPage } from "../agents-look/agents-look-page.tsx";
import { placeOf } from "../agents-look/place.ts";

// Teammates at work, on this branch alone: core's own where it has them,
// else a preview with made-up ones (agents-look/open-teammates.ts). What is
// open is the address, so each can be linked and gone back from.

const AgentsLook = () => {
  const place = Route.useSearch();
  const { port } = Route.useLoaderData();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <AgentsLookPage
      onChat={async () => {
        await navigate({ to: "/" });
      }}
      onGo={async (next) => {
        await navigate({ search: next });
      }}
      place={place}
      port={port}
    />
  );
};

export const Route = createFileRoute("/_shell/agents-look")({
  validateSearch: placeOf,
  loaderDeps: ({ search: { mode } }) => ({ mode }),
  // What is kept changes by itself, in the port it gives: read once.
  staleTime: Number.POSITIVE_INFINITY,
  loader: async ({ context: { core, identity }, deps: { mode } }) => {
    const { openTeammates } = await import("../agents-look/open-teammates.ts");
    return await openTeammates(core, identity, mode);
  },
  component: AgentsLook,
});
