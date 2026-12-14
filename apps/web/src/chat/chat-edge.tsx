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
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { shortcutLabel } from "../shortcuts.ts";
import { useOpenChat } from "./chat-presence.ts";
import { chatKey } from "./global-chat.tsx";

const active = ":is(:hover, :focus-visible)";
const cardInnerRadius = `max(0px, calc(${radius.md} - ${size.hairline}))`;
const cardEdgeOffset = {
  default: size.sidebarCardGap,
  [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline})`,
};
const mistEdgeTone = `light-dark(color-mix(in oklch, ${colors.foreground} 4%, transparent), color-mix(in oklch, ${colors.foreground} 6%, transparent))`;
const mistMidTone = `light-dark(color-mix(in oklch, ${colors.foreground} 1.4%, transparent), color-mix(in oklch, ${colors.foreground} 2.2%, transparent))`;
const gripTone = `light-dark(color-mix(in oklch, ${colors.foreground} 22%, transparent), color-mix(in oklch, ${colors.foreground} 30%, transparent))`;

// Rendered inside SidebarProvider's isolated stacking context (outside AppShellCard
// and Panels' overflow: clip containers) so the clickable edge strip extends cleanly
// across the outer right shell gutter all the way to the rightmost pixel of the window
// while remaining strictly below dialogs, sheets, popovers, and toasts.
const styles = stylex.create({
  trigger: {
    position: "fixed",
    insetBlock: 0,
    right: 0,
    // 16px inside the card + card border (lg+) + outer right shell gutter:
    // stays clear of right-aligned header actions (24px inset) and Tune Home (18px inset).
    width: {
      default: `calc(16px + ${size.sidebarCardGap})`,
      [media.lg]: `calc(16px + ${size.sidebarCardGap} + ${size.hairline})`,
    },
    zIndex: 25,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    cursor: "pointer",
    color: colors.foreground,
    outlineWidth: 0,
  },
  reveal: {
    position: "absolute",
    pointerEvents: "none",
    opacity: { default: 0, [stylex.when.ancestor(active)]: 1 },
    transitionProperty: "opacity, transform",
    transitionDuration: motionVars.popup,
    transitionTimingFunction: duration.ease,
  },
  // Feather-soft curved-edge paper-mist gradient flush with the card's inner right edge.
  mist: {
    insetBlock: {
      default: 0,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline})`,
    },
    right: cardEdgeOffset,
    width: "28px",
    borderTopRightRadius: { default: 0, [media.lg]: cardInnerRadius },
    borderBottomRightRadius: { default: 0, [media.lg]: cardInnerRadius },
    cornerShape: radius.shape,
    backgroundImage: `linear-gradient(to left, ${mistEdgeTone}, ${mistMidTone} 54%, transparent)`,
  },
  // Delicate centered 3px x 32px soft rounded grip pill inside the card's right edge.
  grip: {
    top: "50%",
    right: {
      default: `calc(${size.sidebarCardGap} + 6px)`,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline} + 6px)`,
    },
    width: "3px",
    height: "32px",
    borderRadius: radius.full,
    backgroundColor: gripTone,
    transform: {
      default: "translate(2px, -50%) scaleY(0.84)",
      [stylex.when.ancestor(active)]: "translate(0, -50%) scaleY(1)",
      [media.reducedMotion]: "translate(0, -50%)",
    },
  },
  // Damsko pill matching Grasp's pill buttons and controls.
  label: {
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(active)]: "auto",
    },
    top: "50%",
    right: {
      default: `calc(${size.sidebarCardGap} + 18px)`,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline} + 18px)`,
    },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    height: space["8"],
    paddingInline: "13px",
    gap: space["2"],
    borderRadius: radius.full,
    cornerShape: "round",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.controlBorder,
      [stylex.when.ancestor(":focus-visible")]: colors.ring,
    },
    backgroundColor: {
      default: colors.card,
      ":hover": colors.controlHover,
    },
    boxShadow: {
      default: shadow.sm,
      ":hover": shadow.md,
      [stylex.when.ancestor(":focus-visible")]:
        `0 0 0 2px ${colors.ring}, ${shadow.sm}`,
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: "normal",
    color: colors.foreground,
    whiteSpace: "nowrap",
    transform: {
      default: "translate(5px, -50%) scale(0.97)",
      [stylex.when.ancestor(active)]: "translate(0, -50%) scale(1)",
      [media.reducedMotion]: "translate(0, -50%)",
    },
    transitionProperty:
      "opacity, transform, background-color, border-color, box-shadow",
    transitionDuration: `${motionVars.popup}, ${motionVars.popup}, ${duration.hover}, ${duration.hover}, ${duration.hover}`,
    // Bridge the narrow gap between the pill and the right-edge hit zone so moving onto it stays hovered.
    "::before": {
      content: '""',
      position: "absolute",
      insetBlock: "-6px",
      left: "100%",
      width: "12px",
    },
  },
  // Soft muted shortcut typography inside the pill (no boxy keycap rectangle).
  key: {
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: 1,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
});

/**
 * Right-edge chat opener for desktop viewports with a fine pointer:
 * reveals a soft curved-edge paper mist, grip, and Damsko `Chat` pill on hover
 * or keyboard focus, and opens the docked chat when clicking anywhere along the
 * right edge (including the outer shell gutter) or on the revealed pill.
 */
export const ChatEdge = () => {
  const { t } = useLingui();
  const openHere = useOpenChat();
  const key = chatKey.toUpperCase();
  return (
    <button
      aria-expanded={false}
      aria-keyshortcuts={`Control+${key} Meta+${key}`}
      aria-label={t`Show or hide the chat`}
      data-chat-edge=""
      data-slot="chat-toggle"
      onClick={() => {
        openHere("docked");
      }}
      type="button"
      {...stylex.props(stylex.defaultMarker(), styles.trigger)}
    >
      <span
        aria-hidden="true"
        data-slot="chat-edge-mist"
        {...stylex.props(styles.reveal, styles.mist)}
      />
      <span
        aria-hidden="true"
        data-slot="chat-edge-grip"
        {...stylex.props(styles.reveal, styles.grip)}
      />
      <span
        aria-hidden="true"
        data-slot="chat-edge-pill"
        {...stylex.props(styles.reveal, styles.label)}
      >
        {t`Chat`}
        <kbd {...stylex.props(styles.key)}>{shortcutLabel(chatKey)}</kbd>
      </span>
    </button>
  );
};
