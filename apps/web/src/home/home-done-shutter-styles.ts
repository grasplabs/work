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

// Home's roller shutter (empty state): fills the card column with the
// slatted shutter, bottom rail, canvas-drawn handle and Orb, and the
// Damsko-styled tooltip anchored above the Orb's corner resting spot.

const beside = "@container (width >= 69rem)";

const slat = `color-mix(in srgb, ${colors.sidebarCard} 94%, ${colors.foreground})`;
const well = `light-dark(color-mix(in srgb, ${colors.sidebarCard} 95.5%, ${colors.foreground}), color-mix(in srgb, ${colors.sidebarCard} 95%, ${colors.foreground}))`;
const wellEdge = `color-mix(in srgb, ${colors.foreground} 5%, transparent)`;
const seam = `color-mix(in srgb, ${colors.foreground} 9%, transparent)`;
const gleam = "light-dark(#ffffffa6, #ffffff0b)";
const foot = `color-mix(in srgb, ${slat} 93%, ${colors.foreground})`;
const cut = "light-dark(#16342a18, #0003)";

const desktopHeight = `max(20rem, calc(100dvh - 2 * ${size.sidebarCardGap} - ${size.appShellBar} - ${space["5"]} - ${size.appShellPageRoomBelow}))`;
const mobileHeight = "clamp(16rem, 36svh, 20.75rem)";

export const shutterStyles = stylex.create({
  stage: {
    position: "relative",
    width: "100%",
    height: {
      default: mobileHeight,
      [beside]: desktopHeight,
    },
    isolation: "isolate",
  },
  // While opening over arriving cards, sit flush at the top of the card column
  // without displacing the cards underneath.
  overlay: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    zIndex: 4,
    pointerEvents: "none",
  },
  bay: {
    position: "absolute",
    inset: 0,
    overflow: "clip",
    pointerEvents: "none",
    isolation: "isolate",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    willChange: "transform",
  },
  back: {
    position: "absolute",
    inset: 0,
    backgroundColor: well,
    boxShadow: `inset 0 0 0 1px ${wellEdge}`,
  },
  door: {
    position: "absolute",
    inset: 0,
    height: "100%",
    willChange: "transform",
    boxShadow: `0 6px 10px -5px ${cut}`,
  },
  slats: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    insetBlockEnd: "var(--shutter-rail, 20px)",
    backgroundColor: slat,
    backgroundImage: `linear-gradient(to bottom, ${gleam} 0, transparent 1.5px, transparent 16%, transparent 84%, #00000003 calc(100% - 1px), ${seam} calc(100% - 1px))`,
    backgroundSize: "100% var(--shutter-pitch, 38px)",
    backgroundPosition: "bottom",
  },
  rail: {
    position: "absolute",
    insetBlockEnd: 0,
    insetInline: 0,
    height: "var(--shutter-rail, 20px)",
    backgroundColor: foot,
    backgroundImage: `linear-gradient(${gleam}, transparent 2px, #00000003 65%, ${cut} 100%)`,
    boxShadow: `0 1px 2px ${cut}`,
  },
  shade: {
    position: "absolute",
    inset: 0,
    backgroundImage: "linear-gradient(to bottom, #0b241e0b, transparent 12px)",
    pointerEvents: "none",
  },
  canvas: {
    display: "block",
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  },
  // Interactive hit target positioned over the settled Orb in the bottom-right corner.
  orbHit: {
    position: "absolute",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: "transparent",
    pointerEvents: "auto",
    cursor: "pointer",
    zIndex: 3,
    outline: "none",
    ":focus-visible": {
      outlineWidth: size.ringWidth,
      outlineStyle: "solid",
      outlineColor: colors.ring,
      outlineOffset: "3px",
    },
  },
  // Damsko-styled dark capsule tooltip with downward pointer nib above the Orb.
  tip: {
    position: "absolute",
    zIndex: 4,
    pointerEvents: "none",
    boxSizing: "border-box",
    padding: size.tooltipPadding,
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "CanvasText",
    color: colors.tooltipForeground,
    backgroundColor: colors.tooltip,
    backdropFilter: size.tooltipBlur,
    boxShadow: shadow.sm,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontWeight: font.weightMedium,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textWrap: "pretty",
    overflowWrap: "anywhere",
    width: "max-content",
    maxWidth: `min(${size.tooltipWidth}, calc(100% - 2 * ${space.popupGutter}))`,
    opacity: 0,
    transform: {
      default: `scale(${size.popupFromScale})`,
      [media.reducedMotion]: "none",
    },
    translate: {
      default: `0 ${size.tooltipRise}`,
      [media.reducedMotion]: "none",
    },
    transformOrigin: "var(--shutter-tip-origin, calc(100% - 36px)) 100%",
    transitionProperty: {
      default: "opacity, transform, translate",
      [media.reducedMotion]: "opacity",
    },
    transitionDuration: motionVars.tooltipLeave,
    transitionTimingFunction: duration.ease,
  },
  tipOpen: {
    opacity: 1,
    transform: "none",
    translate: "none",
    transitionDuration: motionVars.hover,
  },
  tipWords: { display: "block" },
  tipArrow: {
    position: "absolute",
    insetBlockStart: "100%",
    width: "9px",
    height: "5px",
    backgroundColor: colors.tooltip,
    clipPath: "polygon(0 0, 100% 0, 50% 100%)",
    transform: "translateX(50%)",
  },
});
