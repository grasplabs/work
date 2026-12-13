import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { NewAgent, NewAgentWaiting } from "../agents/new-agent.tsx";
import type { NewAgentData } from "../agents/new-agent.tsx";
import { chatPresence } from "../chat/chat-presence.ts";
import { loadFromCore } from "../load-from-core.tsx";

const NewAgentPage = () => {
  const { identity } = Route.useRouteContext();
  const { page } = Route.useLoaderData();
  const { template } = Route.useSearch();
  return (
    <NewAgent
      key={template}
      company={isAdmin(identity.role)}
      initialTemplate={template}
      page={page}
      personId={identity.userId}
    />
  );
};

export const Route = createFileRoute("/_shell/agents/new")({
  // The page is a chat with Grasp, so it needs no chat panel beside it.
  staticData: { chat: chatPresence.hidden },
  component: NewAgentPage,
  validateSearch: (search: Record<string, unknown>): { template?: string } => {
    const template = agentTemplates.find(({ key }) => key === search.template);
    return template === undefined ? {} : { template: template.key };
  },
  pendingComponent: NewAgentWaiting,
  // Handed on unawaited: the router starts the page's view transition only
  // once its loader is done, and the Orb glides to the page's head as it is
  // pressed (styles.css `agent-new`), not once core has answered. The page
  // draws its head at once and asks once the read is in (agents/new-agent.tsx).
  loader: ({ context: { core, identity } }) => {
    const admin = isAdmin(identity.role);
    return {
      page: loadFromCore(core, async (session): Promise<NewAgentData> => {
        const [own, setting, managed] = await Promise.all([
          session.connections.ownAgents(),
          session.orgSettings.ownAgents(),
          admin ? session.connections.agents() : [],
        ]);
        return {
          taken: [...managed, ...own].map(({ name }) => name),
          ownOn: setting.on,
        };
      }),
    };
  },
});
