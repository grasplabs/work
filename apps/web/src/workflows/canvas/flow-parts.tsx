import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The parts a flow is drawn with, on StyleX and Damsko's tokens alone, in
// AI Elements' shape (Node, its header, title and content), so they can
// move into Damsko once they are right: they know nothing of workflows,
// only of a flow's nodes, the marks that say what kind each is, the stops
// along its spine, the labels on its lines and a place to add one more.
// The words and marks come from whoever draws the flow.

/** A mark's colour: one accent per kind of node, rationed. */
export type FlowTone =
  | "neutral"
  | "info"
  | "warning"
  | "success"
  | "destructive"
  | "lavender"
  | "mint";

/** How a run left a node, when one is laid over the flow. */
export type FlowNodeState = "done" | "running" | "waiting" | "failed" | "idle";

const tones = stylex.create({
  neutral: { backgroundColor: colors.muted, color: colors.mutedForeground },
  info: { backgroundColor: colors.infoSubtle, color: colors.info },
  warning: { backgroundColor: colors.warningSubtle, color: colors.warning },
  success: { backgroundColor: colors.successSubtle, color: colors.success },
  destructive: {
    backgroundColor: colors.destructiveSubtle,
    color: colors.destructive,
  },
  lavender: {
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 16%, ${colors.card})`,
    color: colors.lavender,
  },
  mint: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 22%, ${colors.card})`,
    color: colors.pine,
  },
});

const styles = stylex.create({
  mark: {
    display: "inline-grid",
    flexShrink: 0,
    placeItems: "center",
    width: "1.5rem",
    height: "1.5rem",
    borderRadius: radius.full,
    [iconVars.size]: "0.875rem",
  },
  node: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    minWidth: "15rem",
    maxWidth: "24rem",
    padding: space["1"],
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: `${shadow.sm}, 0 0 0 ${size.hairline} ${colors.border}`,
    color: colors.foreground,
    fontFamily: font.sans,
    textAlign: "start",
    transitionProperty: "box-shadow, opacity",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  nodeButton: {
    cursor: "pointer",
    borderWidth: 0,
    boxShadow: {
      default: `${shadow.sm}, 0 0 0 ${size.hairline} ${colors.border}`,
      ":hover": `${shadow.md}, 0 0 0 ${size.hairline} ${colors.borderStrongColor}`,
    },
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: colors.ring,
    outlineOffset: "2px",
  },
  // A node its run did not reach: present, but quiet.
  quiet: { opacity: 0.45 },
  // The node open beside the canvas: ringed in the focus colour.
  selected: {
    boxShadow: `${shadow.md}, 0 0 0 2px ${colors.ring}`,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: "2rem",
    paddingInline: space["2"],
    paddingBlock: space["1"],
  },
  kind: {
    flexGrow: 1,
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  // What it does, in a sentence, on a quiet inset under its kind.
  content: {
    paddingInline: space["3"],
    paddingBlock: space["2"],
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.bodyForeground,
    textWrap: "pretty",
  },
  // Where it starts and where it ends: a pill on the ground.
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["4"],
    paddingBlock: space["1"],
    backgroundColor: colors.card,
    borderRadius: radius.full,
    boxShadow: `${shadow.sm}, 0 0 0 ${size.hairline} ${colors.border}`,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    whiteSpace: "nowrap",
  },
  // A numbered stop on the spine.
  stop: {
    display: "inline-grid",
    placeItems: "center",
    width: "1.75rem",
    height: "1.75rem",
    backgroundColor: colors.card,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
  },
  // A word on a line: which way a branch goes.
  label: {
    display: "inline-flex",
    alignItems: "center",
    paddingInline: space["2"],
    paddingBlock: "0.125rem",
    backgroundColor: colors.card,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}`,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  state: {
    position: "absolute",
    insetBlockStart: `calc(-1 * ${space["2"]})`,
    insetInlineEnd: `calc(-1 * ${space["2"]})`,
    display: "grid",
    placeItems: "center",
    width: "1.125rem",
    height: "1.125rem",
    borderRadius: radius.circle,
    boxShadow: `0 0 0 2px ${colors.card}`,
    [iconVars.size]: "0.75rem",
  },
  stateDone: {
    backgroundColor: colors.successFill,
    color: colors.successFillForeground,
  },
  stateFailed: {
    backgroundColor: colors.destructiveFill,
    color: colors.destructiveFillForeground,
  },
  stateWaiting: { backgroundColor: colors.warning, color: colors.card },
  stateRunning: { backgroundColor: colors.info, color: colors.card },
});

/** A kind's mark: its icon on a round tint of its accent. */
export const FlowMark = ({
  icon,
  tone = "neutral",
}: {
  icon: IconData;
  tone?: FlowTone;
}) => (
  <span aria-hidden="true" {...stylex.props(styles.mark, tones[tone])}>
    <Icon icon={icon} />
  </span>
);

/** A node of the flow: a card lifted off the ground; pressable when `onSelect` is given. */
export const FlowNode = ({
  children,
  label,
  onSelect,
  quiet = false,
  selected,
  state,
  stateIcon,
}: {
  children: ReactNode;
  /** What it is, for a screen reader, when it is pressable. */
  label?: string;
  onSelect?: () => void;
  /** Present but not reached: a run laid over the flow passed it by. */
  quiet?: boolean;
  /** Open beside the canvas: drawn ringed, and said as pressed; left out where nothing opens. */
  selected?: boolean;
  /** How a run left it. */
  state?: FlowNodeState;
  /** The mark for that state. */
  stateIcon?: IconData;
}) => {
  const mark =
    state === undefined ||
    state === "idle" ||
    stateIcon === undefined ? null : (
      <span
        aria-hidden="true"
        {...stylex.props(
          styles.state,
          state === "done" && styles.stateDone,
          state === "failed" && styles.stateFailed,
          state === "waiting" && styles.stateWaiting,
          state === "running" && styles.stateRunning
        )}
      >
        <Icon icon={stateIcon} />
      </span>
    );
  if (onSelect === undefined) {
    return (
      <div
        {...stylex.props(
          styles.node,
          quiet && styles.quiet,
          selected === true && styles.selected
        )}
      >
        {children}
        {mark}
      </div>
    );
  }
  return (
    <button
      aria-label={label}
      aria-pressed={selected}
      onClick={onSelect}
      type="button"
      {...stylex.props(
        styles.node,
        styles.nodeButton,
        quiet && styles.quiet,
        selected === true && styles.selected
      )}
    >
      {children}
      {mark}
    </button>
  );
};

/** A node's head: its mark, the kind of node in a word, and an action at its end. */
export const FlowNodeHeader = ({
  mark,
  children,
  action,
}: {
  mark: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <span {...stylex.props(styles.header)}>
    {mark}
    <span {...stylex.props(styles.kind)}>{children}</span>
    {action}
  </span>
);

/** What a node does, in a sentence, on the inset under its head. */
export const FlowNodeContent = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.content)}>{children}</span>
);

/** Where the flow starts or ends: a pill with its mark. */
export const FlowPill = ({
  mark,
  children,
}: {
  mark: ReactNode;
  children: ReactNode;
}) => (
  <span {...stylex.props(styles.pill)}>
    {mark}
    {children}
  </span>
);

/** A numbered stop on the flow's spine. */
export const FlowStop = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.stop)}>{children}</span>
);

/** A word on a line: which way a branch goes ("If true"). */
export const FlowLabel = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.label)}>{children}</span>
);
