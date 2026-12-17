import { Button } from "@grasp-os/ui/components/button";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { MessageAfter } from "@grasp-os/ui/components/message";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { GlobeIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  focusRing,
  tapTargetAfter,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { formatDate, formatDayMonth } from "../format.ts";
import { useToday } from "../use-minute.ts";
import { daysAgo } from "./chat-history.ts";
import { domainMarkOf } from "./link-mark.tsx";
import { siteOf, titleOf } from "./web-citations.ts";
import type { Citation, WebPage } from "./web-citations.ts";

// The web pages an answer stands on: a small number in its words for each
// page it links to, with a card of what that page says, and all the pages
// its searches found behind one quiet button at its foot. Their addresses
// came from a successful search of this answer (web-citations.ts), so they
// open directly. Nothing here loads a favicon: asking for one would tell
// another company which pages the person's question led to.

const HOVER = media.hover;

const styles = stylex.create({
  // A number in a line of words: it gives back what it is taller than the
  // line allows, so a line that holds one stands as far from the next.
  pill: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    minWidth: size.badgeHeightSm,
    height: size.badgeHeightSm,
    marginBlock: `calc((1lh - ${size.badgeHeightSm}) / 2)`,
    marginInlineStart: `calc(${space["1"]} / 2)`,
    paddingInline: space["1"],
    borderRadius: radius.full,
    verticalAlign: "middle",
    fontSize: font.textXs,
    lineHeight: 1,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textDecoration: "none",
    color: {
      default: colors.mutedForeground,
      ":is([data-open])": colors.foreground,
      ":hover": { default: null, [HOVER]: colors.foreground },
    },
    backgroundColor: {
      default: colors.accent,
      ":is([data-open])": colors.secondaryHover,
      ":hover": { default: null, [HOVER]: colors.secondaryHover },
    },
    // Forced colours drop the fill: a line keeps the pill.
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The whole card leads to the page, up to its edges.
  card: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["2"],
    margin: `calc(-1 * ${space.popoverPadding})`,
    padding: space.popoverPadding,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    color: "inherit",
    textDecoration: "none",
  },
  heading: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
  },
  title: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    minWidth: 0,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  day: {
    flexShrink: 0,
    fontSize: font.textXs,
    color: colors.mutedForeground,
  },
  origin: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  host: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  mark: {
    [iconVars.size]: size.sourcesMarkInline,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.badgeHeightSm,
    height: size.badgeHeightSm,
    borderRadius: radius.circle,
    backgroundColor: colors.accent,
    fontWeight: font.weightMedium,
    lineHeight: 1,
  },
  excerpt: {
    margin: 0,
    marginBlockStart: space["1"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.codeBlockBarWidth,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  excerptWords: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 5,
    color: colors.bodyForeground,
  },
  // As wide as three or four names, and on a phone the window, as any popover.
  pages: {
    width: {
      default: `min(${size.hoverCardMaxWidth}, 100vw - 2 * ${space.popupGutter})`,
      [media.maxSm]: `calc(100vw - 2 * ${space.popupGutter})`,
    },
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  chipItem: { minWidth: 0, maxWidth: "100%" },
  chip: { maxWidth: "100%" },
  number: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

/** Opens a page in a tab of its own, which can't reach this one. */
const leaving = { target: "_blank", rel: "noopener noreferrer" } as const;

/** When a page was published: a day alone is that day wherever the reader is. */
const publishedOf = (value: string | undefined): Date | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const at = new Date(
    /^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T00:00:00` : value
  );
  return Number.isNaN(at.getTime()) ? undefined : at;
};

/** The day a page was published, as short as the card has room for. */
const PublishedDay = ({ at }: { at: Date }) => {
  const { t } = useLingui();
  const today = useToday();
  const days = daysAgo(at, today);
  const date =
    at.getFullYear() === today.getFullYear()
      ? formatDayMonth(at)
      : formatDate(at);
  let day = date;
  if (days === 0) {
    day = t({ message: "Today", context: "when a web page was published" });
  } else if (days === 1) {
    day = t({
      message: "Yesterday",
      context: "when a web page was published",
    });
  }
  return <time {...stylex.props(styles.day)}>{day}</time>;
};

/** A site's mark: a drawing Grasp ships, else the first letter of its name. */
const SiteMark = ({ page }: { page: WebPage }) => {
  const icon = domainMarkOf(page.url);
  return (
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {icon === undefined || icon === GlobeIcon ? (
        siteOf(page).charAt(0).toUpperCase()
      ) : (
        <Icon icon={icon} />
      )}
    </span>
  );
};

/** What a cited page says: its title, when and where it stands, and the passage found. */
const PageCard = ({ page }: { page: WebPage }) => {
  const published = publishedOf(page.publishedAt);
  const excerpt = page.excerpt?.trim() ?? "";
  return (
    <a
      {...leaving}
      data-slot="citation-card"
      href={page.url}
      {...stylex.props(styles.card, focusRing)}
    >
      <span {...stylex.props(styles.heading)}>
        <span {...stylex.props(styles.title)}>{titleOf(page)}</span>
        {published === undefined ? null : <PublishedDay at={published} />}
      </span>
      <span {...stylex.props(styles.origin)}>
        <SiteMark page={page} />
        <span {...stylex.props(styles.host)}>{siteOf(page)}</span>
      </span>
      {excerpt === "" ? null : (
        <blockquote {...stylex.props(styles.excerpt)}>
          <span {...stylex.props(styles.excerptWords)}>{excerpt}</span>
        </blockquote>
      )}
    </a>
  );
};

/** The pages the answer around it cites, by address; none outside one. */
export const Citations = createContext<ReadonlyMap<string, Citation>>(
  new Map()
);

/**
 * A page cited in an answer's words, by its number. Resting on it or
 * tabbing to it shows the page's card, and a press opens the page. Where
 * nothing hovers, the first press shows the card, whose press opens it.
 */
const CitationPill = ({
  citation: { number, page },
}: {
  citation: Citation;
}) => {
  const { t } = useLingui();
  const [pressed, setPressed] = useState(false);
  const title = titleOf(page);
  return (
    <HoverCard
      closeDelay={150}
      onOpenChange={(open) => {
        if (!open) {
          setPressed(false);
        }
      }}
      openDelay={100}
      {...(pressed && { open: true })}
    >
      <HoverCardTrigger asChild variant="default">
        <a
          {...leaving}
          aria-label={t`Source ${number}: ${title}`}
          href={page.url}
          onClick={(event) => {
            if (!pressed && window.matchMedia("(hover: none)").matches) {
              event.preventDefault();
              setPressed(true);
            }
          }}
          {...stylex.props(styles.pill, tapTargetAfter, focusRing)}
        >
          {number}
        </a>
      </HoverCardTrigger>
      {/* Out of the paragraph around the number, which can't hold its blocks. */}
      {createPortal(
        <HoverCardContent>
          <PageCard page={page} />
        </HoverCardContent>,
        document.body
      )}
    </HoverCard>
  );
};

/** One of an answer's links: its words and the number of the page it cites, or `children` for any other. */
export const CitedLink = ({
  href,
  words,
  children,
}: {
  href: string;
  words: ReactNode;
  children: ReactNode;
}): ReactNode => {
  const citation = use(Citations).get(href);
  return citation === undefined ? (
    children
  ) : (
    <>
      {words}
      <CitationPill citation={citation} />
    </>
  );
};

/** One page the answer's searches found: its host, with the number it is cited by. */
const PageChip = ({
  page,
  number,
}: {
  page: WebPage;
  number: number | undefined;
}) => {
  const title = titleOf(page);
  return (
    <li {...stylex.props(styles.chipItem)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild size="xs" style={styles.chip} variant="outline">
            <a {...leaving} data-slot="source-link" href={page.url}>
              {number === undefined ? null : (
                <span {...stylex.props(styles.number)}>{number}</span>
              )}
              <span {...stylex.props(styles.host)}>{siteOf(page)}</span>
              <span {...stylex.props(visuallyHidden)}>{title}</span>
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{title}</TooltipContent>
      </Tooltip>
    </li>
  );
};

/** Beside an answer's actions: every page its searches found, those it cites first. */
export const WebSources = ({
  pages,
  citations,
}: {
  pages: ReadonlyMap<string, WebPage>;
  citations: ReadonlyMap<string, Citation>;
}) => {
  const { t } = useLingui();
  if (pages.size === 0) {
    return null;
  }
  const found = [
    ...citations.values(),
    ...[...pages.values()]
      .filter((page) => !citations.has(page.url))
      .map((page) => ({ page, number: undefined })),
  ];
  const count = found.length;
  return (
    <MessageAfter>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="secondary">
            <Icon icon={GlobeIcon} />
            {t`${plural(count, {
              one: "Source (#)",
              other: "Sources (#)",
            })}`}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={t`Sources`}
          style={styles.pages}
        >
          <ul
            // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
            role="list"
            {...stylex.props(styles.chips)}
          >
            {found.map(({ page, number }) => (
              <PageChip key={page.url} number={number} page={page} />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </MessageAfter>
  );
};
