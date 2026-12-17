import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The grounds and edges of `/home-look`'s card, the contrast tray: one
// soft tray that holds white blocks, what came in, and in or beside each
// the tinted block that goes out in the person's name. Every block has the
// same hairline, soft by day and by night; the one written in takes a
// firmer one while it is.

/** A block's ground: white by day, a clear step over what holds it by night. */
const raised = `light-dark(${colors.card}, color-mix(in oklab, ${colors.card} 94%, ${colors.foreground}))`;

/** The ground of what goes out: the accent of the person's own words in a chat, softened. */
const outgoing = `color-mix(in oklab, ${colors.bubbleTinted} 60%, ${colors.card})`;

/** Writing in the block: its message, or a name on its envelope. */
const writing = ":has(:is(input, textarea):focus)";

export const surface = stylex.create({
  tray: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    padding: space["2"],
    backgroundColor: colors.muted,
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
  padded: { gap: space["3"], padding: space["4"] },
  raised: { backgroundColor: raised },
  outgoing: {
    backgroundColor: outgoing,
    borderColor: {
      default: colors.border,
      [writing]: colors.promptInputBorderFocus,
    },
  },
  /** The outgoing block inside a white one, with the tray's own room round it. */
  inset: { marginInline: space["2"] },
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
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  strong: { color: colors.foreground },
  /** A card's actions, closer together on a phone, where they share one line. */
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: { default: space["2"], [media.maxSm]: space["1"] },
    paddingBlock: space["2"],
    paddingInline: space["2"],
  },
  end: {
    display: "flex",
    alignItems: "center",
    gap: { default: space["1"], [media.maxSm]: 0 },
    marginInlineStart: "auto",
  },
  atEnd: { marginInlineStart: "auto" },
  /** The Orb in its canvas's own air, its ball as wide as a row's mark. */
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
});
