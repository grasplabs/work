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
  const { template, chat } = Route.useSearch();
  return (
    <NewAgent
      chat={chat}
      company={isAdmin(identity.role)}
      page={page}
      template={template}
    />
  );
};

export const Route = createFileRoute("/_shell/agents/new")({
  // The page is itself the chat, so it has none beside it.
  staticData: { chat: chatPresence.hidden },
  component: NewAgentPage,
  validateSearch: (
    search: Record<string, unknown>
  ): { template?: string; chat?: string } => {
    // The chat that began always goes before what to start from.
    if (typeof search.chat === "string" && search.chat !== "") {
      return { chat: search.chat };
    }
    const template = agentTemplates.find(({ key }) => key === search.template);
    return template === undefined ? {} : { template: template.key };
  },
  // Handed on unawaited: the router starts the page's view transition only
  // once its loader is done, and the Orb glides to the stage center as it is
  // pressed (styles.css `agent-new`), not once core has answered. The page
  // draws its living Orb at once and its first words once core has answered
  // (agents/new-agent.tsx).
  loader: ({ context: { core } }) => ({
    page: loadFromCore(core, async (session): Promise<NewAgentData> => {
      const [setting, connectors] = await Promise.all([
        session.orgSettings.ownAgents(),
        // Non-fatal: setup still works cleanly if catalog or connections fail.
        Promise.allSettled([
          Promise.resolve().then(
            async () => await session.connections.catalog()
          ),
          Promise.resolve().then(async () => await session.connections.list()),
        ]),
      ]);
      const [catalogResult, listResult] = connectors;
      const entries =
        catalogResult.status === "fulfilled" ? catalogResult.value.entries : [];
      const listed = listResult.status === "fulfilled" ? listResult.value : [];
      return {
        ownOn: setting.on,
        connectors: pickSetupConnectors(entries, listed),
      };
    }),
  }),
});
