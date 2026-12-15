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
import * as stylex from "@stylexjs/stylex";

// The New agent stage: one bare canvas with a narrow centred column, and no
// frame round anything but the one card a step needs. What moves is told in
// stage-beats.ts: words sink away, the Orb stands alone, words rise in.

const sink = stylex.keyframes({
  from: { opacity: 1, transform: "translateY(0)" },
  to: { opacity: 0, transform: "translateY(10px)" },
});

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(14px)" },
  to: { opacity: 1, transform: "translateY(0)" },
});

const appear = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const beat = stylex.keyframes({
  "0%": { opacity: 0.3 },
  "40%": { opacity: 1 },
  "80%": { opacity: 0.3 },
  "100%": { opacity: 0.3 },
});

export const newAgentStyles = stylex.create({
  canvas: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    backgroundColor: colors.background,
  },
  corner: {
    position: "absolute",
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
    zIndex: 1,
  },
  scroll: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  stage: {
    flexGrow: 1,
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    boxSizing: "border-box",
    paddingInline: size.appShellPageInline,
    paddingBlock: space["10"],
    outline: "none",
  },
  // The Orb and what stands round it. Never unmounted from step to step.
  scene: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "100%",
    maxWidth: "27rem",
    height: 128,
  },
  sceneOrbit: { height: 208 },
  sceneChat: { height: 88 },
  orb: {
    display: "grid",
    placeItems: "center",
    position: "relative",
    zIndex: 1,
    scale: "1",
    transitionProperty: "scale",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  orbAlone: { scale: "1.14" },
  orbChat: { scale: "0.66" },
  // Over the Orb once its agent is made: the whole Orb opens its look.
  look: {
    position: "absolute",
    inset: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: "transparent",
    cursor: { default: "pointer", ":disabled": "default" },
  },
  // The chat fills the page under the Orb; it scrolls, the page doesn't.
  stageChat: {
    flexShrink: 1,
    minHeight: 0,
    justifyContent: "flex-start",
    paddingInline: 0,
    paddingBlockStart: space["4"],
    paddingBlockEnd: 0,
  },
  settings: {
    position: "absolute",
    insetBlockStart: space["4"],
    insetInlineEnd: space["4"],
    zIndex: 1,
  },
  chat: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
  },
  chatHead: {
    display: "grid",
    justifyItems: "center",
    gap: space["1"],
    // Clear of the Orb's shadow, and of the ring round it.
    marginBlockStart: space["3"],
    marginBlockEnd: space["2"],
    paddingInline: space["4"],
    textAlign: "center",
  },
  typing: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    height: font.textBaseLine,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radius.circle,
    backgroundColor: colors.mutedForeground,
    animationName: { default: beat, [media.reducedMotion]: "none" },
    animationDuration: duration.agentIndicatorCircle,
    animationIterationCount: "infinite",
  },
  dotSecond: { animationDelay: duration.agentIndicatorCircleStep },
  dotThird: {
    animationDelay: `calc(2 * ${duration.agentIndicatorCircleStep})`,
  },
  starters: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["2"],
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderWidth: 0,
    minWidth: 0,
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["6"],
    width: "100%",
    maxWidth: "27rem",
    marginBlockStart: space["5"],
  },
  copyLeaving: {
    pointerEvents: "none",
    animationName: { default: sink, [media.reducedMotion]: "none" },
    animationDuration: duration.leave,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  // Three groups rise one just after the other, the title, the body, the
  // button, the first once the Orb gliding to its place is past them.
  rise: {
    width: "100%",
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
    animationDelay: duration.stagger,
  },
  riseSecond: { animationDelay: `calc(${duration.stagger} * 1.5)` },
  riseThird: { animationDelay: `calc(${duration.stagger} * 2)` },
  intro: {
    display: "grid",
    gap: space["2"],
    textAlign: "center",
    textWrap: "balance",
  },
  // In view however low the window: what is over them scrolls under them.
  actions: {
    position: "sticky",
    insetBlockEnd: 0,
    display: "grid",
    gap: space["2"],
    paddingBlock: space["3"],
    backgroundColor: colors.background,
    // Over the card's own edge too, which is drawn just outside it.
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: colors.background,
  },
  fullWidth: { width: "100%" },
  valueList: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gap: space["5"],
    width: "fit-content",
    maxWidth: "100%",
    marginInline: "auto",
    marginBlock: space["2"],
  },
  valueRow: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space["4"],
    textAlign: "start",
  },
  valueIcon: {
    display: "grid",
    placeItems: "center",
    height: font.textSmLine,
    color: colors.foreground,
  },
  card: {
    width: "100%",
    boxSizing: "border-box",
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: size.borderStrong,
    paddingBlock: space["2"],
    outline: { default: "none", [media.forcedColors]: "1px solid" },
  },
  // The connector marks, placed each frame by connector-orbit.tsx.
  orbit: {
    position: "absolute",
    insetBlockStart: "50%",
    insetInlineStart: "50%",
    width: 0,
    height: 0,
  },
  orbitMark: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    pointerEvents: "none",
    userSelect: "none",
    willChange: "transform",
  },
  orbitFace: {
    display: "grid",
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: shadow.md,
    opacity: 0.82,
    transitionProperty: "opacity, scale",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  orbitFaceActive: {
    opacity: 1,
    scale: { default: "1.1", [media.reducedMotion]: "1" },
  },
  toolList: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
  },
  toolRow: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
  },
  toolIcon: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: space["8"],
    height: space["8"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  toolIconActive: {
    backgroundColor: colors.foreground,
    color: colors.background,
  },
  toolCopy: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    flexGrow: 1,
    minWidth: 0,
  },
  toolLabel: { cursor: "pointer" },
  personalEmpty: {
    paddingBlock: space["4"],
    paddingInline: space["5"],
    textAlign: "center",
    display: "grid",
    gap: space["1"],
  },
  appear: {
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
});
