// Sources: what an answer drew on, folded under it. It is built from Trace: a Trace with a
// TraceCollapsible, its trigger a TraceLine, and under it the sources, each a TraceLine in a link:
// folded, the trigger is a pile as tall as a finger needs, the first sources' marks overlapping in
// a row, then the count ("3 sources"). Pressed, the list opens under it: one row per source, at
// least a large control tall, its mark on a tile, its title, and where it lives in a quiet line
// under the title; the whole row takes the press. A source is not a step: no seat and no dots.
// A source may say more: the number its citations carry in the answer (`index`), after its title,
// and the passage the answer used (a SourceQuote, as Inline citation's InlineCitationQuote), under
// where it lives.
//
//   <Sources>
//     <SourcesTrigger count={2}>
//       <SourceIcon><Icon icon={FilePdfIcon} /></SourceIcon>
//       <SourceIcon><Icon icon={GlobeIcon} /></SourceIcon>
//     </SourcesTrigger>
//     <SourcesContent>
//       <Source title="Churn by region, Q3" origin="Finance / Reports" href="/files/churn-q3">
//         <SourceIcon><Icon icon={FilePdfIcon} /></SourceIcon>
//       </Source>
//       <Source title="Pricing page" href="https://example.com/pricing">
//         <SourceIcon><Icon icon={GlobeIcon} /></SourceIcon>
//       </Source>
//     </SourcesContent>
//   </Sources>
//
// The trigger is a button named by its count, whose `aria-expanded` says whether the list is open;
// Enter and Space open and close it, and focus stays on it. The list is a list, named, and each
// source is a link round its line that opens it in a new tab (and says so to a screen reader), or a
// button that runs `onOpen` when it has nowhere to go. Where a source lives is read from its checked
// address: a link to another site shows that site's host, never the caller's words, so a source
// cannot name one site and lead to another; `origin` says where a source lives only when its
// address names no host (a path on this site, or none). A source the person cannot open (`locked`)
// or that could not be opened (`gone`) says so and is not a link. The marks are the product's:
// SourceIcon holds whatever it maps a source to (an icon, a favicon, a portrait). Every value is a
// token.
"use client";

import * as stylex from "@stylexjs/stylex";
import { createContext, isValidElement, use } from "react";
import type { ReactNode } from "react";

import { useI18n } from "../lib/i18n";
import { ChevronDownIcon, Icon, LockIcon } from "../lib/icons";
import {
  focusRing,
  focusRingInset,
  tileEdge,
  visuallyHidden,
} from "../lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "../lib/tokens.stylex";
import { citedSource, listOf, safeHref } from "../lib/utils";
import type { LayoutStyle } from "../lib/utils";
import { iconVars, motionVars } from "../lib/vars.stylex";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "./trace";

/** Whether the person can open a source: `open`, `locked` (it is there, but not for them) or `gone`. */
export type SourceAccess = "open" | "locked" | "gone";

// Every prop is documented once, where it is first declared; the props on the docs page are read
// from the types below, so they cannot drift from what the code accepts.

/** Every prop Sources takes. */
export interface SourcesProps {
  /** Its SourcesTrigger, then its SourcesContent. */
  children: ReactNode;
  /** Whether the list is open. Pass it with `onOpenChange` to control it. */
  open?: boolean;
  /**
   * Whether the list starts open, when you do not control it.
   * @default false
   */
  defaultOpen?: boolean;
  /** Runs with the new state when the trigger is pressed. */
  onOpenChange?: (open: boolean) => void;
  /** Where it sits and how wide it is. */
  style?: LayoutStyle;
}

/** Every prop a SourcesTrigger takes. */
export interface SourcesTriggerProps {
  /** How many sources the answer drew on: the trigger says it ("3 sources"). */
  count: number;
  /**
   * The marks in the pile, before the count: a SourceIcon for each of the first few sources (up to
   * five read well). With `asChild`, the one element drawn as the trigger.
   */
  children?: ReactNode;
  /**
   * Draws its one child element as the trigger, with the trigger's behaviour and none of its look.
   * @default false
   */
  asChild?: boolean;
  /** Where it sits. */
  style?: LayoutStyle;
}

/** Every prop a SourcesContent takes. */
export interface SourcesContentProps {
  /** Its Source lines, in the order the answer used them. */
  children: ReactNode;
  /** Where it sits and how wide it is. */
  style?: LayoutStyle;
}

