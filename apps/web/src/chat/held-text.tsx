import { focusField } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import type { RecipientEditor } from "./draft-people.tsx";

// One text of a held call, on its card: read as plain words, and, where
// its person may change it (`HeldEdits`), changed where it stands. The
// field has no frame of its own: it lies on the very words it holds, a
// faint ground under the pointer and while it is typed in, and grows with
// them, so opening, changing and sending a call never moves a line.

const styles = stylex.create({
  // The words and the field share one cell, which is as tall as the words.
  // They reach out of the column by the ground's own edge, so the words
  // stand where plain ones do.
  place: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    minWidth: 0,
    marginInline: `calc(-1 * ${space["2"]})`,
    marginBlock: `calc(-1 * ${space["1"]})`,
  },
  text: {
    margin: 0,
    minWidth: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    hyphens: "none",
    fontFamily: font.sans,
    color: colors.foreground,
  },
  xs: { fontSize: font.textXs, lineHeight: font.textXsLine },
  sm: { fontSize: font.textSm, lineHeight: font.textSmLine },
  base: { fontSize: font.textBase, lineHeight: font.textBaseLine },
  // A phone zooms in on a field with smaller words than these.
  typed: {
    gridArea: "1 / 1",
    boxSizing: "border-box",
    paddingInline: space["2"],
    paddingBlock: space["1"],
    fontSize: {
      default: "inherit",
      [media.pointerCoarse]: size.inputTextTouch,
    },
    lineHeight: "inherit",
  },
  grows: { visibility: "hidden", pointerEvents: "none" },
  field: {
    display: "block",
    width: "100%",
    height: "100%",
    resize: "none",
    overflow: "hidden",
    appearance: "none",
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:focus)": { default: null, [media.hover]: colors.accent },
      ":focus": colors.accent,
    },
    transitionProperty: "background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  subtle: {
    backgroundColor: {
      default: "transparent",
      ":hover:not(:focus)": {
        default: null,
        [media.hover]: `color-mix(in oklch, ${colors.accent} 30%, transparent)`,
      },
      ":focus": colors.card,
    },
  },
});

/** Where a call's input holds a text (`HeldEdits`). */
export type Place = readonly string[];

/** A place as one key, to keep what stands there by. */
export const keyOfPlace = (place: Place): string => JSON.stringify(place);

/** The texts of one call as its person has them now. */
export interface Editing {
  to?: RecipientEditor;
  /** What the text at `place` says now: as held, or as they changed it. */
  now: (place: Place | undefined, held: string) => string;
  /** Changes the text at `place`; none once the call is decided. */
  change?: (place: Place, text: string, held: string) => void;
}

/** Line ends, which a text of one line takes as a space. */
const lineEnds = /[\r\n]+/gu;

/**
 * The text `held` at `place`, as it is now: a field named `name` where it
 * may be changed, else its words. `lines`: it may hold several lines.
 */
export const HeldText = ({
  name,
  held,
  place,
  editing,
  lines = false,
  subtle = false,
  size: textSize = "sm",
}: {
  name: string;
  held: string;
  place: Place | undefined;
  editing: Editing;
  lines?: boolean;
  subtle?: boolean;
  size?: "xs" | "sm" | "base";
}) => {
  const { change, now } = editing;
  const text = now(place, held);
  if (change === undefined || place === undefined) {
    return <p {...stylex.props(styles.text, styles[textSize])}>{text}</p>;
  }
  return (
    <div {...stylex.props(styles.place, styles[textSize])}>
      <div
        aria-hidden="true"
        {...stylex.props(styles.text, styles.typed, styles.grows)}
      >
        {/* A last line with nothing on it yet has its height too. */}
        {`${text}\u200B`}
      </div>
      <textarea
        aria-label={name}
        onChange={({ currentTarget: { value } }) => {
          change(place, lines ? value : value.replaceAll(lineEnds, " "), held);
        }}
        rows={1}
        spellCheck
        value={text}
        {...stylex.props(
          styles.text,
          styles.typed,
          styles.field,
          subtle && styles.subtle,
          focusField.default
        )}
      />
    </div>
  );
};
