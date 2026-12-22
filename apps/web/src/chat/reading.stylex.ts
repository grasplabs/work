import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * How wide the conversation reads full screen, as one column in the
 * middle: one place until Grasp UI has a measure token for it.
 */
export const reading = stylex.defineConsts({
  width: "48rem",
});

/**
 * What the thread keeps at its top for a bar that floats over it: the
 * room its first row starts under, and how rows dissolve on their way up.
 * Nothing, but on a chat's own page (chat-page.tsx).
 */
export const threadTop = stylex.defineVars({
  room: "0px",
  fade: "none",
});

/**
 * How far the box's foot lies over the thread's end: the scroller's own
 * fade there (its space 6) and the foot's room over the box. That fade is
 * then behind the box, whose edge alone cuts the rows.
 */
const overlap = `(${space["6"]} + ${space["2"]})`;

export const readingStyles = stylex.create({
  // The same inset as the foot around the composer. The viewport
  // itself stays full width so both margins scroll the conversation.
  column: {
    width: `calc(100% - 2 * ${space["4"]})`,
    maxWidth: `calc(${reading.width} - 2 * ${space["4"]})`,
    marginInline: "auto",
  },
  // Something else over the box (a suggestion) has no ground of its own
  // for rows to pass under: the foot then starts where the thread ends.
  overThread: {
    position: "relative",
    zIndex: 1,
    marginBlockStart: {
      default: `calc(-1 * ${overlap})`,
      ":has(> :not([data-slot='chat-footer']))": 0,
    },
  },
  topRoom: { flexShrink: 0, height: threadTop.room },
  // On the last row, which then rests clear of the foot. Never a row of its
  // own: the scroller tells what is new by what comes after the last row.
  endRoom: { marginBlockEnd: `calc(${overlap})` },
  aboveEndRoom: { insetBlockEnd: `calc(${overlap})` },
});
