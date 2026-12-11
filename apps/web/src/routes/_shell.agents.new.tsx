import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { agentTemplateOf } from "../agents/agent-templates.ts";
import { NewAgentWorkspace } from "../agents/new-agent.tsx";
import { chatPresence } from "../chat/chat-presence.ts";

// New agent (agents/new-agent.tsx): the agent's card taking
// shape on the left, Grasp's own chat docked beside it, which makes the
// agent (core's agentSetup). A starting point picked on the empty Agents
// page (`?template=`) puts its first sentence in the chat's box. Anyone
// who may make neither an agent of their own nor one for the company is
// sent to the Agents page.

const NewAgentPage = () => {
  const { template, chat } = Route.useSearch();
  return <NewAgentWorkspace chat={chat} template={template} />;
};

export const Route = createFileRoute("/_shell/agents/new")({
  // The chat that makes the agent is part of the page, docked beside it.
  staticData: { chat: chatPresence.docked },
  validateSearch: (
    search: Record<string, unknown>
  ): { template?: string | undefined; chat?: string | undefined } => ({
    // A starting point (agent-templates.ts), by its key.
    template:
      typeof search.template === "string"
        ? agentTemplateOf(search.template)?.key
        : undefined,
    // The chat a question here started, kept over a reload.
    chat: typeof search.chat === "string" ? search.chat : undefined,
  }),
  // Whether the company lets people have agents of their own: on when
  // core won't say, as core still refuses what it refuses. An admin makes
  // the company's agents whatever the setting says.
  loader: async ({ context: { core, identity } }): Promise<void> => {
    if (isAdmin(identity.role)) {
      return;
    }
    const on = await core
      .withSession(
        async (session) => await session.orgSettings.ownAgents(),
        undefined,
        { repeatable: true }
      )
      .then((setting) => setting.on)
      .catch(() => true);
    if (!on) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents", replace: true });
    }
  },
  component: NewAgentPage,
});
