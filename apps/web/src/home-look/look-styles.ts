import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The grounds and edges of the four directions' cards: what holds a card
// together (`shell`), what came in (`context`) and what goes out in the
// person's name (`reply`). Every inner block has the same hairline, soft by
// day and by night; a block you write in takes a firmer one while you do.

/** A block's ground: white by day, a clear step over what holds it by night. */
const raised = `light-dark(${colors.card}, color-mix(in oklab, ${colors.card} 94%, ${colors.foreground}))`;

/** A block that steps back behind the one to write in. */
const recessed = `light-dark(${colors.muted}, color-mix(in oklab, ${colors.muted}, ${colors.background}))`;

/** The ground of what goes out: the accent of the person's own words in a chat, softened. */
const outgoing = `color-mix(in oklab, ${colors.bubbleTinted} 60%, ${colors.card})`;

/** Writing in the block: its message, or a name on its envelope. */
const writing = ":has(:is(input, textarea):focus)";

const lift = `0 ${size.hairline} ${space["1"]} ${colors.shadowColorFaint}, 0 ${space["1"]} ${space["3"]} ${colors.shadowColorFaint}`;

export const surface = stylex.create({
  block: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    overflow: "clip",
  },
  padded: { gap: space["3"], padding: space["4"] },
  writable: {
    borderColor: {
      default: colors.border,
      [writing]: colors.promptInputBorderFocus,
    },
  },
  raised: { backgroundColor: raised },
  recessed: { backgroundColor: recessed },
  outgoing: { backgroundColor: outgoing },
  lifted: { boxShadow: lift },
  // What holds the blocks: a soft tray (1), only the room between them (2),
  // or a white sheet with an edge of its own (4).
  shell: { display: "flex", flexDirection: "column", minWidth: 0 },
  tray: {
    gap: space["2"],
    padding: space["2"],
    backgroundColor: colors.muted,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  open: { gap: space["4"] },
  sheet: {
    gap: space["2"],
    padding: space["2"],
    backgroundColor: colors.card,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
});

/** How the cards are laid out, the same in every direction. */
export const layout = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  strong: { color: colors.foreground },
  /** The answers to pick from, over the words. */
  angles: { paddingBlockStart: space["4"], paddingInline: space["4"] },
  /** The room round the words, the field's own: a press in it writes. */
  words: {
    minHeight: "8rem",
    paddingBlock: space["4"],
    paddingInline: space["4"],
  },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["2"],
  },
  // The foot of the block itself, its button on the words' line.
  inner: { paddingBlock: space["3"], paddingInline: space["4"] },
  message: { paddingBlockStart: space["3"] },
  ruled: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: "auto",
  },
  atEnd: { marginInlineStart: "auto" },
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
});
