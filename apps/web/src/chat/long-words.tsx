import { withoutHead } from "@grasp-os/shared/pasted-mail";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactElement } from "react";

import { MentionText } from "./mention-pills.tsx";
import { useFold } from "./use-fold.ts";

// What a person sent in a Soul's chat, a pasted mail or a routine's whole
// instruction: by its beginning, so that the answer under it stays in view. Of
// a mail that is who wrote it and their first words, not the rest of its head.

/** Lines that show, and the characters that fill about as many. */
const shownLines = 8;
const shownCharacters = 560;
/** Little more than what shows is shown too: the button would take as much room. */
const spare = 1.4;

const styles = stylex.create({
  start: {
    maxHeight: `${shownLines}lh`,
    overflow: "hidden",
    maskImage: "linear-gradient(black 60%, transparent)",
  },
  // In the words' own ink: they stand on a colour of their own.
  more: {
    display: "block",
    marginBlockStart: space["2"],
    padding: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: font.weightMedium,
    lineHeight: "inherit",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: "3px",
    cursor: "pointer",
  },
});

const isLong = (text: string): boolean =>
  text.length > shownCharacters * spare ||
  text.split("\n").length > shownLines * spare;

export const LongWords = ({
  text,
  children,
}: {
  /** The words as sent, to tell how long they are. */
  text: string;
  /** The words as they are drawn. */
  children: ReactElement;
}) => {
  const { t } = useLingui();
  const id = useId();
  const { all, setAll, onScroll } = useFold();
  const start = withoutHead(text);
  return isLong(text) ? (
    <>
      <div
        id={id}
        onScroll={onScroll}
        {...stylex.props(!all && isLong(start) && styles.start)}
      >
        {all || start === text ? (
          children
        ) : (
          <MentionText mentions={undefined} text={start} />
        )}
      </div>
      <button
        aria-controls={id}
        aria-expanded={all}
        onClick={() => {
          setAll(!all);
        }}
        type="button"
        {...stylex.props(styles.more, focusRingText)}
      >
        {all ? t`Show less` : t`Show all`}
      </button>
    </>
  ) : (
    children
  );
};
