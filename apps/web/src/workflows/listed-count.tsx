import { workflowOwnListed } from "@grasp-os/shared/workflow-resources";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatNumber } from "../format.ts";

// How many activity entries a workflow has, beside the name of the part
// that lists them (traces.tsx). Core answers the newest only, up to a cap:
// at the cap there may be more, so it says "50+".

const styles = stylex.create({
  // Quiet beside the part's name, as a pill's own count is: no box on the
  // chosen pill's fill.
  count: {
    flexShrink: 0,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

export const ListedCount = ({
  count,
}: {
  /** How many core answered; nothing shows before any. */
  count: number | undefined;
}) => {
  const { t } = useLingui();
  if (count === undefined || count === 0) {
    return null;
  }
  const capped = count >= workflowOwnListed;
  const shown = formatNumber(count);
  const entries = capped
    ? t`${shown} entries or more`
    : t`${plural(count, { one: "# entry", other: "# entries" })}`;
  return (
    // Said in words to a screen reader.
    <>
      <span aria-hidden="true" {...stylex.props(styles.count)}>
        {capped ? `${shown}+` : shown}
      </span>
      <span {...stylex.props(visuallyHidden)}>{entries}</span>
    </>
  );
};