/** Every prop a Source takes. */
export interface SourceProps {
  /** Its title, as the thing calls itself ("Churn by region, Q3"): the link's words. */
  title: string;
  /**
   * Where it opens, in a new tab: an http, https, mailto or tel address, or a path on this site. Any
   * other (`javascript:`, `data:`, `//elsewhere`) leads nowhere and the title is words, as a link
   * in Markdown is. Leave it out for a source with nowhere to go. An address on another site shows
   * its host after the title.
   */
  href?: string;
  /**
   * Runs when the person opens it. With `href` the link still goes there; without, the line is a
   * button that only runs this.
   */
  onOpen?: () => void;
  /**
   * Where it lives, in a few quiet words ("Finance / Reports"), for a source whose address names no
   * host: a path on this site, or none. A link to another site shows that site's host instead.
   */
  origin?: string;
  /**
   * Whether the person can open it. `locked` says it is there but not for them; `gone` that it
   * could not be opened. Neither is a link.
   * @default "open"
   */
  access?: SourceAccess;
  /**
   * Its number, as its citations in the answer carry it: after the title, to the eye and in the
   * name a screen reader says, so it holds whatever order the list is in.
   */
  index?: number;
  /** Its mark, a SourceIcon, and the passage the answer used, a SourceQuote. */
  children?: ReactNode;
  /** Where it sits and how wide it is. */
  style?: LayoutStyle;
}

/** Every prop a SourceQuote takes. */
export interface SourceQuoteProps {
  /**
   * The passage the answer used, in the source's own words: up to two lines under where it lives.
   * A source that cannot be opened shows none.
   */
  children: ReactNode;
}

/** Every prop a SourceIcon takes. */
export interface SourceIconProps {
  /** What stands on the tile: an `<Icon />`, a site's favicon, a portrait. */
  children: ReactNode;
  /** Where it sits. */
  style?: LayoutStyle;
}

const HOVER = media.hover;
const COARSE = media.pointerCoarse;
const FORCED = media.forcedColors;

// Under an answer just written (MessageAfter) the marks come in one after another, each rising a
// hair into its place, then the count; anywhere else they stand.
const rise = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
});
const JUST_WRITTEN = ":is([data-slot='message-after'][data-new] *)";
/** Between one mark and the next. */
const STEP = `calc(${duration.stagger} * 2 / 3)`;

const styles = stylex.create({
  // The pile: its own width, not the column's. The room before the first mark hangs outside the
  // column, so at rest the first mark shares the column's start edge with the words above and below
  // it; only the hover fill reaches past it. As tall as a finger needs.
  pile: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    position: "relative",
    display: "inline-flex",
    justifySelf: "start",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    maxWidth: "100%",
    minHeight: size.tapTarget,
    margin: 0,
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: "CanvasText",
    borderRadius: radius.full,
    fontFamily: "inherit",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.bodyForeground,
    textAlign: "start",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [HOVER]: colors.accent },
      ":active": colors.accentActive,
    },
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    touchAction: "manipulation",
    WebkitTapHighlightColor: "transparent",
  },
  // The pile in the trigger's title: the first mark at the line's start, each next one over the
  // one before, the count a space-3 after them.
  marks: {
    display: "inline-flex",
    alignItems: "center",
    verticalAlign: "middle",
    paddingInlineStart: size.sourcesPileOverlap,
    marginInlineEnd: space["3"],
  },
  // "6 sources" is one label: it never breaks between the number and the word.
  count: {
    display: "inline-block",
    whiteSpace: "nowrap",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // Points down while folded and turns up as the list opens.
  comes: {
    animationName: {
      default: "none",
      [JUST_WRITTEN]: { default: rise, [media.reducedMotion]: "none" },
    },
    animationDuration: duration.open,
    animationTimingFunction: "ease-out",
    animationFillMode: "backwards",
  },
  comesInTurn: {
    animationDelay: {
      default: STEP,
      ":nth-child(2)": `calc(2 * ${STEP})`,
      ":nth-child(3)": `calc(3 * ${STEP})`,
      ":nth-child(n + 4)": `calc(4 * ${STEP})`,
    },
  },
  comesLast: { animationDelay: `calc(4 * ${STEP})` },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    marginInlineStart: `calc(-1 * ${space["2"]})`,
    color: colors.mutedForeground,
    transform: {
      default: "none",
      ":is([aria-expanded=true] > *)": "rotate(0.5turn)",
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  list: {
    display: "grid",
    rowGap: space["1"],
    minWidth: 0,
  },
  // One row for every source: its line, the mark, then its title and where it lives under it. The
  // row's room hangs out past the column, so its mark starts at the paragraph's edge and the hover
  // fill still has room round it.
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    minHeight: { default: size.controlLg, [COARSE]: size.tapTarget },
    boxSizing: "border-box",
    margin: 0,
    marginInline: `calc(-1 * ${space["2"]})`,
    padding: space["2"],
    borderWidth: 0,
    borderRadius: `min(${radius.xl}, ${space["3"]})`,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    letterSpacing: "inherit",
    textAlign: "start",
    textDecoration: "none",
  },
  // A row that opens: the whole row takes the press, filled under the pointer.
  rowLive: {
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [HOVER]: colors.accentHighlight },
    },
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // The words beside the tile: the source's line, as wide as the room left.
  words: {
    display: "grid",
    flexGrow: 1,
    minWidth: 0,
  },
  // The title's row, a body line tall: where it lives takes the next one.
  titleRow: { display: "block", lineHeight: font.textBaseLine },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    // Its own run of words: a lock after it keeps the line's direction, so in a right-to-left
    // page it stands at the title's left.
    unicodeBidi: "isolate",
    color: colors.foreground,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  titleQuiet: { color: colors.mutedForeground },
  // Locked: a picture only after the title; the words under it say the person cannot open it.
  lock: {
    [iconVars.size]: size.sourcesMarkInline,
    display: "inline-flex",
    marginInlineStart: space["2"],
    verticalAlign: "-2px",
    color: colors.mutedForeground,
  },
  // Its number straight after the title's last word, also when the title wraps.
  index: {
    unicodeBidi: "isolate",
    marginInlineStart: space["2"],
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontVariantNumeric: "tabular-nums",
    color: colors.subtleForeground,
  },
  // Where it lives, a hair under the title.
  where: {
    display: "block",
    marginBlockStart: `calc(${space["1"]} / 2)`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  gone: { color: colors.destructive },
  // The passage the answer used: two lines at most, in the body's ink.
  quote: {
    display: "-webkit-box",
    marginBlockStart: `calc(${space["1"]} / 2)`,
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
  tile: {
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    overflow: "hidden",
    color: colors.bodyForeground,
    backgroundColor: colors.card,
  },
  // In a row: the mark on its tile.
  tileRow: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    width: size.controlSm,
    height: size.controlSm,
    borderRadius: `min(${radius.xl}, calc(${size.controlSm} / 3))`,
    cornerShape: radius.shape,
  },
  tilePile: {
    [iconVars.size]: size.sourcesMarkInline,
    [iconVars.stroke]: size.iconStroke,
    width: size.sourcesPileMark,
    height: size.sourcesPileMark,
    marginInlineStart: `calc(-1 * ${size.sourcesPileOverlap})`,
    borderRadius: "50%",
  },
  // Locked or gone: the mark stays, quieter.
  tileQuiet: { color: colors.subtleForeground, opacity: 0.72 },
});

