import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { peekRowMarker } from "./peek.stylex.ts";
import { photoOf } from "./photos.ts";

// The inbox's hover cards, one standard: a header (a muted count or kind
// over the thing's name, both at the body's weight), rows at one height,
// one muted meta line that never wraps, and at most one quiet way out at
// the foot. Damsko's HoverCard draws the surface, places it with collision
// handling, waits a beat before opening and closing, and grows it in and
// out on the motion tokens; these are only what goes inside.

const styles = stylex.create({
  peek: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    fontWeight: font.weightNormal,
  },
  head: { display: "flex", flexDirection: "column", minWidth: 0 },
  // A face as the inbox draws people in a list: a rounded square, as an
  // app's tile is, so a person and a tool read as the same kind of mark.
  face: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: space["8"],
    height: space["8"],
    borderRadius: radius.sm,
    overflow: "clip",
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
  },
  photo: { width: "100%", height: "100%", objectFit: "cover" },
  // A row in a hover card: one height, the face, two lines that never wrap,
  // and what it ends with; soft under the pointer, the whole row its link.
  row: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
    height: space["12"],
    paddingInline: space["2"],
    marginInline: `calc(-1 * ${space["2"]})`,
    borderRadius: radius.md,
    color: "inherit",
    textDecorationLine: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.muted,
      ":focus-visible": colors.muted,
    },
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  lines: { display: "flex", flexDirection: "column", minWidth: 0 },
  end: { display: "flex", alignItems: "center", gap: space["2"] },
  // What the row opens, shown with the pointer or the keys on it.
  open: {
    display: "inline-flex",
    color: colors.mutedForeground,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", peekRowMarker)]: 1,
      [stylex.when.ancestor(":focus-visible", peekRowMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The row a card opens on: the same geometry as a row, but no link.
  lead: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space["3"],
    minHeight: space["10"],
  },
  // A day in the calendar: the time in a column of its own, the event beside it.
  slot: {
    display: "grid",
    gridTemplateColumns: `${space["12"]} minmax(0, 1fr)`,
    alignItems: "center",
    columnGap: space["2"],
    height: space["8"],
    paddingInline: space["2"],
    marginInline: `calc(-1 * ${space["2"]})`,
    borderRadius: radius.md,
  },
  now: { backgroundColor: colors.muted },
  // A name at the body's weight, over the row's press.
  plain: { fontWeight: font.weightNormal, minWidth: 0 },
});

/** A hover card's inside: its parts in one column, at the body's weight. */
export const Peek = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.peek)}>{children}</div>
);

/** A hover card's header: what kind or how many, muted, over the thing's name. */
export const PeekHead = ({
  over,
  title,
}: {
  over: ReactNode;
  title: ReactNode;
}) => (
  <div {...stylex.props(styles.head)}>
    <Text as="span" color="muted" size="xs">
      {over}
    </Text>
    <Text as="span" size="sm">
      {title}
    </Text>
  </div>
);

/** Words at the body's weight inside a part that would set them heavier (an ItemTitle). */
export const Plain = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.plain)}>{children}</span>
);

/** A person's face, a rounded square: their photo, else their initials. */
export const Face = ({ name }: { name: string }) => {
  const photo = photoOf(name);
  const initials = name
    .split(" ")
    .filter((part) => /^\p{Lu}/u.test(part))
    .slice(0, 2)
    .map((part) => part[0])
    .join("");
  return (
    <span aria-hidden="true" {...stylex.props(styles.face)}>
      {photo === undefined ? (
        initials
      ) : (
        <img alt="" src={photo} {...stylex.props(styles.photo)} />
      )}
    </span>
  );
};

/** A row in a hover card: a face, a name and one muted line, what it ends with, and the whole row a link. */
export const PeekRow = ({
  href,
  media,
  name,
  meta,
  end,
  opens,
  label,
}: {
  href: string;
  media: ReactNode;
  name: ReactNode;
  meta: ReactNode;
  end?: ReactNode;
  /** The mark of what the row opens, shown under the pointer. */
  opens: IconData;
  /** What the row opens, for a screen reader ("Open their latest mail"). */
  label: string;
}) => (
  <a
    aria-label={label}
    href={href}
    rel="noopener noreferrer"
    target="_blank"
    {...stylex.props(styles.row, peekRowMarker)}
  >
    {media}
    <span {...stylex.props(styles.lines)}>
      <Text as="span" size="sm" truncate>
        {name}
      </Text>
      <Text as="span" color="muted" size="xs" truncate>
        {meta}
      </Text>
    </span>
    <span {...stylex.props(styles.end)}>
      {end}
      <span {...stylex.props(styles.open)}>
        <Icon icon={opens} />
      </span>
    </span>
  </a>
);

/** The rows of a hover card, as a list. */
export const PeekList = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <ul aria-label={label} {...stylex.props(styles.list)}>
    {children}
  </ul>
);

/** A hover card's opening row: a face or an app's tile, a name and one muted line; not a link itself. */
export const PeekLead = ({
  media,
  name,
  meta,
}: {
  media: ReactNode;
  name: ReactNode;
  meta: ReactNode;
}) => (
  <div {...stylex.props(styles.lead)}>
    {media}
    <span {...stylex.props(styles.lines)}>
      <Text as="span" size="sm" truncate>
        {name}
      </Text>
      <Text as="span" color="muted" size="xs" truncate>
        {meta}
      </Text>
    </span>
  </div>
);

/** One event in a day: its time, muted, and its name; the one being looked at, soft behind. */
export const PeekSlot = ({
  time,
  title,
  now = false,
}: {
  time: string;
  title: ReactNode;
  now?: boolean;
}) => (
  <li {...stylex.props(styles.slot, now && styles.now)}>
    <Text as="span" color="muted" size="sm">
      {time}
    </Text>
    <Text as="span" size="sm" truncate>
      {title}
    </Text>
  </li>
);

/** A hover card's one quiet way out: the record in its own app. */
export const PeekFoot = ({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) => (
  <Text as="span" size="sm">
    <Link external href={href} variant="plain">
      {children}
    </Link>
  </Text>
);
