import { CheckIcon, Icon, UnplugIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, hyphenate, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { connectedButtonMarker } from "./connected-button.stylex.ts";

// The connected pill in a connector page's head. When the person may disconnect, it sits at rest as
// a green Connected pill matching Damsko's small success button and morphs smoothly on hover or
// keyboard focus into a destructive Disconnect button without changing width (both labels occupy
// one grid cell). When they cannot disconnect (for example, a member viewing a company-wide
// connection), it renders as a calm non-interactive green status pill.

const HOVER = media.hover;
const FORCED = media.forcedColors;
const REDUCED = media.reducedMotion;
// Keyboard focus only: a pointer press sets data-focus-pointer (packages/ui/src/lib/styles.ts), so
// closing a confirmation dialog opened by a click never leaves the button stuck in its hover state.
const KEY = ":focus-visible:not([data-focus-pointer])";
// Sequence the outgoing fade before the incoming fade within motionVars.swap (120ms, 0s under
// reduced motion) so Connected and Disconnect never ghost over each other.
const SWAP_OUT = `calc(${motionVars.swap} * 0.45)`;
const SWAP_IN = `calc(${motionVars.swap} * 0.55)`;

const styles = stylex.create({
  pill: {
    [iconVars.size]: sizes.iconSm,
    [iconVars.stroke]: sizes.iconStroke,
    position: "relative",
    isolation: "isolate",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["2"],
    flexShrink: 0,
    boxSizing: "border-box",
    minHeight: sizes.controlSm,
    minWidth: sizes.controlSm,
    maxWidth: "100%",
    margin: 0,
    paddingBlock: `calc((${sizes.controlSm} - ${font.textSmLine}) / 2)`,
    paddingInline: space["3"],
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: { default: "currentColor", [FORCED]: "ButtonText" },
    borderRadius: radius.full,
    cornerShape: "round",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: "normal",
    textAlign: "center",
    whiteSpace: "nowrap",
    userSelect: "none",
    color: colors.successFillForeground,
    backgroundColor: colors.successFill,
    boxShadow: shadow.bevelSuccess,
  },
  interactive: {
    WebkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
    cursor: "pointer",
    color: {
      default: colors.successFillForeground,
      ":hover": { default: null, [HOVER]: colors.destructiveFillForeground },
      [KEY]: colors.destructiveFillForeground,
      ":active": {
        default: colors.destructiveFillForeground,
        [HOVER]: colors.destructiveFillForeground,
      },
    },
    backgroundColor: {
      default: colors.successFill,
      ":hover": {
        default: null,
        [HOVER]: colors.destructiveFill,
      },
      [KEY]: colors.destructiveFill,
      ":active": {
        default: colors.destructiveFillActive,
        [HOVER]: colors.destructiveFillActive,
      },
    },
    boxShadow: {
      default: shadow.bevelSuccess,
      ":hover": { default: null, [HOVER]: shadow.bevelDestructiveHover },
      [KEY]: shadow.bevelDestructive,
      ":active": {
        default: shadow.bevelDestructivePress,
        [HOVER]: shadow.bevelDestructivePress,
      },
    },
    transform: {
      default: null,
      ":active": {
        default: `scale(${sizes.buttonPressScale})`,
        [REDUCED]: "none",
      },
    },
    transitionProperty: "transform, background-color, box-shadow, color",
    transitionDuration: `${motionVars.press}, ${duration.hover}, ${duration.hover}, ${duration.hover}`,
    transitionTimingFunction: duration.ease,
  },
  forcedFocus: {
    outlineColor: {
      default: null,
      [FORCED]: { default: null, ":focus-visible": "Highlight" },
    },
  },
  // The success gradient stands in its own layer so it crossfades smoothly as the destructive red
  // fill takes over, instead of snapping on background-image change.
  successLight: {
    position: "absolute",
    zIndex: -1,
    inset: 0,
    borderRadius: "inherit",
    cornerShape: "inherit",
    backgroundImage: { default: colors.successLight, [FORCED]: "none" },
    backgroundSize: sizes.successLightSize,
    backgroundPosition: sizes.successLightRest,
    pointerEvents: "none",
  },
  successLightLive: {
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: 0,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: 0,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: 0,
        [HOVER]: 0,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // The top sheen matching Damsko's filled buttons.
  sheen: {
    position: "absolute",
    zIndex: -1,
    inset: 0,
    borderRadius: "inherit",
    cornerShape: "inherit",
    backgroundImage: {
      default: `linear-gradient(${colors.buttonSheen}, transparent)`,
      [FORCED]: "none",
    },
    opacity: 0.6,
    pointerEvents: "none",
  },
  sheenLive: {
    opacity: {
      default: 0.6,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: 1,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: 1,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: 0.3,
        [HOVER]: 0.3,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Both labels occupy the same grid cell so the button's width is max(Connected, Disconnect) in
  // every locale, with zero layout shift on hover or focus.
  stack: {
    display: "inline-grid",
    alignItems: "center",
    justifyItems: "center",
    minWidth: 0,
    maxWidth: "100%",
  },
  layer: {
    gridArea: "1 / 1",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["2"],
    minWidth: 0,
    maxWidth: "100%",
    whiteSpace: "nowrap",
    transitionProperty: "opacity, visibility",
    transitionTimingFunction: duration.ease,
  },
  restLayer: {
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: 0,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: 0,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: 0,
        [HOVER]: 0,
      },
    },
    visibility: {
      default: "visible",
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: "hidden",
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: "hidden",
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: "hidden",
        [HOVER]: "hidden",
      },
    },
    transitionDuration: {
      default: SWAP_IN,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: SWAP_OUT,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: SWAP_OUT,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: SWAP_OUT,
        [HOVER]: SWAP_OUT,
      },
    },
    transitionDelay: {
      default: SWAP_OUT,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: "0s",
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: "0s",
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: "0s",
        [HOVER]: "0s",
      },
    },
  },
  hoverLayer: {
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: 1,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: 1,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: 1,
        [HOVER]: 1,
      },
    },
    visibility: {
      default: "hidden",
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: "visible",
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: "visible",
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: "visible",
        [HOVER]: "visible",
      },
    },
    transitionDuration: {
      default: SWAP_OUT,
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: SWAP_IN,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: SWAP_IN,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: SWAP_IN,
        [HOVER]: SWAP_IN,
      },
    },
    transitionDelay: {
      default: "0s",
      [stylex.when.ancestor(":hover", connectedButtonMarker)]: {
        default: null,
        [HOVER]: SWAP_OUT,
      },
      [stylex.when.ancestor(KEY, connectedButtonMarker)]: SWAP_OUT,
      [stylex.when.ancestor(":active", connectedButtonMarker)]: {
        default: SWAP_OUT,
        [HOVER]: SWAP_OUT,
      },
    },
  },
});

