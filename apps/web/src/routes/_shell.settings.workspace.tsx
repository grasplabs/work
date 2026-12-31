import type { StaffAccessView } from "@grasp-os/shared/org-settings";
import type { Organization } from "@grasp-os/shared/organization";
import { isAdmin } from "@grasp-os/shared/roles";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { useSavedSwitch } from "../hooks/use-saved-switch.ts";
import { AppsAddressRow } from "../settings/apps-address.tsx";
import { OrgCard, OrgCardLoading } from "../settings/org-card.tsx";
import {
  PreviousAgentDocuments,
  previousDocuments,
} from "../settings/previous-agent-documents.tsx";
import {
  SettingRow,
  SettingsError,
  SettingsGroup,
} from "../settings/section.tsx";
import { SignInRow } from "../settings/sign-in-settings.tsx";
import { StaffAccessSection } from "../settings/staff-access.tsx";
import { TimeZoneField } from "../settings/time-zone-field.tsx";
import { useAgentChange } from "../settings/use-agent-change.ts";

// Settings → Company: the organization's card at its head (its logo,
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

const MemberCreation = ({ on }: { on: boolean }) => {
  const { t } = useLingui();
  const { change, busy, failure } = useAgentChange();
  const allowed = useSavedSwitch(
    on,
    async (value) =>
      await change(
        async (session) =>
          await session.orgSettings.updateMemberTeammates({ on: value })
      )
  );
  return (
    <SettingsGroup flush title={t`Souls`}>
      <FieldGroup controls="fit">
        <SettingRow error={failure} label={t`Allow members to create Souls`}>
          <Switch
            {...allowed}
            aria-label={t`Allow members to create Souls`}
            readOnly={busy}
          />
        </SettingRow>
      </FieldGroup>
    </SettingsGroup>
  );
};
const Workspace = () => {
  const { t } = useLingui();
  const { page, staff, documents, creation } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const editable = isAdmin(identity.role);
  return (
    <>
      {page.state === "ready" ? (
        <WorkspaceSettings canChange={editable} organization={page.data} />
      ) : (
        <SettingsGroup title={t`Company`}>
          <NotLoadedState heading="h3" page={page} />
        </SettingsGroup>
      )}
      {creation?.state === "ready" ? (
        <MemberCreation on={creation.data.on} />
      ) : null}
      {documents === undefined ? null : (
        <PreviousAgentDocuments read={documents} />
      )}
      {staff === undefined ? null : (
        <StaffAccess editable={editable && !identity.staff} read={staff} />
      )}
    </>
  );
};

/** The organization's card, the time zone and sign-in, previous documents, then staff access. */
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
                { rows: 1, title: t`Grasp support access`, described: 2 },
              ]
            : [settings]
        }
      />
    </>
  );
};

export const Route = createFileRoute("/_shell/settings/workspace")({
  codeSplitGroupings: [["loader", "component"]],
  pendingComponent: WorkspacePending,
  errorComponent: SettingsError,
  component: Workspace,
  loader: async ({ context: { core, identity } }) => {
    // Staff access and previous documents are for admins only: nobody
    // else is asked.
    const admin = isAdmin(identity.role);
    const [page, staff, documents, creation] = await Promise.all([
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
            async (session) => await previousDocuments(session, "company")
          )
        : undefined,
      admin
        ? loadFromCore(
            core,
            async (session) => await session.orgSettings.memberTeammates()
          )
        : undefined,
    ]);
    return { page, staff, documents, creation };
  },
});
