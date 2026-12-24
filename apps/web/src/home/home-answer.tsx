import { Link } from "@grasp-os/ui/components/link";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { AnswerLinks } from "../chat/answer-words.tsx";
import { cutOf } from "../chat/held-summary.ts";

// A Soul's answer read on a card, drawn as its chat draws it, links
// included. In a file of its own, as Home loads the drawing of Markdown
// only with an answer to show (home-notice-body.tsx).

/** What a card shows of an answer before "Show more": a morning's summary reads whole. */
const shownLines = 14;
const shownCharacters = 900;

export const HomeAnswer = ({ text }: { text: string }) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const { start, cut } = cutOf(text, shownLines, shownCharacters);
  return (
    <>
      <AnswerLinks>
        <Markdown headingLevel={3} live="off" size="sm" truncated={cut && !all}>
          {all ? text : start}
        </Markdown>
      </AnswerLinks>
      {cut ? (
        <Text size="sm">
          <Link asChild>
            <button
              aria-expanded={all}
              onClick={() => {
                setAll(!all);
              }}
              type="button"
            >
              {all ? t`Show less` : t`Show more`}
            </button>
          </Link>
        </Text>
      ) : null}
    </>
  );
};
