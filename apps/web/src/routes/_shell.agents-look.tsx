import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AgentsLookPage } from "../agents-look/agents-look-page.tsx";
import { createPreviewPort } from "../agents-look/preview-port.ts";

// A preview for this branch alone: teammates beside Home's contrast tray,
// with made-up content (agents-look/agents-look-page.tsx). What is in the
// tray is the address, so each can be linked; what changes in it is kept
// until the page is loaded again.

interface AgentsLookSearch {
  item?: string;
  playbook?: boolean;
}

const port = createPreviewPort();

const AgentsLook = () => {
  const { item, playbook } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <AgentsLookPage
      leave={{
        brain: () => {
          void navigate({ to: "/brain/skills" });
        },
        workflows: () => {
          void navigate({ to: "/workflows" });
        },
      }}
      onGo={(next) => {
        void navigate({
          replace: true,
          search: { item: next.item, playbook: next.playbook },
        });
      }}
      place={{ item, playbook }}
      port={port}
    />
  );
};

export const Route = createFileRoute("/_shell/agents-look")({
  validateSearch: (search: Record<string, unknown>): AgentsLookSearch => ({
    ...(typeof search.item === "string" ? { item: search.item } : {}),
    ...(search.playbook === true ? { playbook: true } : {}),
  }),
  component: AgentsLook,
});
