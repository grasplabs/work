import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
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
import { useId } from "react";
import type { ReactNode } from "react";

// What an empty Apps, Workflows or Agents page offers to start from, in
// the column of its box (make-start.tsx, agents/agent-start.tsx): a short
// line, the box to describe one in, and under it a few plain rows, each a
// small mark and a few words. No box, line or fill round a row: each
// stands on the box's own grid, its mark centred under the box's +, its
// words starting where the box's words do. The whole row's width is the
// target, like a bar; under the pointer or in focus its mark and words
// step to the ink, at once, and back with the sidebar rows' ease. A row
// that can be put aside shows its X then, at the row's end, under the
// box's Send.

/**
 * The box's own grid, as Damsko's one-row PromptInput lays it out: the
 * card's inset, then its + (a small control), a gap, then its words, a
 * small step into the field.
 */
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
  // The bar: the row's button across it, the X over its end.
  item: {
    position: "relative",
    display: "flex",
    minWidth: 0,
  },
  row: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    flexGrow: 1,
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
  // Room at the end for the X, so the words never run under it.
  rowDismissable: {
    paddingInlineEnd: `calc(${cardInset} + ${size.controlSm})`,
  },
  words: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The X, under the box's Send: there while the row is lit, always on a
  // touch screen, which has no pointer to light it.
  dismiss: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: cardInset,
    display: "flex",
    alignItems: "center",
    opacity: {
      default: 0,
      [stylex.when.ancestor(LIT)]: 1,
      [media.pointerCoarse]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: {
      default: duration.hover,
      [stylex.when.ancestor(LIT)]: "0s",
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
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
  /** What a screen reader hears after them, unseen: where it comes from. */
  more?: string | undefined;
  onPick: () => void;
  /** Puts it aside: its X, named `label`. */
  dismiss?: { label: string; busy: boolean; onDismiss: () => void } | undefined;
}

/** One row: the bar, and its X where it can be put aside. */
const Row = ({ row, busy }: { row: StartRow; busy: boolean }) => {
  const moreId = useId();
  const { dismiss } = row;
  return (
    <li {...stylex.props(styles.item, stylex.defaultMarker())}>
      <button
        aria-describedby={row.more === undefined ? undefined : moreId}
        disabled={busy}
        onClick={() => {
          row.onPick();
        }}
        type="button"
        {...stylex.props(
          styles.row,
          dismiss !== undefined && styles.rowDismissable,
          focusRing
        )}
      >
        <Icon icon={row.icon} />
        <span {...stylex.props(styles.words)}>{row.words}</span>
      </button>
      {row.more === undefined ? null : (
        <span id={moreId} {...stylex.props(visuallyHidden)}>
          {row.more}
        </span>
      )}
      {dismiss === undefined ? null : (
        <span {...stylex.props(styles.dismiss)}>
          <Button
            aria-label={dismiss.label}
            disabled={dismiss.busy}
            onClick={() => {
              dismiss.onDismiss();
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </span>
      )}
    </li>
  );
};

/** The rows under the box, named `label`, at most four. */
export const StartRows = ({
  label,
  rows,
  busy,
}: {
  label: string;
  rows: readonly StartRow[];
  /** Something was picked and is on its way: nothing more is picked. */
  busy: boolean;
}) => (
  <ul aria-label={label} {...stylex.props(styles.rows)}>
    {rows.map((row) => (
      <Row busy={busy} key={row.key} row={row} />
    ))}
  </ul>
);
