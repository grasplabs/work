import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { agentTemplates } from "../agents/agent-templates.ts";
import { NewAgent } from "../agents/new-agent.tsx";
import { QuestionSkeleton } from "../agents/skeletons.tsx";
import { CrumbBand } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";

const NewAgentPage = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  const page = Route.useLoaderData();
  const company = isAdmin(identity.role);
  const { taken, ownOn } = page;
  return (
    <>
      <CrumbBand>
        <PageCrumbs crumbs={[{ label: t`Agents`, to: "/agents" }]} />
      </CrumbBand>
      <NewAgent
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
  pendingComponent: NewAgentLoading,
  loader: async ({ context: { core, identity } }) => {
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
    const ownOnRead = readOwnOn();
    const [agents, own] = await Promise.allSettled([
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
    ]);
    const ownOn = await ownOnRead;
    // Someone who may make neither kind has nothing to make here.
    if (!ownOn && !admin) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/agents", replace: true });
    }
    return {
      taken: [agents, own].flatMap((read) =>
        read.status === "fulfilled" ? read.value.map(({ name }) => name) : []
      ),
      ownOn,
    };
  },
});
