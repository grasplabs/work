import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { pickSetupConnectors } from "../agents/new-agent-connectors.ts";
import { NewAgent } from "../agents/new-agent.tsx";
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
  // Full-screen guided onboarding stage, so it needs no chat panel beside it.
  staticData: { chat: chatPresence.hidden },
  component: NewAgentPage,
  validateSearch: (search: Record<string, unknown>): { template?: string } => {
    const template = agentTemplates.find(({ key }) => key === search.template);
    return template === undefined ? {} : { template: template.key };
  },
  // Handed on unawaited: the router starts the page's view transition only
  // once its loader is done, and the Orb glides to the stage center as it is
  // pressed (styles.css `agent-new`), not once core has answered. The page
  // draws its top bar and living Orb at once and shows the guided steps once
  // core has answered (agents/new-agent.tsx).
  loader: ({ context: { core, identity } }) => {
    const admin = isAdmin(identity.role);
    return {
      page: loadFromCore(core, async (session): Promise<NewAgentData> => {
        const [own, setting, managed, connectors] = await Promise.all([
          session.connections.ownAgents(),
          session.orgSettings.ownAgents(),
          admin ? session.connections.agents() : [],
          // Non-fatal: setup still works cleanly if catalog or connections fail.
          Promise.allSettled([
            Promise.resolve().then(
              async () => await session.connections.catalog()
            ),
            Promise.resolve().then(
              async () => await session.connections.list()
            ),
          ]),
        ]);
        const [catalogResult, listResult] = connectors;
        const entries =
          catalogResult.status === "fulfilled"
            ? catalogResult.value.entries
            : [];
        const listed =
          listResult.status === "fulfilled" ? listResult.value : [];
        return {
          taken: [...managed, ...own].map(({ name }) => name),
          ownOn: setting.on,
          connectors: pickSetupConnectors(entries, listed),
        };
      }),
    };
  },
});
