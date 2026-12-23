import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { PersonalAiSettings } from "../settings/personal-ai.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";

const PersonalAiPage = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  return page.state === "ready" ? (
    <PersonalAiSettings listing={page.data} />
  ) : (
    <SettingsGroup title={t`Personal AI`}>
      <NotLoadedState heading="h3" page={page} />
    </SettingsGroup>
  );
};

export const Route = createFileRoute("/_shell/settings/personal-ai")({
  beforeLoad: ({ context: { identity } }) => {
    if (identity.staff) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  pendingComponent: () => <PageSkeletonSettings sections={[3]} />,
  component: PersonalAiPage,
  errorComponent: SettingsError,
  loader: async ({ context: { core } }) =>
    await loadFromCore(
      core,
      async (session) => await session.personalAi.list()
    ),
});
