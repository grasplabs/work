import { Text } from "@grasp-os/ui/components/text";
import { Icon, LockIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// The connect dialog's trust line.

const styles = stylex.create({
  trust: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space[2],
    alignItems: "start",
  },
  trustIcon: {
    display: "flex",
    paddingTop: "0.2rem",
    color: colors.subtleForeground,
    [iconVars.size]: size.iconSm,
  },
});

/**
 * The trust line, in the page's language: where the access is kept and
 * what Grasp does with it.
 */
export const TrustLine = ({ words }: { words: string }) => (
  <div {...stylex.props(styles.trust)}>
    <span aria-hidden {...stylex.props(styles.trustIcon)}>
      <Icon icon={LockIcon} />
    </span>
    <Text color="muted" size="xs">
      {words}
    </Text>
  </div>
);
