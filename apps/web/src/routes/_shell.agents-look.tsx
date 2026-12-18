import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AgentsLookPage } from "../agents-look/agents-look-page.tsx";
import type { AgentsLookPlace } from "../agents-look/agents-look-page.tsx";
import { createPreviewPort } from "../agents-look/preview-port.ts";

// A preview for this branch alone: teammates as a messenger has people,
// with made-up content (agents-look/agents-look-page.tsx). What is open is
// the address, so each can be linked and gone back from; what changes in it
// is kept until the page is loaded again.

const port = createPreviewPort();

const views = ["company", "directory", "new"] as const;

const AgentsLook = () => {
  const place = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <AgentsLookPage
      onGo={(next) => {
        void navigate({ search: next });
      }}
      place={place}
      port={port}
    />
  );
};

export const Route = createFileRoute("/_shell/agents-look")({
  validateSearch: (search: Record<string, unknown>): AgentsLookPlace => {
    const view = views.find((each) => each === search.view);
    return {
      ...(typeof search.item === "string" ? { item: search.item } : {}),
      ...(view === undefined ? {} : { view }),
      ...(typeof search.for === "string" ? { for: search.for } : {}),
    };
  },
  component: AgentsLook,
});
