import type { StaffAccessView } from "@grasp-os/shared/org-settings";
import { Button } from "@grasp-os/ui/components/button";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { useSavedSwitch } from "../hooks/use-saved-switch.ts";
import { SettingRow, SettingsGroup } from "./section.tsx";
import { useAgentChange } from "./use-agent-change.ts";

// Settings › Company › Grasp support access, for the company's admins:
// whether Grasp's staff may sign in (core's auth/staff-access.ts), on until an
// admin turns it off, and the way to what they did, the audit log with
// only their events. Turning it off signs every staff member out at once.
// Only the company's own admins change it, never Grasp staff, who see it
// as it is. No card where Grasp's staff can't get in at all (on its own
// premises, without staff sign-in).

/** Grasp's staff access, as core answered an admin; `editable` for the company's own admins. */
export const StaffAccessSection = ({
  access,
  editable,
}: {
  access: StaffAccessView;
  editable: boolean;
}) => {
  const { t } = useLingui();
  const { busy, failure, change } = useAgentChange();
  const allowed = useSavedSwitch(
    access.on,
    async (on) =>
      await change(
        async (session) => await session.orgSettings.updateStaffAccess({ on })
      )
  );
  if (!access.offered) {
    return null;
  }
  return (
    <SettingsGroup
      actions={
        <Button asChild size="sm" variant="outline">
          <Link search={{ by: "staff" }} to="/settings/audit">
            {t`View audit log`}
          </Link>
        </Button>
      }
      description={t`Allow Grasp's support team to sign in as an admin for setup or troubleshooting. Every action is recorded in your audit log.`}
      flush
      title={t`Grasp support access`}
    >
      <FieldGroup controls="fit">
        <SettingRow
          error={failure}
          help={
            allowed.checked
              ? undefined
              : t`Off — Grasp's team cannot sign in, and any active support sessions are signed out immediately.`
          }
          label={t`Allow support access`}
        >
          <Switch
            {...allowed}
            aria-label={t`Allow support access`}
            disabled={!editable}
            readOnly={busy}
          />
        </SettingRow>
      </FieldGroup>
    </SettingsGroup>
  );
};
