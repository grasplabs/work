import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { AgentsOff } from "../agents/agents-off.tsx";
import { NewAgent } from "../agents/new-agent.tsx";
import { QuestionSkeleton } from "../agents/skeletons.tsx";
import { CrumbBand } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";

const NewAgentPage = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  const page = Route.useLoaderData();
  const { template } = Route.useSearch();
  const company = isAdmin(identity.role);
  const crumbs = [{ label: t`Agents`, to: "/agents" as const }];
  if (page.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[...crumbs, { label: t`New agent` }]}
        page={page}
      />
    );
  }
  const { taken, ownOn } = page.data;
  return (
    <>
      <AgentsOff />
      <CrumbBand>
        <PageCrumbs crumbs={crumbs} />
      </CrumbBand>
      <NewAgent
        key={template}
        initialTemplate={template}
        company={company}
        own={ownOn}
        personId={identity.userId}
        taken={taken}
      />
    </>
  );
};

const NewAgentLoading = () => {
  const { t } = useLingui();
  const crumbs = (
    <CrumbBand>
      <PageCrumbs crumbs={[{ label: t`Agents`, to: "/agents" }]} />
    </CrumbBand>
  );
  return (
    <>
      {crumbs}
      <QuestionSkeleton choices={agentTemplates.length} />
    </>
  );
};
export const Route = createFileRoute("/_shell/agents/new")({
  component: NewAgentPage,
  validateSearch: (search: Record<string, unknown>): { template?: string } => {
    const template = agentTemplates.find(({ key }) => key === search.template);
    return template === undefined ? {} : { template: template.key };
  },
  pendingComponent: NewAgentLoading,
  loader: async ({ context: { core, identity } }) => {
    const admin = isAdmin(identity.role);
    const page = await loadFromCore(core, async (session) => {
      const [own, setting, managed] = await Promise.all([
        session.connections.ownAgents(),
        session.orgSettings.ownAgents(),
        admin ? session.connections.agents() : [],
      ]);
      return {
        taken: [...managed, ...own].map(({ name }) => name),
        ownOn: setting.on,
      };
    });
    if (page.state === "ready" && !page.data.ownOn && !admin) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents", replace: true });
    }
    return page;
  },
});
