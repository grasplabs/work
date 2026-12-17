import type { StaffAccessView } from "@grasp-os/shared/org-settings";
import type { Organization } from "@grasp-os/shared/organization";
import { isAdmin } from "@grasp-os/shared/roles";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import {
  OwnAgentsCard,
  readOwnAgentsAdmin,
} from "../agents/own-agents-admin.tsx";
import type { OwnAgentsAdmin } from "../agents/own-agents-admin.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { AppsAddressRow } from "../settings/apps-address.tsx";
import { OrgCard, OrgCardLoading } from "../settings/org-card.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";
import { SignInRow } from "../settings/sign-in-settings.tsx";
import { StaffAccessSection } from "../settings/staff-access.tsx";
import { TimeZoneField } from "../settings/time-zone-field.tsx";

// Settings → Workspace: the organization's card at its head (its logo,
// its name, and what the deployment decides: settings/org-card.tsx), then
// the time zone it works in, which its admins change. Everyone sees them; core refuses a change from
// anyone but the organization's own admins, and everyone else sees the
// values read-only; for admins, how people sign in, as one of its rows
// (settings/sign-in-settings.tsx), and on an install on its own premises
// where its Apps open, with a check of it (settings/apps-address.tsx).
// Then, for admins, Grasp's staff access
// (settings/staff-access.tsx), which only the company's own admins change.

const WorkspaceSettings = ({
  organization,
  canChange,
}: {
  organization: Organization;
  canChange: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
      <OrgCard canChange={canChange} organization={organization} />
      <SettingsGroup flush title={t`Settings`}>
        <FieldGroup>
          <TimeZoneField
            canChange={canChange}
            timeZone={organization.timeZone}
          />
          <SignInRow />
          <AppsAddressRow />
        </FieldGroup>
      </SettingsGroup>
    </>
  );
};

/** Grasp's staff access, as core answered an admin; `editable` for the company's own. */
const StaffAccess = ({
  read,
  editable,
}: {
  read: Loaded<StaffAccessView>;
  editable: boolean;
}) => {
  const { t } = useLingui();
  if (read.state === "ready") {
    return <StaffAccessSection access={read.data} editable={editable} />;
  }
  return (
    <SettingsGroup title={t`Grasp support access`}>
      <NotLoadedState heading="h3" page={read} />
    </SettingsGroup>
  );
};

/** People's own agents, as core answered an admin. */
const OwnAgents = ({
  read,
  editable,
}: {
  read: Loaded<OwnAgentsAdmin>;
  editable: boolean;
}) => {
  const { t } = useLingui();
  if (read.state === "ready") {
    return <OwnAgentsCard admin={read.data} editable={editable} />;
  }
  return (
    <SettingsGroup title={t`Personal agents`}>
      <NotLoadedState heading="h3" page={read} />
    </SettingsGroup>
  );
};

const Workspace = () => {
  const { t } = useLingui();
  const { page, staff, ownAgents } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const editable = isAdmin(identity.role);
  return (
    <>
      {page.state === "ready" ? (
        <WorkspaceSettings canChange={editable} organization={page.data} />
      ) : (
        <SettingsGroup title={t`Organization`}>
          <NotLoadedState heading="h3" page={page} />
        </SettingsGroup>
      )}
      {ownAgents === undefined ? null : (
        <OwnAgents editable={editable} read={ownAgents} />
      )}
      {staff === undefined ? null : (
        <StaffAccess editable={editable && !identity.staff} read={staff} />
      )}
    </>
  );
};

/** The organization's card, the time zone and sign-in, people's own agents, then staff access. */
const WorkspacePending = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  const admin = isAdmin(identity.role);
  const settings = { rows: admin ? 2 : 1, title: t`Settings` };
  return (
    <>
      <OrgCardLoading canChange={admin} />
      <PageSkeletonSettings
        sections={
          admin
            ? [
                settings,
                { rows: 1, title: t`Personal agents`, described: 2 },
                { rows: 1, title: t`Grasp support access`, described: 2 },
              ]
            : [settings]
        }
      />
    </>
  );
};

export const Route = createFileRoute("/_shell/settings/workspace")({
  // Its loader reads with people's own agents' card (agents/own-agents-admin.tsx),
  // which only this page's own file holds: they come in that file together
  // (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  pendingComponent: WorkspacePending,
  errorComponent: SettingsError,
  component: Workspace,
  loader: async ({ context: { core, identity } }) => {
    // Staff access and people's own agents are for admins only: nobody
    // else is asked.
    const admin = isAdmin(identity.role);
    const [page, staff, ownAgents] = await Promise.all([
      loadFromCore(core, async (session) => await session.organization.get()),
      admin
        ? loadFromCore(
            core,
            async (session) => await session.orgSettings.staffAccess()
          )
        : undefined,
      admin
        ? loadFromCore(
            core,
            async (session) => await readOwnAgentsAdmin(session)
          )
        : undefined,
    ]);
    return { page, staff, ownAgents };
  },
});