// A SourceIcon in the trigger's pile, not a row: smaller, overlapping the one before.
const PileContext = createContext(false);
// The access of the Source a SourceIcon is in: a locked or gone source's mark is quieter.
const AccessContext = createContext<SourceAccess>("open");

/** The sources one answer drew on: a Trace whose one row opens on the list. */
export const Sources = ({
  children,
  open,
  defaultOpen,
  onOpenChange,
  style,
}: SourcesProps) => (
  <Trace style={style}>
    <TraceCollapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
    >
      {children}
    </TraceCollapsible>
  </Trace>
);

/** The trigger: the pile of the first sources' marks and the count. Pressing it opens and closes the list. */
export const SourcesTrigger = ({
  count,
  children,
  asChild = false,
  style,
}: SourcesTriggerProps) => {
  const words = useI18n().sources;
  if (asChild) {
    return (
      <TraceCollapsibleTrigger asChild style={style}>
        {children}
      </TraceCollapsibleTrigger>
    );
  }
  return (
    <TraceCollapsibleTrigger asChild>
      <button type="button" {...stylex.props(styles.pile, focusRing, style)}>
        <TraceLine>
          <TraceTitle>
            {children !== undefined && (
              <span aria-hidden="true" {...stylex.props(styles.marks)}>
                <PileContext value>{children}</PileContext>
              </span>
            )}
            <span
              {...stylex.props(styles.count, styles.comes, styles.comesLast)}
            >
              {words.count(count)}
            </span>
          </TraceTitle>
        </TraceLine>
        <span
          aria-hidden="true"
          {...stylex.props(styles.chevron, styles.comes, styles.comesLast)}
        >
          <Icon icon={ChevronDownIcon} />
        </span>
      </button>
    </TraceCollapsibleTrigger>
  );
};

/** The list the trigger opens: one Source per line. The browser's find opens it when it holds the words found. */
export const SourcesContent = ({ children, style }: SourcesContentProps) => {
  const words = useI18n().sources;
  return (
    <TraceCollapsibleContent style={style}>
      <div
        role="list"
        aria-label={words.heading}
        data-slot="sources-content"
        {...stylex.props(styles.list)}
      >
        {children}
      </div>
    </TraceCollapsibleContent>
  );
};

