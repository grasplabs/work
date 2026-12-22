import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { PillTabs } from "../../frame/pill-tabs.tsx";
import { brainStyles } from "../brain-styles.ts";

// A note's page as one calm column (`_shell.brain.$noteId.tsx`): the title and a strip of its
// facts, then its views under one row of pills, Overview first, each a stack of cards
// (surface.tsx). The crumbs and the page's actions stand over it in the same column
// (`_shell.brain.tsx`). Nothing stands at its side.

/** One view of the note: its overview, its timeline, what Grasp knows about a piece of work. */
export interface ArticleView {
  value: string;
  label: string;
  /** How many it holds, beside its label. */
  count?: number;
  content: ReactNode;
}

const styles = stylex.create({
  // The page scrolls on its own, clear of the chat's box at the card's foot. It reaches out over
  // the page's gutter, so on a narrow window it doesn't cut off the first pill's fill, which
  // stands out to the left of the column.
  scroll: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    marginInline: `calc(-1 * ${size.appShellPageInline})`,
    paddingInline: size.appShellPageInline,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    paddingBlockStart: space["8"],
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
  },
  // The pills over the chosen view's cards.
  views: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
  },
});

/** A view's cards, one under the other. */
const Stack = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.stack)}>{children}</div>
);

/**
 * A note's page in the brain, the same for every kind of note: its header, then its views. One view
 * stands alone; more share a row of pills over the column, the first shown until another is
 * picked, or the one `view` names when the address chooses (`onView`).
 */
export const NoteArticle = ({
  header,
  views,
  label,
  view,
  onView,
}: {
  header: ReactNode;
  views: ArticleView[];
  /** What the tabs are of, as a screen reader says it. */
  label: string;
  /** The view the address names, when it names one. */
  view?: string | undefined;
  /** Picks a view, when the address keeps which one is shown. */
  onView?: (value: string) => void;
}) => {
  const [picked, setPicked] = useState<string>();
  const wanted = view ?? picked;
  const shown = views.some((each) => each.value === wanted)
    ? wanted
    : views[0]?.value;
  const [only] = views;
  return (
    <div {...stylex.props(styles.scroll)}>
      <article {...stylex.props(brainStyles.noteColumn, styles.column)}>
        {header}
        {views.length < 2 ? (
          <Stack>{only?.content}</Stack>
        ) : (
          <div {...stylex.props(styles.views)}>
            <PillTabs
              label={label}
              onChange={(value) => {
                setPicked(value);
                onView?.(value);
              }}
              tabs={views.map((each) => ({
                value: each.value,
                label: each.label,
                ...(each.count === undefined ? {} : { count: each.count }),
              }))}
              value={shown ?? ""}
            >
              <Stack>
                {views.find((each) => each.value === shown)?.content}
              </Stack>
            </PillTabs>
          </div>
        )}
      </article>
    </div>
  );
};
