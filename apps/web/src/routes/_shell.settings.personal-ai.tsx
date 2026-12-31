import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { loadFromCore } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { PersonalSpendCard } from "../settings/ai-spend.tsx";
import { PersonalAiSettings } from "../settings/personal-ai.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";

const PersonalAiPage = () => {
  const { t } = useLingui();
  const { page, spend } = Route.useLoaderData();
  if (page.state !== "ready") {
    return (
      <SettingsGroup title={t`My AI`}>
        <NotLoadedState heading="h3" page={page} />
      </SettingsGroup>
    );
  }
  return (
    <>
      <PersonalAiSettings listing={page.data} />
      <PersonalSpendCard spend={spend} />
    </>
  );
};

const PersonalAiPending = () => {
  const { t } = useLingui();
  return (
    <PageSkeletonSettings
      sections={[3, { title: t`Spend`, variant: "chart" }]}
    />
  );
};

export const Route = createFileRoute("/_shell/settings/personal-ai")({
  pendingComponent: PersonalAiPending,
  errorComponent: SettingsError,
  component: PersonalAiPage,
  loader: async ({ context: { core } }) => {
    const [page, spend] = await Promise.all([
      loadFromCore(core, async (session) => await session.personalAi.list()),
      loadFromCore(core, async (session) => await session.personalAi.spend()),
    ]);
    return { page, spend };
  },
});
