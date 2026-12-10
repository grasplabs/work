import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

// One note's page, the same for every kind that has moved onto it (GRA-2531):
// a header with the kind and where the note belongs, the title, one trust
// line, then the text column; facts and sources stand in a column at the
// right, and under the text where the window is too narrow for both. Each
// kind's own module (`work-page.tsx`, `team-page.tsx`, …) fills it. The
// page scrolls on its own inside the room the Brain's frame keeps clear of
// the chat bar (brain-styles.ts), so nothing sits under the bar.

/** Where the window has room for the facts beside the text. */
const WIDE = media.xl;

const styles = stylex.create({
  scroll: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["4"], [media.md]: space["12"] },
  },
  page: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [WIDE]: `minmax(0, 44rem) calc(4.5 * ${space["16"]})`,
    },
    justifyContent: "center",
    alignItems: "start",
    columnGap: space["16"],
    rowGap: space["10"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: { default: "44rem", [WIDE]: "none" },
    marginInline: "auto",
    paddingBlockStart: { default: space["6"], [media.md]: space["8"] },
    paddingBlockEnd: space["16"],
  },
  article: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    minWidth: 0,
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
  },
  kindLine: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  kind: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    fontWeight: font.weightMedium,
  },
  dot: { color: colors.mutedForeground },
  aside: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    minWidth: 0,
    paddingBlockStart: { default: space["8"], [WIDE]: space["1"] },
    borderTopWidth: { default: size.hairline, [WIDE]: 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    scrollMarginBlockStart: space["6"],
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    scrollMarginBlockStart: space["6"],
  },
  count: {
    marginInlineStart: space["1"],
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

/** The note a header names as where this one belongs: its team, its region, the Vision. */
export interface NoteParent {
  label: string;
  link: Pick<LinkProps, "to" | "params" | "search">;
}

/** The kind of note and where it belongs, over its title: "Piece of work · Transport planning". */
const KindLine = ({
  icon,
  kind,
  parent,
}: {
  icon: IconData;
  kind: string;
  parent: NoteParent | undefined;
}) => (
  <p {...stylex.props(styles.kindLine)}>
    <span {...stylex.props(styles.kind)}>
      <Icon icon={icon} />
      {kind}
    </span>
    {parent === undefined ? null : (
      <>
        <span aria-hidden="true" {...stylex.props(styles.dot)}>
          ·
        </span>
        <TextLink asChild>
          <Link {...parent.link}>{parent.label}</Link>
        </TextLink>
      </>
    )}
  </p>
);

/**
 * A part of a note's page under its own heading, with how many it holds
 * beside it where it counts something. `id` lets a link on the page lead
 * to it.
 */
export const NoteSection = ({
  title,
  count,
  id,
  level = 2,
  children,
}: {
  title: string;
  count?: number | undefined;
  id?: string | undefined;
  level?: 2 | 3;
  children: ReactNode;
}) => {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      id={id}
      {...stylex.props(styles.section)}
    >
      <Heading id={headingId} level={level} size="2xs">
        {title}
        {count === undefined ? null : (
          <>
            {" "}
            <span {...stylex.props(styles.count)}>{count}</span>
          </>
        )}
      </Heading>
      {children}
    </section>
  );
};

/**
 * A note's page: its header (kind, where it belongs, title, a lead
 * sentence where the note has one, and its trust line), the text column
 * (`children`), and the facts column (`facts`).
 */
export const NoteLayout = ({
  icon,
  kind,
  parent,
  title,
  lead,
  trust,
  facts,
  children,
}: {
  icon: IconData;
  /** What kind of note it is, in the reader's language. */
  kind: string;
  parent?: NoteParent | undefined;
  title: string;
  /** One sentence under the title, in the company's own words: what a team does, how a goal is noticed. */
  lead?: string | undefined;
  /** The trust line (trust-line.tsx). */
  trust?: ReactNode;
  /** The facts column (facts.tsx). */
  facts: ReactNode;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const titleId = useId();
  return (
    <div {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.page)}>
        <article aria-labelledby={titleId} {...stylex.props(styles.article)}>
          <header {...stylex.props(styles.header)}>
            <KindLine icon={icon} kind={kind} parent={parent} />
            <Heading id={titleId} level={1} size="lg">
              {title}
            </Heading>
            {lead === undefined || lead === "" ? null : (
              <Text color="secondary" size="lg">
                {lead}
              </Text>
            )}
            {trust}
          </header>
          {children}
        </article>
        <aside
          aria-label={t`Facts and sources`}
          id="note-facts"
          {...stylex.props(styles.aside)}
        >
          {facts}
        </aside>
      </div>
    </div>
  );
};
