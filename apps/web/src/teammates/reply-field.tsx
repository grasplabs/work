import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { prose } from "../home/home-mail-styles.ts";

// The words of a draft as Home's own field has them (home-reply-editor.tsx):
// always open to write in, and as tall as what is in it, for which a copy
// of them stands behind.

const styles = stylex.create({
  words: { display: "grid", minWidth: 0 },
  text: {
    gridArea: "1 / 1",
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: "7rem",
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["3"],
    paddingInline: space["4"],
    borderWidth: 0,
    color: colors.foreground,
  },
  copy: { color: "transparent", pointerEvents: "none" },
  field: {
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    caretColor: colors.pine,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
  // What goes with the words and is not written in: prices, times.
  fixed: {
    marginInline: space["4"],
    paddingBlock: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    fontVariantNumeric: "tabular-nums",
  },
});

export const ReplyField = ({
  label,
  text,
  readOnly,
  fixed,
  onWrite,
  onSend,
}: {
  label: string;
  text: string;
  /** Read, not written in: it can't be used now, or it is on its way. */
  readOnly: boolean;
  /** What stands under the words and is copied with them. */
  fixed?: ReactNode;
  onWrite: (text: string) => void;
  /** ⌘ or Ctrl and Enter. */
  onSend: () => void;
}) => {
  const room = [styles.text, prose.text, prose.field];
  return (
    <>
      <div {...stylex.props(styles.words)}>
        <p aria-hidden="true" {...stylex.props(room, styles.copy)}>
          {text}
          {"\u200B"}
        </p>
        <textarea
          aria-label={label}
          onChange={({ currentTarget }) => {
            onWrite(currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              onSend();
            }
          }}
          readOnly={readOnly}
          rows={1}
          value={text}
          {...stylex.props(room, styles.field)}
        />
      </div>
      {fixed === undefined ? null : (
        <p {...stylex.props(prose.text, styles.fixed)}>{fixed}</p>
      )}
    </>
  );
};
