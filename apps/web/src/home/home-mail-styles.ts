import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The grounds and edges of every card on Home, the contrast tray: one soft
// tray that holds white blocks, what came in, and in each the tinted block
// that goes out in the person's name. Every block has the same hairline, soft by
// day and by night; the one written in takes a firmer one while it is.

/**
 * The tray's ground: the muted one a step further from the page, as that
 * alone is all but the page's own in every theme, white on white in
 * Evergreen by day.
 */
const tray = `light-dark(color-mix(in oklab, ${colors.muted} 96%, ${colors.foreground}), color-mix(in oklab, ${colors.muted} 98%, ${colors.foreground}))`;

/** A block's ground: white by day, a clear step over what holds it by night. */
const raised = `light-dark(color-mix(in oklab, ${colors.card}, white), color-mix(in oklab, ${colors.card} 94%, ${colors.foreground}))`;

/**
 * The ground of what goes out: the accent of the person's own words in a
 * chat, softened, laid over a block's own ground. Pine's and Paper's accent
 * is a see-through wash, so mixing it into a colour would leave that
 * see-through too.
 */
const tint = `color-mix(in oklab, ${colors.bubbleTinted} 60%, transparent)`;
const outgoing = {
  backgroundColor: raised,
  backgroundImage: `linear-gradient(${tint}, ${tint})`,
} as const;

/** Writing in the block: its message, or a name on its envelope. */
const writing = ":has(:is(input, textarea):focus)";

/** Room round the tinted block inside a white one, less where a phone needs it for words. */
const inset = { default: space["2"], [media.maxSm]: space["1"] };

/**
 * One left and one right edge for all that is read in a card: the marks,
 * the names, the mail and the words of the reply, whose own room is
 * `space-4` inside its inset and hairline.
 */
const edge = {
  default: `calc(${space["2"]} + ${size.hairline} + ${space["4"]})`,
  [media.maxSm]: `calc(${space["1"]} + ${size.hairline} + ${space["4"]})`,
};

export const surface = stylex.create({
  tray: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    padding: { default: space["2"], [media.maxSm]: space["1"] },
    backgroundColor: tray,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  block: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  raised: { backgroundColor: raised },
  /** The ground of what goes out, for a part that lies over its words. */
  ground: outgoing,
  outgoing: {
    ...outgoing,
    borderColor: {
      default: colors.border,
      [writing]: colors.promptInputBorderFocus,
    },
  },
  /** The outgoing block inside a white one, with the tray's own room round it. */
  inset: { marginInline: inset },
});

/** Words to read and words to write, in one type: the mail that came, the reply, and its copy. */
export const prose = stylex.create({
  text: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontWeight: font.weightNormal,
    lineHeight: font.textBaseLine,
    letterSpacing: font.trackingUi,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  /** A field's, whose words a phone must not zoom in on. */
  field: {
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
  },
});

export const layout = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  /** What is read stands on the card's one edge. */
  edge: { paddingInline: edge },
  /** Where focus lands to go on from, not a control: no ring. */
  landing: { outline: "none" },
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  /** A part of a card, under the hairline that sets it apart from the one over it. */
  section: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    paddingBlock: space["3"],
  },
  /** The hairline over a part that no tinted block stands over. */
  ruled: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  strong: { color: colors.foreground },
  /** A card's actions, on one line at every width. */
  foot: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["2"],
  },
  /** What is said under the actions, on one line where it fits: why core refused, or what an answer waits for. */
  under: {
    margin: 0,
    paddingBlockEnd: space["3"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  refused: { color: colors.destructive },
  end: {
    display: "flex",
    alignItems: "center",
    gap: { default: space["1"], [media.maxSm]: 0 },
    marginInlineStart: "auto",
  },
  atEnd: { display: "inline-flex", marginInlineStart: "auto" },
});
