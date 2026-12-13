import { Heading } from "@grasp-os/ui/components/heading";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

// A part of a note's page as a calm card (note-article.tsx): a soft surface with no edge, its quiet
// icon and title on top, and what it holds below. A list someone acts on stands in a white card of
// its own inside it (SurfaceList); a row that opens a page lights up under the pointer
// (SurfaceLink).

const styles = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["4"],
    paddingInline: { default: space["5"], [media.maxSm]: space["4"] },
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  count: {
    marginInlineStart: space["2"],
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // A white card inside the surface, nearly as wide as it, for a list someone acts on.
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    marginInline: `calc(-1 * ${space["3"]})`,
    padding: 0,
    listStyle: "none",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}, 0 1px 2px ${colors.shadowColorFaint}`,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    color: colors.foreground,
  },
  // Rows on the surface itself, each lit under the pointer, with no line between them.
  links: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    marginInline: `calc(-1 * ${space["2"]})`,
    padding: 0,
    listStyle: "none",
  },
  link: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    color: colors.foreground,
    textDecorationLine: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
  },
});

/** A card of the note's page: its icon and title, and what it holds. */
export const Surface = ({
  icon,
  title,
  count,
  children,
}: {
  /** Its title, with its icon; none for a card that is a tab's whole view, which the tab names. */
  title?: string;
  icon?: IconData;
  /** How many it holds, beside its title. */
  count?: number | undefined;
  children: ReactNode;
}) => {
  const titleId = useId();
  if (title === undefined) {
    return <div {...stylex.props(styles.card)}>{children}</div>;
  }
  return (
    <section aria-labelledby={titleId} {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.head)}>
        {icon === undefined ? null : (
          <span aria-hidden="true" {...stylex.props(styles.icon)}>
            <Icon icon={icon} />
          </span>
        )}
        <Heading id={titleId} level={2} size="2xs">
          {title}
          {count === undefined ? null : (
            <span {...stylex.props(styles.count)}>{count}</span>
          )}
        </Heading>
      </div>
      {children}
    </section>
  );
};

/** A list someone acts on, in a white card inside the surface. */
export const SurfaceList = ({ children }: { children: ReactNode }) => (
  <ul {...stylex.props(styles.list)}>{children}</ul>
);

/** A row of a SurfaceList. */
export const SurfaceRow = ({ children }: { children: ReactNode }) => (
  <li {...stylex.props(styles.row)}>{children}</li>
);

/** Rows that each open a page, on the surface itself. */
export const SurfaceLinks = ({ children }: { children: ReactNode }) => (
  <ul {...stylex.props(styles.links)}>{children}</ul>
);

/** A row that opens a note's page: the whole row is the link, lit under the pointer. */
export const SurfaceLink = ({
  noteId,
  hash,
  children,
}: {
  noteId: string;
  /** The statement on that page to open at. */
  hash?: string;
  children: ReactNode;
}) => (
  <li>
    <Link
      params={{ noteId }}
      to="/brain/$noteId"
      {...(hash === undefined ? {} : { hash })}
      {...stylex.props(styles.link, focusRingInset)}
    >
      {children}
    </Link>
  </li>
);
