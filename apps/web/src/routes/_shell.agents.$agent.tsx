import { firstAgentId } from "@grasp-os/shared/agents";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Container } from "@grasp-os/ui/components/container";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { AgentPage } from "../agents/agent-page.tsx";
import type { FirstAgentAccess } from "../agents/agent-page.tsx";
import { SettingsSkeleton } from "../agents/skeletons.tsx";
import { agentTabOf } from "../agents/tabs.tsx";
import type { AgentTab } from "../agents/tabs.tsx";
import { agentInstructionsFor } from "../agents/unsaved-instructions.ts";
import type { Session } from "../core.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { loadFromCore, orNull } from "../load-from-core.tsx";

// One agent's page (agents/agent-page.tsx): one of the company's for its
// admins, or the person's own for them alone. Anyone else is sent to the
// Agents page.
// Its tab is in the address, so a link can lead to an agent's access or
// its schedule.

/**
 * The first agent's access, as Settings › Stephen reads it: its reach and
 * the company's classes, with how it is doing and the workflows people
 * start by asking it, each of those two read on its own so the rest
 * shows when either can't be.
 */
const readFirstAccess = async (session: Session): Promise<FirstAgentAccess> => {
  const [reach, classes, week, workflows] = await Promise.all([
    session.connections.stephenReach(),
    session.connections.toolClasses(),
    orNull(async () => await session.stephenRequests.week()),
    orNull(async () => await session.workflowResources.askableWorkflows()),
  ]);
  return { reach, classes, week, workflows };
};

/**
 * The agent `agentId` with its settings and wake-ups: null where core
 * refuses it to the person, who then isn't its owner or the company's
 * admin (`role.forbidden`, whatever the ID).
 */
const readAgent = async (session: Session, agentId: string) => {
  try {
    return await session.connections.agent(agentId);
  } catch (error) {
    if (roleErrors.codeOf(error) === "role.forbidden") {
      return null;
    }
    throw error;
  }
};

const AgentRoutePage = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { tab } = Route.useSearch();
  const { identity } = Route.useRouteContext();
  const crumbs = [{ label: t`Agents`, to: "/agents" as const }];
  if (page.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[...crumbs, { label: t`Agent` }]}
        notFound={t`Agent not found`}
        page={page}
      />
    );
  }
  if (page.data === null) {
    // Never shown: the loader leads such a read to the Agents page.
    return null;
  }
  const {
    agent,
    teams,
    people,
    models,
    firstAccess,
    instructions,
    unsaved,
    documents,
    apps,
  } = page.data;
  const mine = agent.ownerId !== null;
  return (
    <>
      <SiteHeader crumbs={[...crumbs, { label: agent.name }]} />
      <AgentPage
        agent={agent}
        apps={apps}
        documents={documents}
        editable={mine || isAdmin(identity.role)}
        instructions={instructions}
        unsaved={unsaved}
        first={agent.id === firstAgentId}
        key={agent.id}
        models={models}
        people={people}
        settings={agent.settings ?? undefined}
        tab={agentTabOf(tab)}
        teams={teams}
        userId={identity.userId}
        firstAccess={firstAccess}
        wakes={agent.wakes}
      />
    </>
  );
};

/**
 * An agent's page before it arrives: its crumbs, then a settings page's
 * skeleton in the page's own column, as #2503 has it: seven rows and one.
 */
const AgentLoading = () => {
  const { t } = useLingui();
  return (
    <>
      <SiteHeader
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`Agent` }]}
      />
      <AppShellPage>
        <Container size="sm">
          <SettingsSkeleton sections={[7, 1]} />
        </Container>
      </AppShellPage>
    </>
  );
};

export const Route = createFileRoute("/_shell/agents/$agent")({
  pendingComponent: AgentLoading,
  component: AgentRoutePage,
  validateSearch: (
    search: Record<string, unknown>
  ): { tab?: AgentTab | undefined } =>
    search.tab === undefined ? {} : { tab: agentTabOf(search.tab) },
  loader: async ({ context: { core, identity }, params: { agent: id } }) => {
    // Every read at once, none waiting on another. The company's agents
    // are its admins' to read, and anyone else has only their own: core
    // refuses them the rest. Settings › Stephen is its admins' too, and
    // all of it is the first agent's page.
    const admin = isAdmin(identity.role);
    const first = admin && id === firstAgentId;
    const page = await loadFromCore(core, async (session) => {
      const [[agent, firstAccess], read] = await Promise.all([
        Promise.all([
          readAgent(session, id),
          first ? readFirstAccess(session) : undefined,
        ]),
        // Each of these not shown when core won't say it, and the page
        // still shows the agent.
        Promise.allSettled([
          // Settings › Stephen's teams, which name an agent's audience:
          // none for a person's own agent, which has no audience.
          admin && !first ? session.connections.stephenReach() : undefined,
          // The models an agent can be given: none, and an agent then
          // keeps the one it has.
          session.chats.offered(),
          // The people a wake-up can work for.
          session.members.list(),
          session.connections.agentDocuments(id),
          session.connections.agentApps(id),
          session.connections.catalog(),
          // Its instruction file, which only whoever may change the agent
          // reads (core's instruction-files.ts). With it, what its New
          // agent page couldn't save, once the editor can show it.
          agentInstructionsFor(session, id),
          // Which apps are connected, so a suggested app says whether it
          // still needs connecting.
          session.connections.list(),
        ]),
      ]);
      if (agent === null) {
        return null;
      }
      const [reached, chosen, listed, kept, apps, catalog, told, linked] = read;
      return {
        agent,
        teams:
          firstAccess?.reach.teams ??
          (reached.status === "fulfilled" ? reached.value?.teams : undefined) ??
          [],
        people: listed.status === "fulfilled" ? listed.value : [],
        models: chosen.status === "fulfilled" ? chosen.value.models : [],
        instructions:
          told.status === "fulfilled" ? told.value.instructions : undefined,
        unsaved: told.status === "fulfilled" ? told.value.unsaved : undefined,
        documents: kept.status === "fulfilled" ? kept.value : undefined,
        apps: {
          apps: apps.status === "fulfilled" ? apps.value : undefined,
          offered:
            catalog.status === "fulfilled"
              ? catalog.value.entries.filter(({ offered }) => offered)
              : [],
          connected:
            linked.status === "fulfilled"
              ? linked.value
                  .filter(({ status }) => status === "active")
                  .map(({ provider }) => provider)
              : [],
        },
        firstAccess,
      };
    });
    if (page.state === "ready" && page.data === null) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents", replace: true });
    }
    return page;
  },
});
