import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// A space's page (space-page.tsx) switches between its pages and its part of the 3D map here.

const styles = stylex.create({
  switch: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "3px",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    flexShrink: 0,
  },
  item: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: size.controlXs,
    paddingInline: space["3"],
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    textDecoration: "none",
    transitionProperty: "color, background-color, box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  active: {
    backgroundColor: colors.card,
    color: colors.foreground,
    fontWeight: font.weightSemibold,
    boxShadow: shadow.sm,
  },
});

/** Segmented view switch between a space's pages and its map. */
export const BrainViewSwitch = ({
  mode,
  browseLabel,
  mapLabel,
  onSelect,
}: {
  mode: "browse" | "map";
  browseLabel: string;
  mapLabel: string;
  onSelect: (next: "browse" | "map") => void;
}) => (
  <div role="tablist" {...stylex.props(styles.switch)}>
    <button
      aria-selected={mode === "browse"}
      onClick={() => {
        onSelect("browse");
      }}
      role="tab"
      type="button"
      {...stylex.props(
        styles.item,
        mode === "browse" && styles.active,
        focusRing
      )}
    >
      {browseLabel}
    </button>
    <button
      aria-selected={mode === "map"}
      onClick={() => {
        onSelect("map");
      }}
      role="tab"
      type="button"
      {...stylex.props(styles.item, mode === "map" && styles.active, focusRing)}
    >
      {mapLabel}
    </button>
  </div>
);
