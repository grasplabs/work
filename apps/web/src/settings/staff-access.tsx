import type { StaffAccessView } from "@grasp-os/shared/org-settings";
import { Button } from "@grasp-os/ui/components/button";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { useLingui } from "@lingui/react/macro";
import { Link, useRouter } from "@tanstack/react-router";

import { ErrorText } from "../error-text.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { SettingRow, SettingsGroup } from "./section.tsx";

// Settings › Workspace › Grasp staff access, for the company's admins:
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
          <Link search={{ staff: true }} to="/settings/audit">
            {t`See what Grasp staff did`}
          </Link>
        </Button>
      }
      flush
      title={t`Grasp staff access`}
    >
      <FieldGroup>
        <SettingRow
          help={
            access.on
              ? t`Grasp's team can sign in as an admin to help with your setup and support. Everything they do is in your audit log.`
              : t`Grasp's team can't sign in.`
          }
          label={t`Let Grasp staff sign in`}
        >
          <Switch
            aria-label={t`Let Grasp staff sign in`}
            checked={access.on}
            disabled={!editable || busy}
            onCheckedChange={(on) => {
              void run(async (session) => {
                await session.orgSettings.updateStaffAccess({ on });
                await router.invalidate({ sync: true });
              });
            }}
          />
        </SettingRow>
      </FieldGroup>
      <ErrorText>{failure}</ErrorText>
    </SettingsGroup>
  );
};
