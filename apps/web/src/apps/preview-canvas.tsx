import {
  colors,
  duration,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { PreviewWidth } from "./preview-controls.tsx";

// Where the App's preview stands in its workspace (app-workspace.tsx): at
// the desktop size the App is the whole canvas under the bar, edge to
// edge, with nothing round it. At the tablet's and the phone's size it is
// drawn that wide, in the middle of the canvas, on the canvas's soft
// ground, in a device's quiet outline: Damsko's App preview's `device`
// look (grasplabs/ui, src/components/app-preview/styles.ts: `device`,
// `screenDevice`), its bezel, corners, ground and lift in this design
// system's tokens. Narrower than the device, the canvas holds the device
// as wide as it has room for. On a phone's own screen the App is the whole
// width at every size: an outline there would only take its room.

/**
 * The widths a preview is drawn at: a small tablet held upright, and as
 * wide as a common phone's viewport, as Damsko's App preview has them.
 */
const tabletWidth = "768px";
const phoneWidth = "390px";

const styles = stylex.create({
  canvas: {
    display: "flex",
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 0,
    minWidth: 0,
  },
  // Round a device: the canvas's soft ground, a little of it on every side.
  ground: {
    boxSizing: "border-box",
    padding: { default: space[4], [media.maxSm]: 0 },
    backgroundColor: { default: colors.muted, [media.maxSm]: "transparent" },
  },
  device: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    boxSizing: "border-box",
    width: "100%",
    minHeight: 0,
    minWidth: 0,
    transitionProperty: { default: "width", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // The device's outline round the App: its bezel on the card's ground,
  // its corners, and a lift that only just lifts it off the canvas.
  outlined: {
    flexGrow: { default: 0, [media.maxSm]: 1 },
    flexShrink: 1,
    maxWidth: "100%",
    // The bezel, the device's edge round the App.
    padding: { default: space[2], [media.maxSm]: 0 },
    borderRadius: { default: radius["2xl"], [media.maxSm]: 0 },
    cornerShape: radius.shape,
    backgroundColor: { default: colors.card, [media.maxSm]: "transparent" },
    boxShadow: { default: shadow.md, [media.maxSm]: "none" },
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
  },
  // As wide as the device, its bezel (`outlined`) besides.
  tablet: {
    width: {
      default: `calc(${tabletWidth} + 2 * ${space[2]})`,
      [media.maxSm]: "100%",
    },
  },
  phone: {
    width: {
      default: `calc(${phoneWidth} + 2 * ${space[2]})`,
      [media.maxSm]: "100%",
    },
  },
  // The App's own ground, filling the device.
  screen: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: colors.background,
  },
  // Inside the bezel, its corners follow the device's.
  screenOutlined: {
    borderRadius: { default: radius.lg, [media.maxSm]: 0 },
    cornerShape: radius.shape,
  },
});

/** The App's preview at `width`, named `label`, on the workspace's canvas. */
export const PreviewCanvas = ({
  width,
  label,
  busy = false,
  children,
}: {
  width: PreviewWidth;
  /** Its name, said to a screen reader. */
  label?: string;
  /** Whether it is on its way still, as a screen reader is told. */
  busy?: boolean;
  children: ReactNode;
}) => {
  const outlined = width !== "desktop";
  return (
    <div {...stylex.props(styles.canvas, outlined && styles.ground)}>
      <section
        aria-busy={busy || undefined}
        aria-label={label}
        {...stylex.props(
          styles.device,
          outlined && styles.outlined,
          width === "tablet" && styles.tablet,
          width === "phone" && styles.phone
        )}
      >
        <div
          {...stylex.props(styles.screen, outlined && styles.screenOutlined)}
        >
          {children}
        </div>
      </section>
    </div>
  );
};
