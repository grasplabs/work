import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { prose } from "../home/home-mail-styles.ts";

// Words of any length, read in full or by their first lines: a long mail
// never pushes what is to be done with it off the page.

/** Lines shown before the rest waits behind "Show all", and characters. */
const shownLines = 10;
const shownCharacters = 700;

const styles = stylex.create({
  all: { paddingBlockStart: space["2"] },
});

/**
 * Where the mail that was answered begins, quoted under what is new: at its
 * first ">", or at the line over it that says who wrote that and when.
 */
const quotedFrom = (lines: readonly string[]): number => {
  const quote = lines.findIndex((line) => line.startsWith(">"));
  const over = lines
    .slice(0, Math.max(quote, 0))
    .findLastIndex((line) => line.trim() !== "");
  return over > 0 && lines[over]?.trimEnd().endsWith(":") === true
    ? over
    : quote;
};

/** The first lines of `text`, without the older mail under them; undefined where that is all of it, or nearly. */
const startOf = (text: string): string | undefined => {
  const lines = text.split("\n");
  const older = quotedFrom(lines);
  const start = lines
    .slice(0, older > 0 ? Math.min(older, shownLines) : shownLines)
    .join("\n")
    .slice(0, shownCharacters)
    .trimEnd();
  return text.length - start.length > 80 ? start : undefined;
};

export const Folded = ({
  text,
  field = false,
}: {
  text: string;
  /** Stood in a field, or will: in its letters, so that no line breaks anew. */
  field?: boolean;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const start = startOf(text);
  return (
    <>
      <p {...stylex.props(prose.text, field && prose.field)}>
        {start === undefined || all ? text : `${start}…`}
      </p>
      {start === undefined ? null : (
        <span {...stylex.props(styles.all)}>
          <Button
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
            size="xs"
            variant="outline"
          >
            {all ? t`Show less` : t`Show all`}
          </Button>
        </span>
      )}
    </>
  );
};
