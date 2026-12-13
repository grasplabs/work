import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";
import { StorageSettings } from "../settings/storage-card.tsx";
import { storageCallMs } from "../settings/storage-parts.ts";

// Settings → Storage, for admins: what the organization stores, counted by
// core when the page opens (`orgSettings.storage()`), as one card
// (settings/storage-card.tsx). Reached from Billing and the Settings
// sidebar.

const StoragePage = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  if (page.state !== "ready") {
    return (
      <SettingsGroup title={t`Storage`}>
        <NotLoadedState heading="h3" page={page} />
      </SettingsGroup>
    );
  }
  return <StorageSettings initial={page.data} />;
};

/** The storage card while loading. */
const StoragePending = () => (
  <PageSkeletonSettings sections={[{ rows: 4, title: false }]} />
);

export const Route = createFileRoute("/_shell/settings/storage")({
  pendingComponent: StoragePending,
  errorComponent: SettingsError,
  component: StoragePage,
  // Scan only once opened, never on link hover or focus (navigation.ts):
  // opening Storage walks the deployment's buckets.
  preload: false,
  loader: async ({ abortController, context: { core } }) =>
    await loadFromCore(
      core,
      async (session) => await session.orgSettings.storage(),
      abortController.signal,
      storageCallMs
    ),
});
