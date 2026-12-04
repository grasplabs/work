import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { NodeStudio } from "../workflows/nodes/studio.tsx";

// The node studio (concept/workflow-nodes only, never merged): every kind
// of workflow step, its card and its setup panel, in the directions drawn
// for it. `?node=` picks the step, `?v=` the direction.

const NodesPage = () => {
  const { node, v } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <NodeStudio
      direction={v}
      node={node}
      onChoose={(next) => {
        void navigate({ search: next, replace: true });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/workflows/nodes")({
  staticData: { chat: chatPresence.hidden },
  validateSearch: (
    search: Record<string, unknown>
  ): { node?: string; v?: string } => ({
    ...(typeof search.node === "string" ? { node: search.node } : {}),
    ...(typeof search.v === "string" ? { v: search.v } : {}),
  }),
  component: NodesPage,
});
