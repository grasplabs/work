import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { prose } from "../home/home-mail-styles.ts";
import { CitedWords } from "./parts.tsx";
import type { Cite } from "./teammates.ts";

// The words of a reply as Home's own field has them (home-reply-editor.tsx):
// always open to write in, as tall as what is in it, and in the copy behind
// it the words that rest on the Brain or the calendar lit, for as long as
// they stand.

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
});

export const ReplyField = ({
  text,
  cites,
  readOnly,
  onWrite,
  onSend,
}: {
  text: string;
  cites: readonly Cite[];
  /** Read, not written in: someone else decides on it, or it is on its way. */
  readOnly: boolean;
  onWrite: (text: string) => void;
  /** ⌘ or Ctrl and Enter. */
  onSend: () => void;
}) => {
  const room = [styles.text, prose.text, prose.field];
  return (
    <div {...stylex.props(styles.words)}>
      <p aria-hidden="true" {...stylex.props(room, styles.copy)}>
        <CitedWords cites={cites} text={text} />
        {"\u200B"}
      </p>
      <textarea
        aria-label="The reply"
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
        placeholder="Write the reply"
        readOnly={readOnly}
        rows={1}
        value={text}
        {...stylex.props(room, styles.field)}
      />
    </div>
  );
};
