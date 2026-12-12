import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { ManualAgent } from "../agents/manual-agent.tsx";
import { NewAgentStart } from "../agents/new-agent-start.tsx";
import { newAgentWayOf } from "../agents/new-agent-way.ts";
import type { NewAgentWay } from "../agents/new-agent-way.ts";
import { NewAgent } from "../agents/new-agent.tsx";
import type { JobAnswer } from "../agents/new-agent.tsx";
import type { CatalogApp } from "../agents/setup/model.ts";
import {
  ChoiceSkeleton,
  QuestionSkeleton,
  SetupSkeleton,
} from "../agents/skeletons.tsx";
import { chatPresence } from "../chat/chat-presence.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";

// A new agent: anyone of the company makes one of their own, while the
// company lets them, and its admins one for the company. Anyone who may
// make neither kind is sent to the Agents page. It starts by asking which
// way (agents/new-agent-start.tsx): set up by hand
// (agents/manual-agent.tsx), or in a chat (agents/new-agent.tsx).

/** What the address says: the way, and for a chat what it should do, answered already. */
interface NewAgentSearch {
  way?: NewAgentWay;
  template?: string;
  job?: string;
}

/** What it should do as the chat takes it: a starting point's, else the words given. */
const jobOf = ({ template, job }: NewAgentSearch): JobAnswer | undefined => {
  if (template !== undefined) {
    return { template };
  }
  return job === undefined ? undefined : { words: job };
};

const NewAgentPage = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  const search = Route.useSearch();
  const { way } = search;
  const page = Route.useLoaderData();
  const company = isAdmin(identity.role);
  const crumbs = [{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }];
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={crumbs} page={page} />;
  }
  const { taken, models, apps, teams, ownOn } = page.data;
  return (
    <>
      <SiteHeader crumbs={crumbs} />
      {way === undefined ? <NewAgentStart /> : null}
      {way === "manual" ? (
        <ManualAgent
          apps={apps}
          company={company}
          models={models}
          own={ownOn}
          personId={identity.userId}
          taken={taken}
          teams={teams}
        />
      ) : null}
      {way === "chat" ? (
        <NewAgent
          company={company}
          job={jobOf(search)}
          own={ownOn}
          personId={identity.userId}
          taken={taken}
        />
      ) : null}
    </>
  );
};

/**
 * New agent before what it offers arrives: its crumbs, then the library's
 * skeleton for the way shown: the choice of two ways, the guided setup, or
 * the questions of a chat.
 */
const NewAgentLoading = () => {
  const { t } = useLingui();
  const { way } = Route.useSearch();
  const { identity } = Route.useRouteContext();
  if (way === "chat") {
    // In a chat: the library's question skeleton, as its first question stands.
    return (
      <>
        <SiteHeader
          crumbs={[
            { label: t`Agents`, to: "/agents" },
            { label: t`New agent` },
          ]}
        />
        <QuestionSkeleton choices={agentTemplates.length} />
      </>
    );
  }
  const crumbs = (
    <SiteHeader
      crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }]}
    />
  );
  if (way === "manual") {
    // Set up by hand: the library's setup skeleton, its first question,
    // who can use it for the company's admins, who have the choice.
    return (
      <>
        {crumbs}
        <SetupSkeleton
          question={
            isAdmin(identity.role)
              ? t`Who can use it?`
              : t`What should we call your agent?`
          }
          steps={7}
        />
      </>
    );
  }
  // The first question: the library's choice skeleton, its two ways.
  return (
    <>
      {crumbs}
      <ChoiceSkeleton
        heading={t`How do you want to make it?`}
        line={t`You can change everything later.`}
      />
    </>
  );
};

export const Route = createFileRoute("/_shell/agents/new")({
  // The setup has the whole card, edge to edge on its backdrop, and no
  // chat box at its foot: it is a task of its own (Ruben, 19 Nov 2026).
  // The chat stays a press away in the bar, as on the reference.
  staticData: { chat: chatPresence.barless },
  validateSearch: (search: Record<string, unknown>): NewAgentSearch => {
    const way = newAgentWayOf(search.way);
    if (way !== "chat") {
      return way === undefined ? {} : { way };
    }
    // A chat may start with what the agent should do (the empty Agents
    // page: agents/agent-start.tsx): a starting point, else words.
    const template = agentTemplates.find(({ key }) => key === search.template);
    if (template !== undefined) {
      return { way, template: template.key };
    }
    return typeof search.job === "string" && search.job.trim() !== ""
      ? { way, job: search.job }
      : { way };
  },
  component: NewAgentPage,
  pendingComponent: NewAgentLoading,
  // What the setup offers, each none when core won't say: the names other
  // agents have, the company's and the person's own (core still refuses a
  // name in use), the models an agent can be given, the apps the company
  // offers, connected and working ones marked, and the company's teams.
  // Whether the company lets people have agents of their own: on when core
  // won't say, as core still refuses what it refuses.
  // The choice of two ways needs none of it, so it stands at once: what a
  // way offers is read once it is pointed at or picked (navigation.ts),
  // and only whether the company lets people have their own agents before.
  loaderDeps: ({ search: { way } }) => ({ way }),
  loader: async ({
    context: { core, identity },
    deps: { way },
  }): Promise<
    Loaded<{
      taken: string[];
      models: string[];
      apps: CatalogApp[];
      teams: { teamId: string; name: string }[];
      ownOn: boolean;
    }>
  > => {
    const readOwnOn = async (): Promise<boolean> => {
      try {
        const setting = await core.withSession(
          async (session) => await session.orgSettings.ownAgents(),
          undefined,
          { repeatable: true }
        );
        return setting.on;
      } catch {
        return true;
      }
    };
    // An admin makes the company's agents whatever the setting says.
    const admin = isAdmin(identity.role);
    if (way === undefined && admin) {
      return {
        state: "ready",
        data: { taken: [], models: [], apps: [], teams: [], ownOn: true },
      };
    }
    const ownOnRead = readOwnOn();
    if (way === undefined) {
      const ownOn = await ownOnRead;
      if (!ownOn) {
        // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
        throw redirect({ to: "/agents", replace: true });
      }
      return {
        state: "ready",
        data: { taken: [], models: [], apps: [], teams: [], ownOn },
      };
    }
    // The models an agent can be given: without them there is no setup to
    // show, so the page says core can't be reached, as every page does.
    const modelsRead = loadFromCore(core, async (session) => {
      const { models } = await session.chats.offered();
      return models;
    });
    const [agents, own, connections, catalog, reach] = await Promise.allSettled(
      [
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
      ]
    );
    const models = await modelsRead;
    if (models.state !== "ready") {
      return models;
    }
    const ownOn = await ownOnRead;
    // Someone who may make neither kind has nothing to make here.
    if (!ownOn && !admin) {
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
      state: "ready",
      data: {
        taken: [agents, own].flatMap((read) =>
          read.status === "fulfilled" ? read.value.map(({ name }) => name) : []
        ),
        models: models.data,
        apps,
        teams: reach.status === "fulfilled" ? reach.value.teams : [],
        ownOn,
      },
    };
  },
});
