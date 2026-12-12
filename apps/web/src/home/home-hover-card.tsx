import { Button } from "@grasp-os/ui/components/button";
import { ArrowUpRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// Home's hover cards, one standard: each opens with `PeekLead`, a 28px
// rounded square mark (`PeekTile`), a tight two-line stack (a title in
// medium ink over one muted line), and an optional compact action
// (`PeekOpen`) on the right; under it, the card's own body (a quiet
// excerpt). Damsko's HoverCard draws the surface, places it with
// collision handling, and animates it on motion tokens; these are only
// what goes inside.

const styles = stylex.create({
  peek: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    fontWeight: font.weightNormal,
  },
  // A 28px rounded square tile for an app's mark.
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
  // The header row: the mark, the title over its muted line, and the
  // action at the end.
  lead: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
  },
  leadNoAction: { gridTemplateColumns: "auto minmax(0, 1fr)" },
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
  action: { display: "inline-flex", alignItems: "center", flexShrink: 0 },
});

/** A hover card's inside: its parts in one column, at the body's weight. */
export const Peek = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.peek)}>{children}</div>
);

/** A 28px rounded square tile holding an app's mark inside `PeekLead`. */
export const PeekTile = ({ children }: { children: ReactNode }) => (
  <span aria-hidden="true" {...stylex.props(styles.tile)}>
    {children}
  </span>
);

/** A compact way out to the thing itself, at the end of `PeekLead`. */
export const PeekOpen = ({
  href,
  ariaLabel,
}: {
  href: string;
  /** Where it goes, in full ("Open in Custom CRM"). */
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
        {t({ message: "Open", context: "opens a source in its app" })}
        <Icon icon={ArrowUpRightIcon} />
      </a>
    </Button>
  );
};

/** A hover card's header: its tile, its title over a muted line, and its action. */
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
