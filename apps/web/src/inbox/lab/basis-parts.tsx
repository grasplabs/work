import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The Basis board's frame (basis.tsx): a section, its title and a line on
// it, then its variants side by side, each a lettered cell with a note.

const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    scrollMarginBlockStart: space["6"],
  },
  intro: { display: "flex", flexDirection: "column", gap: space["1"] },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 18rem), 1fr))",
    gap: space["4"],
    alignItems: "start",
  },
  wide: {
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 24rem), 1fr))",
  },
  stack: { display: "flex", flexDirection: "column", gap: space["6"] },
  cell: { display: "flex", flexDirection: "column", gap: space["3"] },
  head: { display: "flex", flexDirection: "column", gap: space["1"] },
  mode: { display: "contents" },
});

/** A section of the board, found by its `id` (`#basis-stacks`). */
export const Section = ({
  id,
  title,
  about,
  wide = false,
  stack = false,
  children,
}: {
  id: string;
  title: string;
  about: string;
  /** Wider cells, for cards. */
  wide?: boolean;
  /** Its parts one under another, each its own layout. */
  stack?: boolean;
  children: ReactNode;
}) => (
  <section id={id} {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.intro)}>
      <Heading level={2} size="xs">
        {title}
      </Heading>
      <Text color="muted" size="sm">
        {about}
      </Text>
    </div>
    <div
      {...stylex.props(
        stack ? styles.stack : [styles.grid, wide && styles.wide]
      )}
    >
      {children}
    </div>
  </section>
);

/** One variant: its letter and note over what it shows. */
export const Cell = ({
  letter,
  note,
  children,
}: {
  letter: string;
  note: string;
  children: ReactNode;
}) => (
  <Card>
    <div {...stylex.props(styles.cell)}>
      <div {...stylex.props(styles.head)}>
        <Heading level={3} size="2xs">
          {letter}
        </Heading>
        <Text color="muted" size="sm">
          {note}
        </Text>
      </div>
      {children}
    </div>
  </Card>
);

/** What stands in it, in one mode whatever the page's. */
export const InMode = ({
  mode,
  children,
}: {
  mode: "light" | "dark";
  children: ReactNode;
}) => (
  <div data-mode={mode} {...stylex.props(styles.mode)}>
    {children}
  </div>
);
