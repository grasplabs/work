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
import * as stylex from "@stylexjs/stylex";

// The look of the document editor (document-editor.tsx): what is written
// wears these styles as each node's class (extensions.ts hands them to
// Tiptap), so the page reads as an editorial document in light and dark
// alike; then the ribbon docked under the page's bar, the bubble over a
// selection and the slash menu. Every value is one of Damsko's tokens.

const grow = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.97)" },
  to: { opacity: 1, transform: "none" },
});

// Grasp writing over a passage: a soft light passing over it, again and again.
const sweep = stylex.keyframes({
  from: { backgroundPosition: "100% 0" },
  to: { backgroundPosition: "-100% 0" },
});

/** Grasp's evergreen, at `percent` strength over the page. */
const evergreen = (percent: number) =>
  `color-mix(in oklch, ${colors.primary} ${String(percent)}%, transparent)`;

export const editorStyles = stylex.create({
  frame: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    width: "100%",
    minWidth: 0,
  },
  // The written document: the page's column of reading.
  document: {
    minHeight: space["24"],
    outline: "none",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: colors.bodyForeground,
    caretColor: colors.foreground,
    "::selection": { backgroundColor: colors.inputSelection },
  },
  editable: { cursor: "text" },
  // While Grasp rewrites it: locked, the words a step back; the status
  // line above it shimmers.
  rewriting: {
    color: colors.mutedForeground,
    cursor: "progress",
    caretColor: "transparent",
  },
  // An empty node's words: its placeholder, quiet, taking no room.
  placeholder: {
    "::before": {
      content: "attr(data-placeholder)",
      float: "inline-start",
      height: 0,
      color: colors.subtleForeground,
      pointerEvents: "none",
    },
  },
  paragraph: {
    marginBlockStart: { default: space["3"], ":first-child": 0 },
    marginBlockEnd: 0,
  },
  // Headings by their level: 1 and 2 in the serif, 3 a step up in the sans.
  heading: {
    marginBlockStart: { default: space["8"], ":first-child": 0 },
    marginBlockEnd: 0,
    fontFamily: { default: font.sans, ":is(h1, h2)": font.serif },
    fontSize: {
      default: font.textLg,
      ":is(h1)": font.headingMd,
      ":is(h2)": font.headingSm,
    },
    lineHeight: {
      default: font.textLgLine,
      ":is(h1)": font.headingMdLine,
      ":is(h2)": font.headingSmLine,
    },
    fontWeight: {
      default: font.weightSemibold,
      ":is(h1, h2)": font.weightNormal,
    },
    letterSpacing: { default: null, ":is(h1, h2)": font.trackingTitle },
    color: colors.foreground,
  },
  list: {
    marginBlockStart: { default: space["3"], ":first-child": 0 },
    marginBlockEnd: 0,
    paddingInlineStart: space["6"],
  },
  bullets: { listStyleType: "disc" },
  numbers: { listStyleType: "decimal" },
  item: {
    marginBlockStart: { default: space["1"], ":first-child": 0 },
    paddingInlineStart: space["1"],
    "::marker": { color: colors.mutedForeground },
  },
  // A checklist: no bullets, each item's box before its words.
  tasks: {
    marginBlockStart: { default: space["3"], ":first-child": 0 },
    marginBlockEnd: 0,
    paddingInlineStart: 0,
    listStyleType: "none",
  },
  task: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    marginBlockStart: { default: space["1"], ":first-child": 0 },
    accentColor: colors.primary,
  },
  quote: {
    marginBlockStart: { default: space["4"], ":first-child": 0 },
    marginBlockEnd: 0,
    marginInline: 0,
    paddingInlineStart: space["4"],
    borderInlineStartWidth: "2px",
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
    color: colors.mutedForeground,
  },
  rule: {
    marginBlock: space["8"],
    borderWidth: 0,
    borderBlockStartWidth: sizes.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  inlineCode: {
    paddingInline: space["1"],
    borderRadius: radius.sm,
    backgroundColor: colors.codeBg,
    fontFamily: font.mono,
    fontSize: "0.875em",
  },
  codeBlock: {
    marginBlockStart: { default: space["4"], ":first-child": 0 },
    marginBlockEnd: 0,
    padding: space["4"],
    overflowX: "auto",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.codeBg,
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    whiteSpace: "pre",
  },
  strong: { fontWeight: font.weightSemibold, color: colors.foreground },
  emphasis: { fontStyle: "italic" },
  deleted: {
    textDecorationLine: "line-through",
    color: colors.mutedForeground,
  },
  highlight: {
    paddingInline: "0.1em",
    borderRadius: radius.xs,
    backgroundColor: colors.warningSubtle,
    color: "inherit",
  },
  link: {
    color: colors.foreground,
    textDecorationLine: "underline",
    textDecorationColor: colors.border,
    textUnderlineOffset: "0.2em",
    cursor: "pointer",
  },
  // A table: hairlines between cells, the head quiet and medium.
  table: {
    width: "100%",
    marginBlockStart: { default: space["4"], ":first-child": 0 },
    borderCollapse: "collapse",
    tableLayout: "auto",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  tableCell: {
    minWidth: space["20"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderWidth: sizes.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    textAlign: "start",
    verticalAlign: "top",
  },
  tableHead: {
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
    backgroundColor: colors.muted,
  },
  // A callout: a note set apart by its tint.
  callout: {
    marginBlockStart: { default: space["4"], ":first-child": 0 },
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    borderWidth: { default: 0, [media.forcedColors]: sizes.hairline },
    borderStyle: "solid",
    borderColor: "CanvasText",
    color: colors.foreground,
  },
  note: { backgroundColor: colors.muted },
  tip: { backgroundColor: colors.successSubtle },
  important: { backgroundColor: colors.infoSubtle },
  warning: { backgroundColor: colors.warningSubtle },
  caution: { backgroundColor: colors.destructiveSubtle },
  // A collapsible section: its toggle, then its summary and its body.
  details: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space["2"],
    alignItems: "start",
    marginBlockStart: { default: space["3"], ":first-child": 0 },
  },
  // Tiptap's holder of the summary and the body gives way to the grid.
  detailsHolder: { display: "contents" },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: space["6"],
    height: font.textBaseLine,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: { default: "transparent", ":hover": colors.accent },
    color: colors.mutedForeground,
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    "::before": {
      content: "''",
      width: "0.4em",
      height: "0.4em",
      borderInlineEndWidth: "1.5px",
      borderBlockEndWidth: "1.5px",
      borderInlineEndStyle: "solid",
      borderBlockEndStyle: "solid",
      borderColor: "currentColor",
      transform: "rotate(-45deg)",
      transitionProperty: "transform",
      transitionDuration: duration.mark,
      transitionTimingFunction: duration.ease,
    },
  },
  toggleOpen: { "::before": { transform: "rotate(45deg)" } },
  summary: {
    gridColumn: "2",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  detailsBody: { gridColumn: "2" },
  // The ribbon: one calm row of 36px docked flush under the page's bar,
  // its groups between hairlines, Grasp's writing help and whether it is
  // saved at its end; it scrolls sideways where the page is narrow.
  ribbon: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    height: `calc(${space["8"]} + ${space["1"]})`,
    paddingInline: sizes.appShellPageInline,
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
    whiteSpace: "nowrap",
    backgroundColor: colors.card,
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
  },
  ribbonGroup: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  // Its end: Grasp's writing help, the page's width and whether it is saved.
  ribbonEnd: { marginInlineStart: "auto" },
  divider: {
    width: sizes.hairline,
    height: space["5"],
    marginInline: space["1"],
    backgroundColor: colors.border,
    flexShrink: 0,
  },
  linkField: { width: "16rem", maxWidth: "100%" },
  // The status line while Grasp rewrites, and its Undo once it is done.
  status: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: sizes.controlSm,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // A popup over the document: the bubble bar and the slash menu.
  popup: {
    position: "fixed",
    inset: "auto",
    margin: 0,
    boxSizing: "border-box",
    padding: space["1"],
    borderWidth: { default: 0, [media.forcedColors]: sizes.hairline },
    borderStyle: "solid",
    borderColor: "CanvasText",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: shadow.popupShadow,
    color: colors.foreground,
    overflow: "visible",
    transformOrigin: "var(--transform-origin)",
    animationName: { default: grow, [media.reducedMotion]: "none" },
    animationDuration: duration.popup,
    animationTimingFunction: duration.ease,
  },
  bubble: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
  },
  menu: {
    width: "15rem",
    maxHeight: "min(24rem, 50dvh)",
    overflowY: "auto",
  },
  menuList: { margin: 0, padding: 0, listStyleType: "none" },
  menuRow: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    padding: space.menuItemPadding,
    borderRadius: radius.md,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    userSelect: "none",
  },
  menuChosen: {
    backgroundColor: {
      default: colors.accentHighlight,
      [media.forcedColors]: "Highlight",
    },
    color: {
      default: colors.foreground,
      [media.forcedColors]: "HighlightText",
    },
  },
  menuIcon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  // Ask Grasp AI, first in the menu: in Grasp's evergreen.
  menuAi: { color: colors.primary, fontWeight: font.weightMedium },
  menuAiIcon: { color: colors.primary },
  menuNone: {
    margin: 0,
    padding: space.menuItemPadding,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // The passage the person asks Grasp about: still marked as the focus
  // goes to the prompt.
  aiAsking: {
    backgroundColor: {
      default: colors.inputSelection,
      [media.forcedColors]: "Highlight",
    },
  },
  // The passage Grasp writes over: a soft evergreen light passing over it;
  // under reduced motion, the tint alone.
  aiWriting: {
    borderRadius: radius.xs,
    backgroundColor: evergreen(10),
    backgroundImage: {
      default: `linear-gradient(90deg, transparent 0%, ${evergreen(22)} 50%, transparent 100%)`,
      [media.reducedMotion]: "none",
    },
    backgroundSize: "200% 100%",
    backgroundRepeat: "no-repeat",
    animationName: { default: sweep, [media.reducedMotion]: "none" },
    animationDuration: duration.work,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  // The passage Grasp's suggestion would replace: a step back while it waits.
  aiSuggested: {
    color: colors.mutedForeground,
    backgroundColor: evergreen(6),
    borderRadius: radius.xs,
  },
  // A check's suggestion: an underline under its words, coloured by its kind.
  checkMark: {
    textDecorationLine: "underline",
    textDecorationThickness: "2px",
    textUnderlineOffset: "0.25em",
    textDecorationSkipInk: "none",
    cursor: "pointer",
  },
  checkGrammar: {
    textDecorationStyle: "wavy",
    textDecorationColor: `color-mix(in oklch, ${colors.destructive} 70%, transparent)`,
  },
  checkClarity: {
    textDecorationStyle: "solid",
    textDecorationColor: `color-mix(in oklch, ${colors.warning} 70%, transparent)`,
  },
  checkBrain: {
    textDecorationStyle: "solid",
    textDecorationColor: evergreen(70),
  },
  // The suggestion open in its popover: its words lightly washed.
  checkChosen: {
    borderRadius: radius.xs,
    backgroundColor: {
      default: colors.accentHighlight,
      [media.forcedColors]: "Highlight",
    },
  },
});
