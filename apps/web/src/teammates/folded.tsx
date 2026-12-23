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

/** The first lines of `text`; undefined where that is all of it, or nearly. */
const startOf = (text: string): string | undefined => {
  const start = text
    .split("\n")
    .slice(0, shownLines)
    .join("\n")
    .slice(0, shownCharacters)
    .trimEnd();
  return text.length - start.length > 80 ? start : undefined;
};

export const Folded = ({ text }: { text: string }) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const start = startOf(text);
  return (
    <>
      <p {...stylex.props(prose.text)}>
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
