import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { NewAgent } from "../agents/new-agent.tsx";
import type { CatalogApp } from "../agents/setup-model.ts";
import { QuestionSkeleton } from "../agents/skeletons.tsx";

// A new agent: anyone of the company makes one of their own, while the
// company lets them, and its admins one for the company. Anyone who may
// make neither kind is sent to the Agents page. It is made in a chat with
// Grasp, the ask already sent and its questions in the box's place
// (agents/new-agent.tsx); a starting point picked on the empty Agents page
// (`?template=`) is its first answer. No crumbs: the chat takes the card
// from its very top (Ruben, 10 Dec 2026).

const NewAgentPage = () => {
  const { identity } = Route.useRouteContext();
  const { template } = Route.useSearch();
  const { taken, apps, teams, ownOn } = Route.useLoaderData();
  return (
    <NewAgent
      apps={apps}
      company={isAdmin(identity.role)}
      initialTemplate={template}
      own={ownOn}
      personId={identity.userId}
      taken={taken}
      teams={teams}
    />
  );
};

/** New agent before what it offers arrives: the chat's first question, waiting. */
const NewAgentLoading = () => <QuestionSkeleton choices={4} />;

export const Route = createFileRoute("/_shell/agents/new")({
  // The chat has the whole card: it is a task of its own (Ruben, 19 Nov
  // 2026).
  validateSearch: (
    search: Record<string, unknown>
  ): { template?: string | undefined } => {
    const template = agentTemplates.find(({ key }) => key === search.template);
    return template === undefined ? {} : { template: template.key };
  },
  component: NewAgentPage,
  pendingComponent: NewAgentLoading,
  // What the chat offers, each none when core won't say: the names other
  // agents have, the company's and the person's own (core still refuses a
  // name in use), the apps the company offers, connected and working ones
  // marked, and the company's teams. Whether the company lets people have
  // agents of their own: on when core won't say, as core still refuses
  // what it refuses.
  loader: async ({
    context: { core, identity },
  }): Promise<{
    taken: string[];
    apps: CatalogApp[];
    teams: { teamId: string; name: string }[];
    ownOn: boolean;
  }> => {
    const [setting, agents, own, connections, catalog, reach] =
      await Promise.allSettled([
        core.withSession(
          async (session) => await session.orgSettings.ownAgents(),
          undefined,
          { repeatable: true }
        ),
        core.withSession(
          async (session) => await session.connections.agents(),
          undefined,
          { repeatable: true }
        ),
        core.withSession(
          async (session) => await session.connections.ownAgents(),
          undefined,
          { repeatable: true }
        ),
        core.withSession(
          async (session) => await session.connections.list(),
          undefined,
          { repeatable: true }
        ),
        core.withSession(
          async (session) => await session.connections.catalog(),
          undefined,
          { repeatable: true }
        ),
        core.withSession(
          async (session) => await session.connections.stephenReach(),
          undefined,
          { repeatable: true }
        ),
      ]);
    const ownOn = setting.status === "fulfilled" ? setting.value.on : true;
    // Someone who may make neither kind has nothing to make here; an admin
    // makes the company's agents whatever the setting says.
    if (!ownOn && !isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents", replace: true });
    }
    // An agent is given only an app the company offers.
    const entries =
      catalog.status === "fulfilled"
        ? catalog.value.entries.filter(({ offered }) => offered)
        : [];
    const working =
      connections.status === "fulfilled"
        ? connections.value.filter(({ status }) => status === "active")
        : [];
    // The catalog's apps, the connected ones marked with the account they use.
    const apps = entries.map((entry) => {
      const connection = working.find(({ provider }) => provider === entry.id);
      return {
        id: entry.id,
        source: entry.source,
        name: entry.name,
        logo: entry.logo,
        description: entry.description,
        categories: entry.categories,
        connected: connection !== undefined,
        account: connection?.accountName ?? null,
      };
    });
    return {
      taken: [agents, own].flatMap((each) =>
        each.status === "fulfilled" ? each.value.map(({ name }) => name) : []
      ),
      apps,
      teams: reach.status === "fulfilled" ? reach.value.teams : [],
      ownOn,
    };
  },
});
