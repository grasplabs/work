import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowUpRightIcon, Icon } from "@grasp-os/ui/lib/icons";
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
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { peekRowMarker } from "./peek.stylex.ts";
import { photoOf } from "./photos.ts";

// The inbox's hover cards, one standard (C2):
// - Every hover card opens with `<PeekLead>`: a 28px rounded square mark
//   (`<PeekTile>` for an app or `<Face>` for a person), a tight two-line
//   stack (title in medium ink over one muted meta line), and an optional
//   compact action (`<PeekOpen>` or custom button) optically centred on the
//   right — no separate footer link at the bottom.
// - Underneath, the card's own body (a quiet excerpt, a list of rows at one
//   height, or today's calendar slots).
// Damsko's HoverCard draws the surface, places it with collision handling,
// and animates it on motion tokens; these are only what goes inside.

const styles = stylex.create({
  peek: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    fontWeight: font.weightNormal,
  },
  // A 28px rounded square tile for an app mark, matching Face's geometry.
  tile: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: space["7"],
    height: space["7"],
    borderRadius: radius.md,
    backgroundColor: colors.muted,
    boxShadow: size.borderStrong,
  },
  // A face as the inbox draws people: the same 28px rounded square as PeekTile,
  // so a person and a tool read as the same family of mark.
  face: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: space["7"],
    height: space["7"],
    borderRadius: radius.md,
    overflow: "clip",
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    boxShadow: size.borderStrong,
  },
  photo: { width: "100%", height: "100%", objectFit: "cover" },
  // The normalized header row: 28px mark, stacked title + muted meta, optional
  // compact action at the end.
  lead: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
  },
  leadNoAction: {
    gridTemplateColumns: "auto minmax(0, 1fr)",
  },
  lines: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    minWidth: 0,
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  meta: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  action: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
  },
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
  // A day in the calendar: the time in a column of its own, the event beside it.
  slot: {
    display: "grid",
    gridTemplateColumns: `${space["12"]} minmax(0, 1fr)`,
    alignItems: "center",
    columnGap: space["2"],
    height: space["7"],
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

/** A 28px rounded square tile holding an app mark or icon inside PeekLead. */
export const PeekTile = ({ children }: { children: ReactNode }) => (
  <span aria-hidden="true" {...stylex.props(styles.tile)}>
    {children}
  </span>
);

/** Words at the body's weight inside a part that would set them heavier (an ItemTitle). */
export const Plain = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.plain)}>{children}</span>
);

/** A person's face, a 28px rounded square matching PeekTile: their photo, else their initials. */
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

/** Compact external open button anchored at the top-right of PeekLead. */
export const PeekOpen = ({
  href,
  label,
  ariaLabel,
}: {
  href: string;
  /** Visible short text; defaults to "Open". */
  label?: string;
  /** Full accessible destination ("Open in Gmail"). */
  ariaLabel: string;
}) => {
  const { t } = useLingui();
  return (
    <Button asChild size="xs" variant="outline">
      <a
        aria-label={ariaLabel}
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {label ?? t({ message: "Open", context: "opens a source in its app" })}
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  );
};

/**
 * The normalized hover card header: a 28px tile or face, stacked title + muted
 * meta line, and an optional compact top-right action (such as `<PeekOpen>`).
 */
export const PeekLead = ({
  media,
  name,
  meta,
  action,
}: {
  media: ReactNode;
  name: ReactNode;
  meta: ReactNode;
  action?: ReactNode;
}) => (
  <div
    {...stylex.props(styles.lead, action === undefined && styles.leadNoAction)}
  >
    {media}
    <span {...stylex.props(styles.lines)}>
      <span {...stylex.props(styles.title)}>{name}</span>
      <span {...stylex.props(styles.meta)}>{meta}</span>
    </span>
    {action === undefined ? null : (
      <span {...stylex.props(styles.action)}>{action}</span>
    )}
  </div>
);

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
    <Text as="span" color="muted" size="xs">
      {time}
    </Text>
    <Text as="span" size="sm" truncate>
      {title}
    </Text>
  </li>
);
