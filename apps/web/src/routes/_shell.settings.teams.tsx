import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { LoadingLines } from "../frame/page-states.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";
import { readTeams } from "../settings/teams-read.ts";
import { TeamsPanel } from "../settings/teams.tsx";
import { useReread } from "../use-reread.ts";

// Settings › Teams, for the organization's admins: their teams, and
// whom the directory leaves to place (settings/teams.tsx). Core refuses the
// teams to anyone else.

const Teams = () => {
  const reread = useReread(Route.id);
  return <TeamsPanel loaded={Route.useLoaderData()} reread={reread} />;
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
  // Anyone else who follows a link here goes to their own settings: core
  // refuses them all the same, this only spares them a refusal.
  beforeLoad: ({ context: { identity } }) => {
    if (!isAdmin(identity.role)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  pendingComponent: TeamsPending,
  errorComponent: SettingsError,
  component: Teams,
  loader: async ({ abortController, context: { core } }) =>
    await readTeams(core, abortController.signal),
});
