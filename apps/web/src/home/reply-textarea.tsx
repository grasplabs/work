import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, ReactNode } from "react";

import { prose } from "./home-mail-styles.ts";

const styles = stylex.create({
  // The field and a hidden copy of its words share one cell, so the field
  // is always as tall as what is written in it, and the copy can light up
  // a part of it.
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
});

/** The words of a reply, always open to write in, and as tall as what is in it. */
export const ReplyTextarea = ({
  value,
  behind = value,
  onSend,
  onKeyDown,
  ...field
}: Omit<ComponentProps<"textarea">, "className" | "style"> & {
  value: string;
  /** The same words as they stand behind the field, where some of them are lit. */
  behind?: ReactNode;
  /** ⌘ or Ctrl and Enter, where it can be written in. */
  onSend: () => void;
}) => {
  const room = [styles.text, prose.text, prose.field];
  return (
    <div {...stylex.props(styles.words)}>
      <p aria-hidden="true" {...stylex.props(room, styles.copy)}>
        {behind}
        {"\u200B"}
      </p>
      <textarea
        {...field}
        onKeyDown={(event) => {
          // A key that writes an accent or a character of another script is
          // the keyboard's own, never a shortcut.
          if (field.readOnly === true || event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSend();
            return;
          }
          onKeyDown?.(event);
        }}
        rows={1}
        value={value}
        {...stylex.props(room, styles.field)}
      />
    </div>
  );
};
