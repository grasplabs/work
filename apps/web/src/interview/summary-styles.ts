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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { lineRow } from "./transcript-looks.stylex.ts";

const wide = "@media (width >= 62rem)";
const desktop = "@media (width >= 75rem)";
/** Room to keep the answer to the summary in sight while the cards scroll under it. */
const roomy = "@container interview (width >= 40rem) and (height >= 44rem)";
const medium = "@media (40rem <= width < 62rem)";
const touch = "@media not ((hover: hover) and (pointer: fine))";
const arrive = stylex.keyframes({
  from: {
    opacity: 0,
    transform: "translateY(14px) rotate(-1.5deg) scale(.96)",
  },
  to: { opacity: 1, transform: "none" },
});
// The stack opens from one edge. The next card starts at the angle of
// the right-hand card, with the picture settling just after the paper.
const fan = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(14px) scale(.96)" },
  to: { opacity: 1 },
});
const present = stylex.keyframes({
  from: {
    opacity: 0,
    transform:
      "perspective(900px) translateY(28px) rotateX(-9deg) rotate(-2deg) scale(.925)",
  },
  to: { opacity: 1, transform: "none" },
});
const advance = stylex.keyframes({
  from: { opacity: 0, transform: "translate(6%, 3%) rotate(5deg) scale(.97)" },
  // Cover the outgoing words before the new picture or statement lands.
  "15%": { opacity: 1 },
  to: { opacity: 1, transform: "none" },
});
const retire = stylex.keyframes({
  from: { opacity: 1, transform: "none" },
  to: { opacity: 0, transform: "translate(-9%, 2%) rotate(-5deg) scale(.94)" },
});
const lift = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(16px) rotate(-8deg) scale(.8)" },
  "66%": {
    opacity: 1,
    transform: "translateY(-3px) rotate(1deg) scale(1.025)",
  },
  to: { opacity: 1, transform: "none" },
});
const read = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(7px)" },
  to: { opacity: 1, transform: "none" },
});
const pop = stylex.keyframes({
  from: { opacity: 0, transform: "scale(.9)" },
  to: { opacity: 1, transform: "none" },
});
const entrance = {
  animationName: { default: arrive, [media.reducedMotion]: "none" },
  animationDuration: duration.open,
  animationTimingFunction: duration.ease,
} as const;
const edge = {
  borderStyle: "solid",
  borderWidth: size.hairline,
  borderColor: `color-mix(in oklab, ${colors.foreground} 15%, ${colors.card})`,
} as const;
const row = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: space["2"],
} as const;
const copy = {
  fontFamily: font.sans,
  fontSize: font.textBase,
  lineHeight: font.textBaseLine,
  letterSpacing: font.trackingUi,
  color: colors.foreground,
  textAlign: "center",
  overflowWrap: "anywhere",
  whiteSpace: "pre-wrap",
} as const;
const fade = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
const renew = stylex.keyframes({
  "0%": { opacity: 0 },
  "12%": { opacity: 1 },
  "60%": { opacity: 1 },
  "100%": { opacity: 0 },
});
const orbSide = { default: "68px", [media.sm]: "88px" };
const gap = space["4"];
export const styles = stylex.create({
  canvas: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  book: {
    overflowY: "auto",
    overflowX: "hidden",
    minHeight: 0,
    flexGrow: 1,
    overflowWrap: "anywhere",
    scrollPaddingBlockStart: "6rem",
    scrollPaddingBlockEnd: { default: space["6"], [roomy]: "5.5rem" },
    // What scrolls on fades out at the foot, never cut off in a straight line.
    maskImage: "linear-gradient(to top, transparent, black 1.25rem)",
  },
  page: {
    maxWidth: "66rem",
    marginInline: "auto",
    paddingInline: { default: space["4"], [media.sm]: space["6"] },
    paddingBlockEnd: space["6"],
  },
  // The pages have their row at the foot too.
  paged: {
    scrollPaddingBlockEnd: { default: space["6"], [roomy]: "8.5rem" },
  },
  wide: { maxWidth: "78rem" },
  intro: {
    position: {
      default: "sticky",
      "@container interview (height < 30rem)": "static",
    },
    insetBlockStart: 0,
    zIndex: 2,
    backgroundColor: colors.background,
    marginInline: "-1rem",
    paddingInline: "1rem",
    display: "flex",
    alignItems: "center",
    flexDirection: "column",
    gap: space["2"],
    paddingBlockStart: { default: space["3"], [media.sm]: space["5"] },
    // The rest of the gap is the cards' own (`points`).
    paddingBlockEnd: { default: space["1"], [media.sm]: space["2"] },
  },
  title: {
    transitionProperty: {
      default: "opacity, transform",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.arrive,
    transitionTimingFunction: duration.ease,
    textAlign: "center",
    margin: 0,
    fontFamily: font.serif,
    fontWeight: font.weightNormal,
    fontSize: "clamp(1.45rem, 3vw, 2.5rem)",
    lineHeight: 1.13,
    letterSpacing: "-0.035em",
    color: colors.foreground,
    textWrap: "balance",
  },
  untitled: { opacity: 0, transform: "translateY(8px)" },
  // Only the book scrolls. Reserve the actual height of the cloud, including
  // wrapped translations, above the safe area and below every action.
  speaker: {
    display: "grid",
    // He stands still at its foot as the cloud grows and shrinks above it.
    alignItems: "end",
    gridTemplateColumns: {
      default: "minmax(0, auto) 68px",
      [media.sm]: "minmax(0, auto) 88px",
    },
    gap: space["5"],
    flexShrink: 0,
    justifyContent: "flex-end",
    paddingInline: { default: space["3"], [media.sm]: space["6"] },
    paddingBlockStart: space["2"],
    paddingBlockEnd: `max(${space["4"]}, env(safe-area-inset-bottom))`,
  },
  stephen: { width: orbSide, height: orbSide },
  unsaid: { visibility: "hidden" },
  open: {
    ...entrance,
    animationName: { default: pop, [media.reducedMotion]: "none" },
  },
  cloud: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    boxSizing: "border-box",
    minHeight: { default: "56px", [media.sm]: "64px" },
    transformOrigin: "right center",
    position: "relative",
    maxWidth: "22rem",
    paddingBlock: space["3"],
    paddingInline: space["4"],
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "pretty",
  },
  outline: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    fill: colors.card,
    stroke: { default: colors.border, [media.forcedColors]: "CanvasText" },
    pointerEvents: "none",
    filter: `drop-shadow(0 2px 3px ${colors.shadowColorFaint})`,
  },
  message: {
    position: "relative",
    display: "block",
    maxHeight: "25vh",
    overflowY: "auto",
  },
  replies: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["2"],
  },
  undo: { marginInlineStart: "auto" },
  points: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap,
    margin: 0,
    padding: 0,
    // Room for a card that lifts, and for the ring round it: the title and the edges cut nothing.
    paddingBlock: space["3"],
    listStyleType: "none",
  },
  single: { maxWidth: "24rem", marginInline: "auto", "--columns": "1" },
  quads: {
    "--columns": { default: "3", [desktop]: "4" },
    "--banner": "clamp(5rem, 11vh, 7rem)",
    "--art": "66px",
  },
  pairs: { maxWidth: "48rem", marginInline: "auto", "--columns": "2" },
  overview: {
    ...entrance,
    animationFillMode: "backwards",
    animationDelay: {
      default: duration.stagger,
      ":first-child": "0s",
      ":nth-child(2)": `calc(${duration.stagger} / 3)`,
      ":nth-child(3)": `calc(2 * ${duration.stagger} / 3)`,
    },
  },
  point: {
    ...edge,
    position: "relative",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    minWidth: 0,
    width: {
      default: "100%",
      [medium]: `calc((100% + ${gap}) / min(2, var(--columns, 2)) - ${gap})`,
      [wide]: `calc((100% + ${gap}) / var(--columns, 3) - ${gap})`,
    },
    backgroundColor: colors.card,
    borderRadius: "25px",
    boxShadow: `0 2px 3px ${colors.shadowColorFaint}, 0 8px 20px -8px ${colors.shadowColorSoft}`,
  },
  band: {
    ...row,
    position: "relative",
    height: "var(--banner, clamp(6rem, 13vh, 8.5rem))",
    flexShrink: 0,
    borderStartStartRadius: "24px",
    borderStartEndRadius: "24px",
    backgroundColor:
      "light-dark(oklch(76% .102 var(--hue)), oklch(38% .085 var(--hue)))",
    backgroundImage: `linear-gradient(126deg, transparent 12%, oklch(99% .025 var(--glow) / .16) 31%, transparent 52%),
      radial-gradient(ellipse 75% 155% at 15% 0%, light-dark(oklch(93% .07 var(--glow)), oklch(62% .116 var(--glow) / .78)),transparent 88%),
      radial-gradient(ellipse 62% 125% at 88% 110%, light-dark(oklch(89% .084 var(--glow)), oklch(57% .11 var(--glow) / .75)),transparent 92%),
      linear-gradient(135deg,transparent 25%,oklch(35% .08 var(--hue) / .23) 72%,transparent)`,
  },
  emblem: {
    width: "var(--art, 80px)",
    height: "var(--art, 80px)",
    objectFit: "contain",
    filter: "drop-shadow(0 9px 9px oklch(22% .06 var(--hue) / .25))",
  },
  number: {
    position: "absolute",
    insetBlockStart: space["3"],
    insetInlineStart: space["3"],
    paddingInline: space["2"],
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklab, ${colors.card} 68%, transparent)`,
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: "1.375rem",
    letterSpacing: ".06em",
    fontVariantNumeric: "tabular-nums",
    fontWeight: font.weightMedium,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    paddingInline: space["5"],
    paddingBlock: space["4"],
    gap: space["2"],
  },
  copy: { ...copy, margin: 0, flexGrow: 1 },
  statement: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["1"],
  },
  // In the middle of the room under a picture this large, however little it says.
  heroStatement: { flexGrow: 0 },
  headline: {
    ...copy,
    margin: 0,
    fontWeight: font.weightSemibold,
    textWrap: "balance",
  },
  detail: {
    ...copy,
    margin: 0,
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "pretty",
  },
  field: {
    ...copy,
    display: "block",
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    resize: "none",
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    fieldSizing: "content",
    // Five lines, then it scrolls in itself: one card never pushes the rest off the page.
    maxHeight: `calc(5 * ${font.textBaseLine})`,
    overflowY: "auto",
    caretColor: colors.foreground,
  },
  writing: { outline: `2px solid ${colors.ring}`, outlineOffset: "2px" },
  cover: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "25px",
    backgroundColor: "transparent",
    cursor: "text",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    outlineOffset: "3px",
  },
  // A ring round the card that just changed, gone again by itself.
  renewed: {
    position: "absolute",
    inset: 0,
    borderRadius: "25px",
    outline: `2px solid ${colors.ring}`,
    outlineOffset: "2px",
    pointerEvents: "none",
    opacity: 0,
    animationName: { default: renew, [media.reducedMotion]: "none" },
    animationDuration: "1.8s",
    animationTimingFunction: duration.ease,
  },
  clickable: { cursor: "pointer" },
  invite: {
    transitionProperty: {
      default: "transform, outline-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    transform: {
      default: "none",
      "@media (hover: hover) and (prefers-reduced-motion: no-preference)": {
        ":hover": "translateY(-3px)",
      },
    },
    outlineStyle: "solid",
    outlineWidth: "2px",
    outlineOffset: "2px",
    outlineColor: {
      default: "transparent",
      ":hover": `color-mix(in oklab, ${colors.ring} 55%, transparent)`,
    },
  },
  tools: {
    ...row,
    marginBlockStart: "auto",
    minHeight: "48px",
    paddingBlockStart: space["1"],
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: size.hairline,
    borderBlockStartColor: colors.border,
    fontSize: font.textSm,
    color: colors.foreground,
  },
  quiet: {
    opacity: {
      default: 0,
      [touch]: 1,
      [stylex.when.ancestor(":hover", lineRow)]: 1,
      [stylex.when.ancestor(":focus-within", lineRow)]: 1,
    },
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
  },
  corner: {
    position: "absolute",
    insetBlockStart: space["2"],
    insetInlineEnd: space["2"],
    display: "flex",
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklab, ${colors.card} 82%, transparent)`,
    color: colors.foreground,
  },
  deck: {
    position: "relative",
    width: "100%",
    maxWidth: "28rem",
    marginInline: "auto",
    isolation: "isolate",
  },
  behind: {
    ...edge,
    ...entrance,
    animationDuration: duration.arrive,
    animationName: { default: fan, [media.reducedMotion]: "none" },
    position: "absolute",
    inset: "3% 0 0",
    borderRadius: "25px",
    zIndex: -1,
    transform: "rotate(5deg) translateX(5%)",
    backgroundColor: colors.card,
    boxShadow: shadow.md,
    overflow: "hidden",
    display: { default: "none", [media.sm]: "block" },
  },
  left: { transform: "rotate(-5deg) translateX(-5%)" },
  advance: {
    animationName: { default: advance, [media.reducedMotion]: "none" },
  },
  retire: {
    zIndex: 0,
    position: "absolute",
    insetInline: 0,
    insetBlockStart: 0,
    pointerEvents: "none",
    animationName: { default: retire, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationFillMode: "both",
    animationTimingFunction: duration.easeInOut,
  },
  hero: {
    ...entrance,
    animationDuration: duration.arrive,
    zIndex: 1,
    animationName: { default: present, [media.reducedMotion]: "none" },
    width: "100%",
    maxWidth: "28rem",
    boxShadow: `0 2px 4px ${colors.shadowColorFaint}, 0 18px 44px -12px ${colors.shadowColorSoft}`,
  },
  // Both give way on a low window, so Next is never under its edge.
  heroBand: {
    height: {
      default: "clamp(10.5rem, 20vh, 11.5rem)",
      [media.sm]: "clamp(7rem, 26vh - 2.6rem, 11.5rem)",
    },
  },
  heroEmblem: {
    width: "106px",
    height: "106px",
    ...entrance,
    animationName: { default: lift, [media.reducedMotion]: "none" },
    animationDuration: duration.arrive,
    animationDelay: duration.stagger,
    animationFillMode: "backwards",
  },
  heroBody: {
    ...entrance,
    animationName: { default: read, [media.reducedMotion]: "none" },
    animationDuration: duration.arrive,
    animationDelay: `calc(2 * ${duration.stagger})`,
    animationFillMode: "backwards",
    display: "flex",
    flexDirection: "column",
    paddingBlock: space["6"],
    paddingInline: { default: space["6"], [media.sm]: space["8"] },
    justifyContent: "center",
    minHeight: {
      default: "9.5rem",
      [media.sm]: "clamp(8.5rem, 22vh, 11rem)",
    },
  },
  heroHeadline: {
    fontSize: { default: font.textLg, [media.sm]: font.headingSm },
    lineHeight: 1.35,
  },
  heroDetail: {
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    marginBlockStart: space["1"],
  },
  showcase: {
    ...entrance,
    animationName: { default: fade, [media.reducedMotion]: "none" },
    animationDuration: duration.arrive,
    paddingBlockStart: {
      default: 0,
      [media.sm]: "clamp(0.5rem, 6vh - 2rem, 3rem)",
    },
  },
  controls: { ...row, flexWrap: "wrap", marginBlockStart: space["5"] },
  progress: {
    ...row,
    gap: space["1"],
    fontSize: font.textSm,
    color: colors.foreground,
    fontVariantNumeric: "tabular-nums",
    marginBlockEnd: { default: space["2"], [media.sm]: space["4"] },
  },
  dot: {
    transitionProperty: {
      default: "width, background-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
    width: "6px",
    height: "6px",
    borderRadius: radius.full,
    backgroundColor: colors.mutedForeground,
  },
  active: { backgroundColor: colors.foreground, width: "16px" },
  fraction: { marginInlineStart: space["2"] },
  pagination: {
    ...row,
    fontSize: font.textSm,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  actions: {
    ...row,
    flexDirection: { default: "column", [media.sm]: "row-reverse" },
    alignItems: { default: "stretch", [media.sm]: "center" },
    gap: space["3"],
  },
  foot: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    // Never half out of sight: where the cards run on, it holds at the foot and they go under it.
    position: { default: "static", [roomy]: "sticky" },
    insetBlockEnd: 0,
    zIndex: 1,
    paddingBlockStart: space["2"],
    paddingBlockEnd: { default: 0, [roomy]: space["5"] },
    backgroundImage: {
      default: "none",
      [roomy]: `linear-gradient(to top, ${colors.background} 80%, transparent)`,
    },
  },
});
export const washes = stylex.create({
  evergreen: { "--hue": "166", "--glow": "135" },
  amber: { "--hue": "39", "--glow": "76" },
  blue: { "--hue": "250", "--glow": "215" },
  rose: { "--hue": "14", "--glow": "48" },
  honey: { "--hue": "77", "--glow": "92" },
  iris: { "--hue": "294", "--glow": "332" },
});

export const choiceStyles = stylex.create({
  badge: {
    ...entrance,
    animationName: { default: pop, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    alignSelf: "center",
    ...row,
    position: "relative",
    gap: space["1"],
    fontSize: font.textXs,
    lineHeight: "1rem",
    fontWeight: font.weightMedium,
    fontFamily: font.sans,
    paddingInline: space["3"],
    paddingBlock: space["1"],
    minHeight: "28px",
    borderRadius: radius.full,
    cursor: "pointer",
    color: colors.background,
    backgroundColor: colors.foreground,
    borderWidth: 0,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    outlineOffset: "1px",
    [iconVars.size]: "15px",
  },
});