/** The passage of a source the answer used, under where it lives: two lines at most. */
export const SourceQuote = ({ children }: SourceQuoteProps) => (
  <>
    {/* A comma a screen reader says between the note and the passage; the eye has the line. */}
    <span {...stylex.props(visuallyHidden)}>, </span>
    <span data-slot="source-quote" {...stylex.props(styles.quote)}>
      {children}
    </span>
  </>
);

/** Whether a child of a Source is its SourceQuote. */
const isQuote = (part: ReactNode) =>
  isValidElement(part) && part.type === SourceQuote;

/** Under a source's title: where it lives, with what keeps it shut, then the passage used. */
const SourceNotes = ({
  access,
  where,
  quote,
}: {
  access: SourceAccess;
  where: string | undefined;
  quote: ReactNode[];
}) => {
  const words = useI18n().sources;
  let note = where;
  if (access === "gone") {
    note = where === undefined ? words.gone : `${where}. ${words.gone}`;
  } else if (access === "locked") {
    note = where === undefined ? words.locked : `${where} · ${words.locked}`;
  }
  return (
    <>
      {note !== undefined && (
        <>
          {/* A comma a screen reader says between title and note; the eye has the line. */}
          <span {...stylex.props(visuallyHidden)}>, </span>
          <span
            data-slot="source-where"
            {...stylex.props(styles.where, access === "gone" && styles.gone)}
          >
            {note}
          </span>
        </>
      )}
      {access === "open" && quote}
    </>
  );
};

/** One source: a line with its mark, its title and where it lives, in a link or a button that opens it. */
export const Source = ({
  title,
  href,
  onOpen,
  origin,
  access = "open",
  index,
  children,
  style,
}: SourceProps) => {
  const words = useI18n().sources;
  // The address comes from a model or a tool: only one that leads somewhere safe is a link, and
  // where it lives is read from it, never taken from the caller's words for another site.
  const safe = safeHref(href, { relative: true });
  const host = citedSource(href)?.host;
  const where = host ?? (origin === "" ? undefined : origin);
  const live = access === "open" && (safe !== null || onOpen !== undefined);
  // The passage stands under the notes, the mark before the words.
  const parts = listOf(children);
  const quote = parts.filter(isQuote);
  const mark = parts.filter((part) => !isQuote(part));
  // The mark's tile beside the line: a tile is wider than a line's mark seat.
  const line = (
    <>
      <AccessContext value={access}>{mark}</AccessContext>
      <span {...stylex.props(styles.words)}>
        <TraceLine>
          <TraceTitle>
            <span {...stylex.props(styles.titleRow)}>
              <span
                data-slot="source-title"
                {...stylex.props(styles.title, !live && styles.titleQuiet)}
              >
                {title}
              </span>
              {access === "locked" && (
                <span aria-hidden="true" {...stylex.props(styles.lock)}>
                  <Icon icon={LockIcon} />
                </span>
              )}
              {index !== undefined && (
                <>
                  {/* Said after the title as the eye reads it: the number its citations carry. */}
                  <span {...stylex.props(visuallyHidden)}>, </span>
                  <span
                    data-slot="source-index"
                    {...stylex.props(styles.index)}
                  >
                    {index}
                  </span>
                </>
              )}
            </span>
            <SourceNotes access={access} where={where} quote={quote} />
          </TraceTitle>
          {safe !== null && live && (
            <span {...stylex.props(visuallyHidden)}> {words.newTab}</span>
          )}
        </TraceLine>
      </span>
    </>
  );
  let press: ReactNode = <div {...stylex.props(styles.row, style)}>{line}</div>;
  if (live && safe !== null) {
    press = (
      <a
        href={safe}
        target="_blank"
        rel="noreferrer"
        data-slot="source-link"
        onClick={onOpen}
        {...stylex.props(styles.row, styles.rowLive, focusRingInset, style)}
      >
        {line}
      </a>
    );
  } else if (live) {
    press = (
      <button
        type="button"
        data-slot="source-link"
        onClick={onOpen}
        {...stylex.props(styles.row, styles.rowLive, focusRingInset, style)}
      >
        {line}
      </button>
    );
  }
  return (
    <div role="listitem" data-slot="source">
      {press}
    </div>
  );
};

/** A source's mark on its tile: in a row, or smaller and overlapping in the trigger's pile. */
export const SourceIcon = ({ children, style }: SourceIconProps) => {
  const inPile = use(PileContext);
  const access = use(AccessContext);
  return (
    <span
      aria-hidden="true"
      data-slot="source-icon"
      {...stylex.props(
        styles.tile,
        tileEdge,
        inPile ? styles.tilePile : styles.tileRow,
        inPile && styles.comes,
        inPile && styles.comesInTurn,
        access !== "open" && styles.tileQuiet,
        style
      )}
    >
      {children}
    </span>
  );
};
