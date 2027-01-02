import { Button } from "@grasp-os/ui/components/button";
import { Icon, SettingsIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// A studio's settings, an App's or a workflow's: an icon before its bar's
// other actions, which opens them in place of its views and leads back.

/** A phone's bar, where Publish has its word and no other control has room to spare (drafts/share-with-team.tsx). */
const TIGHT_BAR = "@container bar (width < 27rem)";
/** The smallest phones' bar, whose parts stand closer (site-header.tsx). */
const SMALL_PHONE_BAR = "@container bar (width < 24rem)";

const styles = stylex.create({
  // Its empty rim gives way on a phone, so the views keep one row beside the
  // longest word for Publish.
  button: {
    marginInline: { default: null, [TIGHT_BAR]: `calc(-1 * ${space["1"]})` },
    width: { default: size.controlSm, [SMALL_PHONE_BAR]: space["7"] },
    height: { default: size.controlSm, [SMALL_PHONE_BAR]: space["7"] },
    minHeight: { default: size.controlSm, [SMALL_PHONE_BAR]: space["7"] },
  },
});

/** The settings' button, pressed while they are open. */
export const StudioSettings = ({
  label,
  open,
  onOpenChange,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <Button
    aria-label={label}
    aria-pressed={open}
    onClick={() => {
      onOpenChange(!open);
    }}
    size="icon-sm"
    style={styles.button}
    variant="ghost"
  >
    <Icon icon={SettingsIcon} />
  </Button>
);
