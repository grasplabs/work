import type { StaffAccessView } from "@grasp-os/shared/org-settings";
import { Button } from "@grasp-os/ui/components/button";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { useLingui } from "@lingui/react/macro";
import { Link, useRouter } from "@tanstack/react-router";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { useCoreAction } from "../use-core-action.ts";
import { SettingRow, SettingsGroup } from "./section.tsx";

// Settings › Workspace › Grasp support access, for the company's admins:
// whether Grasp's staff may sign in (core's staff-access.ts), on until an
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
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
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
            access.on
              ? undefined
              : t`Off — Grasp's team cannot sign in, and any active support sessions are signed out immediately.`
          }
          label={t`Allow support access`}
        >
          <Switch
            aria-label={t`Allow support access`}
            checked={access.on}
            disabled={!editable || busy}
            onCheckedChange={(on) => {
              void run(async (session) => {
                await changeThenRefresh(
                  async () => {
                    await session.orgSettings.updateStaffAccess({ on });
                  },
                  async () => {
                    await router.invalidate({ sync: true });
                  }
                );
              });
            }}
          />
        </SettingRow>
      </FieldGroup>
    </SettingsGroup>
  );
};
