import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { outlineStyles } from "../outline/outline.tsx";
import { graspMarkPaths } from "./grasp-mark.ts";
import { homeMarkMarker } from "./home-mark.stylex.ts";
import { UnmarkedLink } from "./unmarked-link.tsx";

// Grasp's mark at the top of the sidebar: the way home (/inbox), never
// marked as the current page (`aria-current`), which Home's own row says.
// On hover or keyboard focus the four bars light up in reading order
// (ink -> mint -> pine) and step back in reverse order on leave; under
// reduced motion they simply ease to pine with no flash.

const HOVER = media.hover;
const REDUCED = media.reducedMotion;
const FORCED = media.forcedColors;

const cadenceFlash = stylex.keyframes({
  "0%": { fill: colors.sidebarForeground },
  "38%": { fill: colors.brandMint },
  "100%": { fill: colors.pine },
});

const styles = stylex.create({
  svg: {
    display: "block",
    flexShrink: 0,
    width: iconVars.size,
    height: iconVars.size,
  },
  bar: {
    fill: {
      default: colors.sidebarForeground,
      [stylex.when.ancestor(":hover", homeMarkMarker)]: {
        default: colors.sidebarForeground,
        [HOVER]: { default: colors.pine, [FORCED]: "Highlight" },
      },
      [stylex.when.ancestor(":focus-visible", homeMarkMarker)]: {
        default: colors.pine,
        [FORCED]: "Highlight",
      },
    },
    transitionProperty: {
      default: "fill",
      [stylex.when.ancestor(":hover", homeMarkMarker)]: {
        default: "fill",
        [HOVER]: { default: "none", [REDUCED]: "fill" },
      },
      [stylex.when.ancestor(":focus-visible", homeMarkMarker)]: {
        default: "none",
        [REDUCED]: "fill",
      },
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    animationName: {
      default: "none",
      [stylex.when.ancestor(":hover", homeMarkMarker)]: {
        default: "none",
        [HOVER]: { default: cadenceFlash, [REDUCED]: "none", [FORCED]: "none" },
      },
      [stylex.when.ancestor(":focus-visible", homeMarkMarker)]: {
        default: cadenceFlash,
        [REDUCED]: "none",
        [FORCED]: "none",
      },
    },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  // Reading order in (0, 35, 70, 105 ms); reverse order out (120, 80, 40, 0 ms).
  bar0: {
    transitionDelay: { default: "120ms", [REDUCED]: "0ms" },
    animationDelay: "0ms",
  },
  bar1: {
    transitionDelay: { default: "80ms", [REDUCED]: "0ms" },
    animationDelay: "35ms",
  },
  bar2: {
    transitionDelay: { default: "40ms", [REDUCED]: "0ms" },
    animationDelay: "70ms",
  },
  bar3: {
    transitionDelay: "0ms",
    animationDelay: "105ms",
  },
});

const barDelays = [styles.bar0, styles.bar1, styles.bar2, styles.bar3] as const;

/** Grasp's mark, the way home: lights its four bars in reading order on hover. */
export const HomeMark = () => (
  <UnmarkedLink
    to="/inbox"
    {...stylex.props(outlineStyles.homeMark, focusRing, homeMarkMarker)}
  >
    <svg
      aria-label="Grasp"
      role="img"
      viewBox="0 0 24 24"
      {...stylex.props(styles.svg)}
    >
      <g transform="translate(0 1.85) scale(0.8219)">
        {graspMarkPaths.map((d, index) => (
          <path d={d} key={d} {...stylex.props(styles.bar, barDelays[index])} />
        ))}
      </g>
    </svg>
  </UnmarkedLink>
);
