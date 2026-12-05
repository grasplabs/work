import { Button } from "@grasp-os/ui/components/button";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

// Invite's button in the members' card, apart from its dialog
// (invitations.tsx): the dialog opens from it once the page is in, and
// while the people are read it stands alone, as the page's first code
// carries no dialog.

/** Invite, as the members' card shows it; what its dialog's trigger gives it passes on to the Button. */
export const InviteTrigger = (props: Record<string, unknown>) => {
  const { t } = useLingui();
  return (
    <Button {...props} size="sm" variant="outline">
      <Icon icon={PlusIcon} />
      {t`Invite`}
    </Button>
  );
};
