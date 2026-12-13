import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// Line the rows up with the controls and text in the compact composer.
const cardInset = space["3"];
/** From the + control's edge to its mark's: the mark is centred in it. */
const markInset = `((${size.controlSm} - ${size.iconSm}) / 2)`;
/** From the mark's end to the words: the rest of the control, the gap, the field's own step. */
const wordsGap = `calc(${markInset} + ${space["2"]} + ${space["1"]})`;

const LIT = ":is(:hover, :has(:focus-visible))";

const styles = stylex.create({
  // The start, centred in the page's body, a little above its middle.
  room: {
    display: "flex",
    flexGrow: 1,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    minWidth: 0,
    paddingBlockEnd: { default: space["16"], [media.maxSm]: space["8"] },
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    width: "100%",
    maxWidth: "42.5rem",
    minWidth: 0,
    fontFamily: font.sans,
  },
  line: {
    margin: 0,
    marginBlockEnd: space["3"],
    fontFamily: font.serif,
    fontSize: { default: font.headingMd, [media.maxSm]: font.headingSm },
    lineHeight: {
      default: font.headingMdLine,
      [media.maxSm]: font.headingSmLine,
    },
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textAlign: "center",
    textWrap: "balance",
    color: colors.foreground,
  },
  rows: {
    display: "grid",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    width: "100%",
    alignItems: "center",
    gap: wordsGap,
    minWidth: 0,
    minHeight: {
      default: size.controlLg,
      [media.pointerCoarse]: size.tapTarget,
    },
    margin: 0,
    paddingBlock: space["1"],
    paddingInlineStart: `calc(${cardInset} + ${markInset})`,
    paddingInlineEnd: cardInset,
    borderWidth: 0,
    // Only the focus ring draws this corner: no fill at rest or lit.
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: size.messageText,
    lineHeight: size.messageTextLine,
    fontWeight: font.weightNormal,
    textAlign: "start",
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(LIT)]: colors.foreground,
    },
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: {
      default: duration.hover,
      [stylex.when.ancestor(LIT)]: "0s",
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  words: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** The start's centred column: its line, the box, the rows. */
export const StartColumn = ({
  id,
  line,
  children,
}: {
  /** The line's ID, which names the section. */
  id: string;
  line: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.room)}>
    <section aria-labelledby={id} {...stylex.props(styles.column)}>
      <h2 id={id} {...stylex.props(styles.line)}>
        {line}
      </h2>
      {children}
    </section>
  </div>
);

/** One way to start. */
export interface StartRow {
  key: string;
  icon: IconData;
  /** Its words, one short line. */
  words: string;
  handlePick: (() => void) | undefined;
}

/** The rows under the box, named by the page. */
export const StartRows = ({
  label,
  rows,
}: {
  label: string;
  rows: readonly StartRow[];
}) => (
  <ul aria-label={label} {...stylex.props(styles.rows)}>
    {rows.map((row) => (
      <li key={row.key} {...stylex.props(stylex.defaultMarker())}>
        <button
          disabled={row.handlePick === undefined}
          onClick={row.handlePick}
          type="button"
          {...stylex.props(styles.row, focusRing)}
        >
          <Icon icon={row.icon} />
          <span {...stylex.props(styles.words)}>{row.words}</span>
        </button>
      </li>
    ))}
  </ul>
);
