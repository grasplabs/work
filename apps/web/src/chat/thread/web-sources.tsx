import { webIconUrl } from "@grasp-os/shared/web-sources";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { Link } from "@grasp-os/ui/components/link";
import { MessageAfter } from "@grasp-os/ui/components/message";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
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
import { BookOpen02Icon } from "@hugeicons/core-free-icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { logoGround } from "../../connections/logo-ground.ts";
import { formatDate, formatDayMonth } from "../../format.ts";
import { useMediaQuery } from "../../hooks/use-media-query.ts";
import { useToday } from "../../hooks/use-minute.ts";
import { daysAgo } from "../list/chat-history.ts";
import { domainMarkOf } from "./link-mark.tsx";
import { excerptOf, siteOf, titleOf } from "./web-citations.ts";
import type { Citation, WebPage } from "./web-citations.ts";

// The web pages an answer stands on: a small number in its words for each
// page it links to, with a card of what that page says, and all the pages
// its searches found behind one quiet button at its foot. Their addresses
// came from a successful search of this answer (web-citations.ts), so they
// open directly. A site's icon comes through Grasp (core's http/web-icons.ts),
// never straight from the site or from an icon service: whoever
// serves the icon sees that Grasp asked, not who reads.

const HOVER = media.hover;

/**
 * A figure is 9px tall, so its circle is an odd height too: the room left then
 * splits evenly over and under it, also on a screen of one pixel per px.
 */
const PILL_SIZE = `calc(${size.badgeHeightSm} - ${size.hairline})`;

const styles = stylex.create({
  // A number in a line of words: it gives back what it is taller than the
  // line allows, so a line that holds one stands as far from the next.
  pill: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    minWidth: PILL_SIZE,
    height: PILL_SIZE,
    marginBlock: `calc((1lh - ${PILL_SIZE}) / 2)`,
    marginInlineStart: `calc(${space["1"]} / 2)`,
    paddingInline: space["1"],
    borderRadius: radius.full,
    // In the middle of the height of its line's capitals.
    verticalAlign: size.hairline,
    fontSize: font.textXs,
    lineHeight: 1,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textDecoration: "none",
    cursor: "pointer",
    fontFamily: "inherit",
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
  // Edge to edge in its panel, whose padding it takes back and whose corners
  // clip it: the line and the tint under it reach every side.
  card: {
    margin: `calc(-1 * ${space.popoverPadding})`,
    overflow: "hidden",
    borderRadius: "inherit",
    cornerShape: "inherit",
  },
  about: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["2"],
    padding: space.popoverPadding,
  },
  heading: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
  },
  // One line, fading out where it runs on. It takes all the room beside the
  // day, so a short title ends before the fade, and it holds the room its
  // link's focus ring needs, which it would clip. A popover's title is drawn
  // at the same size as the hover card's.
  title: {
    "--damsko-text-base": font.textSm,
    "--damsko-text-base-line": font.textSmLine,
    flexGrow: 1,
    minWidth: 0,
    margin: `calc(-1 * ${space["1"]})`,
    padding: space["1"],
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: { default: "clip", [media.forcedColors]: "ellipsis" },
    maskImage: {
      default: "linear-gradient(to right, black 82%, transparent)",
      [media.forcedColors]: "none",
    },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // A popover's title balances its lines, which lets it wrap again.
  oneLine: { whiteSpace: "nowrap" },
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
    fontSize: font.textXs,
    fontWeight: font.weightMedium,
    lineHeight: 1,
  },
  // As large as the circle a letter stands in, so names line up.
  siteIcon: {
    flexShrink: 0,
    width: size.badgeHeightSm,
    height: size.badgeHeightSm,
    objectFit: "contain",
  },
  // What the page says, on a calm ground of its own under the line.
  tray: {
    paddingBlock: space["3"],
    paddingInline: space.popoverPadding,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    backgroundColor: colors.muted,
  },
  excerpt: {
    margin: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.codeBlockBarWidth,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  excerptWords: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 6,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
  },
  // Its button, as quiet at rest as the actions beside it, its words as those
  // of the line over the answer ("Thought for 13s"): full ink under a pointer,
  // with the keyboard on it, and while its list is open.
  quiet: {
    "--damsko-text-sm": font.textXs,
    "--damsko-font-weight-medium": font.weightNormal,
    display: "contents",
    [ghostVars.ink]: {
      default: colors.mutedForeground,
      ":is(:focus-within, :has([data-open]))": colors.foreground,
      ":hover": { default: null, [HOVER]: colors.foreground },
    },
  },
  // Its icon, as light as those of the actions, which are fainter than muted words.
  faint: { display: "inline-flex", opacity: 0.85 },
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
  // Which of a site's pages it is: a few words, quieter than the site.
  which: { maxWidth: "20ch", color: colors.mutedForeground },
  number: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

/** Opens a page in a tab of its own, which can't reach this one. */
const leaving = { target: "_blank", rel: "noopener noreferrer" } as const;

/** A day as a search gives it, alone or before a time. */
const isoDay = /^(?<day>\d{4}-\d{2}-\d{2})(?<time>T.+)?$/u;

/**
 * When a page was published: a day alone is that day wherever the reader is.
 * A day no calendar has (2026-02-30), which `Date` would take for a later
 * one, is none.
 */