export interface ConnectedButtonProps {
  /** Resting label shown while connected ("Connected"). */
  connectedLabel: string;
  /** Hover and keyboard-focus label when disconnecting is allowed ("Disconnect"). */
  disconnectLabel: string;
  /** Accessible name when interactive, containing both the state and action (WCAG 2.5.3). */
  actionAriaLabel?: string;
  /** Opens the disconnect confirmation (or account chooser). Omitted when this person cannot disconnect. */
  onDisconnect?: () => void;
}

/**
 * A connected connector's green status pill. When `onDisconnect` is given, hovering or focusing it
 * morphs it cleanly into a destructive Disconnect button without changing width.
 */
export const ConnectedButton = ({
  connectedLabel,
  disconnectLabel,
  actionAriaLabel,
  onDisconnect,
}: ConnectedButtonProps) => {
  if (onDisconnect === undefined) {
    return (
      <span
        data-slot="connected-status"
        {...stylex.props(styles.pill, hyphenate)}
      >
        <span aria-hidden="true" {...stylex.props(styles.successLight)} />
        <span aria-hidden="true" {...stylex.props(styles.sheen)} />
        <Icon icon={CheckIcon} />
        <span>{connectedLabel}</span>
      </span>
    );
  }
  return (
    <button
      aria-label={actionAriaLabel ?? `${connectedLabel}. ${disconnectLabel}`}
      data-slot="connected-action"
      onClick={onDisconnect}
      type="button"
      {...stylex.props(
        connectedButtonMarker,
        styles.pill,
        hyphenate,
        styles.interactive,
        focusRing,
        styles.forcedFocus
      )}
    >
      <span
        aria-hidden="true"
        {...stylex.props(styles.successLight, styles.successLightLive)}
      />
      <span
        aria-hidden="true"
        {...stylex.props(styles.sheen, styles.sheenLive)}
      />
      <span aria-hidden="true" {...stylex.props(tapTarget)} />
      {/* Both labels stay stacked for stable width; the button's aria-label announces the action. */}
      <span aria-hidden="true" {...stylex.props(styles.stack)}>
        <span {...stylex.props(styles.layer, styles.restLayer)}>
          <Icon icon={CheckIcon} />
          <span>{connectedLabel}</span>
        </span>
        <span {...stylex.props(styles.layer, styles.hoverLayer)}>
          <Icon icon={UnplugIcon} />
          <span>{disconnectLabel}</span>
        </span>
      </span>
    </button>
  );
};
