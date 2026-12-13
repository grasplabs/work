import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** One day: its letter as drawn, what a screen reader hears for it ("Monday: runs"), and whether it is one of the days. */
interface DayPill {
  letter: string;
  name: string;
  on: boolean;
}

/** Every prop DayPills takes. */
interface DayPillsProps {
  /** The week's days in the order they are drawn. */
  days: readonly DayPill[];
  /** What the days are, to a screen reader: "Runs on". */
  label: string;
}

const styles = stylex.create({
  list: {
    display: "flex",
    justifyContent: "space-between",
    gap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  pill: {
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: size.controlSm,
    height: size.controlSm,
    borderRadius: radius.circle,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: 1,
    fontWeight: font.weightMedium,
    userSelect: "none",
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    outlineOffset: "-1px",
  },
  off: { color: colors.mutedForeground, backgroundColor: colors.muted },
  // In forced colours backgrounds are gone: a day it runs keeps a thicker ring.
  on: {
    color: colors.background,
    backgroundColor: colors.foreground,
    outline: { default: "none", [media.forcedColors]: "3px solid CanvasText" },
    outlineOffset: { default: "-1px", [media.forcedColors]: "-3px" },
  },
});

export const DayPills = ({ days, label }: DayPillsProps) => (
  <ul aria-label={label} data-slot="day-pills" {...stylex.props(styles.list)}>
    {days.map((day) => (
      <li
        key={day.name}
        {...stylex.props(
          styles.pill,
          day.on && styles.on,
          !day.on && styles.off
        )}
      >
        <span aria-hidden="true">{day.letter}</span>
        <span {...stylex.props(visuallyHidden)}>{day.name}</span>
      </li>
    ))}
  </ul>
);
