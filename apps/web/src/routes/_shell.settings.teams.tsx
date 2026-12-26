import { useLingui } from "@lingui/react/macro";
import { createFileRoute, useRouter } from "@tanstack/react-router";

import { LoadingLines } from "../frame/page-states.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";
import { readTeams } from "../settings/teams-read.ts";
import { TeamsPanel } from "../settings/teams.tsx";

// Settings › Teams, for the organization's admins: their teams, and
// whom the directory leaves to place (settings/teams.tsx). Core refuses the
// teams to anyone else.

const Teams = () => {
  const router = useRouter();
  const { identity } = Route.useRouteContext();
  return (
    <TeamsPanel
      canChange={!identity.staff}
      loaded={Route.useLoaderData()}
      reread={async () => {
        // This page alone, waited for: a change shows once it is read again.
        await router.invalidate({
          filter: (match) => match.routeId === Route.id,
          sync: true,
        });
      }}
    />
  );
};

/** The tab while it is read: its card, with three lines. */
const TeamsPending = () => {
  const { t } = useLingui();
  return (
    <SettingsGroup title={t`Teams`}>
      <LoadingLines lines={3} />
    </SettingsGroup>
  );
};

export const Route = createFileRoute("/_shell/settings/teams")({
  pendingComponent: TeamsPending,
  errorComponent: SettingsError,
  component: Teams,
  loader: async ({ abortController, context: { core } }) =>
    await readTeams(core, abortController.signal),
});