const publishedOf = (value: string | undefined): Date | undefined => {
  const { day, time } = isoDay.exec(value ?? "")?.groups ?? {};
  if (day === undefined) {
    return undefined;
  }
  const midnight = new Date(`${day}T00:00:00Z`);
  const at = new Date(`${day}${time ?? "T00:00:00"}`);
  return Number.isNaN(midnight.getTime()) ||
    Number.isNaN(at.getTime()) ||
    midnight.toISOString().slice(0, 10) !== day
    ? undefined
    : at;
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

/** A site's mark: a drawing Grasp ships, else its own icon, else the first letter of its name. */
const SiteMark = ({ page }: { page: WebPage }) => {
  const icon = domainMarkOf(page.url);
  const [missing, setMissing] = useState(false);
  if (icon === GlobeIcon && page.icon !== undefined && !missing) {
    return (
      <img
        alt=""
        onError={() => {
          setMissing(true);
        }}
        src={webIconUrl(page.icon)}
        {...stylex.props(styles.siteIcon, logoGround.bare)}
      />
    );
  }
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

/** What a cited page says: its title, when and where it stands, and the passage found. Nothing to press. */
const PageCard = ({ page, title }: { page: WebPage; title: ReactNode }) => {
  const published = publishedOf(page.publishedAt);
  const excerpt = excerptOf(page);
  return (
    <div data-slot="citation-card" {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.about)}>
        <div {...stylex.props(styles.heading)}>
          <div {...stylex.props(styles.title)}>{title}</div>
          {published === undefined ? null : <PublishedDay at={published} />}
        </div>
        <div {...stylex.props(styles.origin)}>
          <SiteMark page={page} />
          <span {...stylex.props(styles.host)}>{siteOf(page)}</span>
        </div>
      </div>
      {excerpt === "" ? null : (
        <div {...stylex.props(styles.tray)}>
          <blockquote {...stylex.props(styles.excerpt)}>
            <span {...stylex.props(styles.excerptWords)}>{excerpt}</span>
          </blockquote>
        </div>
      )}
    </div>
  );
};

/** The pages the answer around it cites, by address; none outside one. */
export const Citations = createContext<ReadonlyMap<string, Citation>>(
  new Map()
);

/**
 * A page cited in an answer's words, by its number. With a mouse the number
 * is the link, and resting on it or tabbing to it shows the page's card,
 * which holds nothing to press. Where nothing hovers, the number is a button
 * that opens the same card as a popover, and the title in it is the link.
 */
const CitationPill = ({
  citation: { number, page },
}: {
  citation: Citation;
}) => {
  const { t } = useLingui();
  const hovers = useMediaQuery("(hover: hover) and (pointer: fine)");
  const title = titleOf(page);
  const name = t`Source ${number}: ${title}`;
  const look = stylex.props(styles.pill, tapTargetAfter, focusRing);
  if (!hovers) {
    return (
      <Popover container={document.body}>
        <PopoverTrigger asChild>
          <button aria-label={name} type="button" {...look}>
            {number}
          </button>
        </PopoverTrigger>
        <PopoverContent>
          <PageCard
            page={page}
            title={
              <PopoverTitle>
                <span {...stylex.props(styles.oneLine)}>
                  <Link external href={page.url}>
                    {title}
                  </Link>
                </span>
              </PopoverTitle>
            }
          />
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <HoverCard closeDelay={150} openDelay={100}>
      <HoverCardTrigger asChild variant="default">
        <a {...leaving} aria-label={name} href={page.url} {...look}>
          {number}
        </a>
      </HoverCardTrigger>
      {/* Out of the paragraph around the number, which can't hold its blocks. */}
      {createPortal(
        <HoverCardContent>
          <PageCard page={page} title={title} />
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

/**
 * Which of its site's pages among `pages` it is, where there are more: by
 * its title, or by its path where that says no more. None for a site's only
 * page, which its site names.
 */
const whichOf = (
  page: WebPage,
  pages: ReadonlyMap<string, WebPage>
): string | undefined => {
  const others = [...pages.values()].filter(
    (each) => each.url !== page.url && siteOf(each) === siteOf(page)
  );
  if (others.length === 0) {
    return undefined;
  }
  return page.title !== "" && others.every(({ title }) => title !== page.title)
    ? page.title
    : page.url.replace(/^https:\/\/[^/?#]*/u, "");
};

/**
 * One page the answer's searches found: the number it is cited by, its site,
 * and, where the list holds more of that site, which it is. A screen reader
 * hears the title of every page once, each part apart from the next.
 */
const PageChip = ({
  page,
  number,
  which,
}: {
  page: WebPage;
  number: number | undefined;
  which: string | undefined;
}) => {
  const said = which ?? page.title;
  return (
    <li {...stylex.props(styles.chipItem)}>
      <Button asChild size="xs" style={styles.chip} variant="outline">
        <a {...leaving} data-slot="source-link" href={page.url}>
          {number === undefined ? null : (
            <span {...stylex.props(styles.number)}>
              {number}
              <span {...stylex.props(visuallyHidden)}>{", "}</span>
            </span>
          )}
          <SiteMark page={page} />
          <span {...stylex.props(styles.host)}>{siteOf(page)}</span>
          {said === "" ? null : (
            <span
              {...stylex.props(
                which === undefined
                  ? visuallyHidden
                  : [styles.host, styles.which]
              )}
            >
              <span {...stylex.props(visuallyHidden)}>{", "}</span>
              {said}
            </span>
          )}
        </a>
      </Button>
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
        <span {...stylex.props(styles.quiet)}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="ghost">
              <span {...stylex.props(styles.faint)}>
                <Icon icon={BookOpen02Icon} />
              </span>
              {t`${plural(count, {
                one: "Source (#)",
                other: "Sources (#)",
              })}`}
            </Button>
          </PopoverTrigger>
        </span>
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
              <PageChip
                key={page.url}
                number={number}
                page={page}
                which={whichOf(page, pages)}
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </MessageAfter>
  );
};
