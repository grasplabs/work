import {
  colors,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import type { PreviewWidth } from "./preview-controls.tsx";

// Where the App's preview stands in its workspace (app-workspace.tsx): at
// the desktop size the App is the whole canvas under the bar, edge to
// edge, with nothing round it. At the tablet's and the phone's size it is
// drawn that wide, in the middle of the canvas, on the canvas's soft
// ground, in a device's quiet outline: Damsko's App preview's `device`
// look (grasplabs/ui, src/components/app-preview/styles.ts: `device`,
// `deviceScaled`, `fitOf`, `screenDevice`), its bezel, corners, ground and
// lift in this design system's tokens, and a hairline round the screen so
// the outline reads the same in light and dark. A device wider than the
// canvas scales down to fit it, as there: the App inside still lays out at
// the device's own width. On a phone's own screen the App is the whole
// width at every size: an outline there would only take its room.

/**
 * The widths a preview is drawn at: a small tablet held upright, and as
 * wide as a common phone's viewport, as Damsko's App preview has them.
 */
const tabletWidth = "768px";
const phoneWidth = "390px";

/** A device `width` wide, its bezel (`outlined`) besides. */
const outerOf = (width: string): string => `calc(${width} + 2 * ${space[2]})`;

/**
 * The scale a device `width` wide is drawn at to fit the canvas: the
 * canvas's width (a container) over the device's, never above 1.
 * tan(atan2(a, b)) is a / b without its unit.
 */
const fitOf = (width: string): string =>
  `min(1, tan(atan2(100cqi, ${outerOf(width)})))`;

const styles = stylex.create({
  // On a phone, the room a page that fills the card keeps under itself
  // (frame/page-panel.tsx `roomForDock`), so the App ends clear of the
  // chat's box over the card's foot (frame/app-frame.tsx), as Grasp at
  // work does (app-workspace.tsx `building`).
  canvas: {
    display: "flex",
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 0,
    minWidth: 0,
    paddingBlockEnd: { default: null, [media.maxSm]: space[8] },
  },
  // Round a device: the canvas's soft ground, a little of it on every
  // side, and its width, which a device that doesn't fit scales to.
  ground: {
    boxSizing: "border-box",
    containerType: "inline-size",
    overflow: "hidden",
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
  },
  // The device's outline round the App: its bezel on the card's ground,
  // its corners, and a lift that only just lifts it off the canvas. As
  // wide as the device, scaled from its top to fit the canvas, and as tall
  // again as the scale takes off, so it still fills the canvas.
  outlined: {
    flexGrow: { default: 0, [media.maxSm]: 1 },
    flexShrink: { default: 0, [media.maxSm]: 1 },
    // The bezel, the device's edge round the App.
    padding: { default: space[2], [media.maxSm]: 0 },
    borderRadius: { default: radius["2xl"], [media.maxSm]: 0 },
    cornerShape: radius.shape,
    backgroundColor: { default: colors.card, [media.maxSm]: "transparent" },
    boxShadow: { default: shadow.md, [media.maxSm]: "none" },
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    transformOrigin: "top center",
    transform: {
      default: "scale(var(--preview-fit, 1))",
      [media.maxSm]: "none",
    },
    height: {
      default: "calc(100% / var(--preview-fit, 1))",
      [media.maxSm]: "auto",
    },
  },
  tablet: {
    width: { default: outerOf(tabletWidth), [media.maxSm]: "100%" },
    "--preview-fit": fitOf(tabletWidth),
  },
  phone: {
    width: { default: outerOf(phoneWidth), [media.maxSm]: "100%" },
    "--preview-fit": fitOf(phoneWidth),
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
  // Inside the bezel: its corners follow the device's, and a hairline
  // says where the App ends.
  screenOutlined: {
    borderRadius: { default: radius.lg, [media.maxSm]: 0 },
    cornerShape: radius.shape,
    boxShadow: {
      default: `0 0 0 ${size.hairline} ${colors.border}`,
      [media.maxSm]: "none",
    },
  },
});

/** The App's preview at `width`, named `label`, on the workspace's canvas. */
export const PreviewCanvas = ({
  width,
  label,
  busy = false,
  focused = false,
  onFocused,
  children,
}: {
  width: PreviewWidth;
  /** Whether keyboard focus comes to it as it shows: the person came back to it. */
  focused?: boolean;
  /** Told once keyboard focus came to it, so it comes once. */
  onFocused?: () => void;
  /** Its name, said to a screen reader. */
  label?: string;
  /** Whether it is on its way still, as a screen reader is told. */
  busy?: boolean;
  children: ReactNode;
}) => {
  const outlined = width !== "desktop";
  const section = useRef<HTMLElement>(null);
  const focusedTo = useRef(onFocused);
  useEffect(() => {
    focusedTo.current = onFocused;
  }, [onFocused]);
  useEffect(() => {
    if (focused) {
      section.current?.focus({ preventScroll: true });
      focusedTo.current?.();
    }
  }, [focused]);
  return (
    <div {...stylex.props(styles.canvas, outlined && styles.ground)}>
      <section
        aria-busy={busy || undefined}
        aria-label={label}
        ref={section}
        // Focusable by the page alone (`focused`), never in the Tab order.
        tabIndex={-1}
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
