import { Button } from "@grasp-os/ui/components/button";
import {
  FileDocIcon,
  FolderIcon,
  Icon,
  InboxIcon,
  StickyNoteIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { formatDate, formatDateTime } from "../format.ts";
import type {
  DocumentSummary,
  Folder,
  LibraryRef,
  LibraryScope,
  Page,
  SearchHit,
} from "./contract.ts";
import { docOf, searchIn } from "./place.ts";

// The library's rows, a folder's and a search's alike: one quiet line each,
// its kind's icon, its name, what it is (or where a search found it) and
// when it last changed. A folder may hold hundreds of thousands, so only the
// rows around the view are drawn, every one as tall as the next, and the
// next page is read by its cursor as the end of those read comes near.

/** A row's height in pixels, which the styles below give it. */
const ROW = 48;
/** How many rows stand ready above and below the view. */
const SPARE = 8;
/** How many rows before the last one read the next page is asked for. */
const AHEAD = 30;

const styles = stylex.create({
  pane: {
    position: "relative",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflowX: "clip",
    overflowY: "auto",
    scrollbarWidth: "thin",
    scrollbarColor: `${colors.border} transparent`,
    // Room for the rings of the rows and tiles at the pane's edges.
    marginInline: `calc(-1 * ${space["2"]})`,
    paddingInline: space["2"],
    paddingBlockStart: space["2"],
  },
  list: {
    boxSizing: "border-box",
    listStyle: "none",
    margin: 0,
    padding: 0,
    overflow: "clip",
    overflowClipMargin: space["2"],
  },
  // Only the rows around the view are drawn: the rest is room.
  room: (height: string, before: string) => ({
    height,
    paddingBlockStart: before,
  }),
  item: {
    boxSizing: "border-box",
    height: "48px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  line: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 12rem 6.5rem",
      [media.maxMd]: "minmax(0, 1fr) auto",
    },
    alignItems: "center",
    columnGap: space["4"],
    height: "100%",
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textDecoration: "none",
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  name: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  mark: { display: "flex", flexShrink: 0, color: colors.mutedForeground },
  cut: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  title: { flexShrink: 1 },
  snippet: {
    flexShrink: 1000,
    color: colors.mutedForeground,
    display: { default: "block", [media.maxMd]: "none" },
  },
  wide: { display: { default: "block", [media.maxMd]: "none" } },
  when: { textAlign: "end", fontVariantNumeric: "tabular-nums" },
  retry: { marginBlock: space["3"] },
  empty: {
    margin: 0,
    paddingBlock: space["16"],
    textAlign: "center",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

/** What each kind of reference is, as a row and the reader say it. */
export const kinds: Record<
  LibraryRef["kind"],
  { icon: IconData; words: MessageDescriptor }
> = {
  document: { icon: FileDocIcon, words: msg`Written page` },
  entity: { icon: StickyNoteIcon, words: msg`Living page` },
  workspace: { icon: StickyNoteIcon, words: msg`Living page` },
  source: {
    icon: InboxIcon,
    words: msg({ message: "Source", context: "a document's kind" }),
  },
  skill: {
    icon: ZapIcon,
    words: msg({ message: "Skill", context: "a document's kind" }),
  },
};

type Row = Folder | DocumentSummary | SearchHit;

/** A page and those after it, each read by the last one's cursor; a read that fails waits to be tried again. */
const usePages = <T,>(
  first: Page<T>,
  readNext: (cursor: string) => Promise<Page<T>>
) => {
  const [pages, setPages] = useState(first);
  const [failed, setFailed] = useState(false);
  const reading = useRef(false);
  const readMore = async () => {
    const { nextCursor } = pages;
    if (nextCursor === null || reading.current) {
      return;
    }
    reading.current = true;
    setFailed(false);
    try {
      const next = await readNext(nextCursor);
      setPages({ ...next, items: [...pages.items, ...next.items] });
    } catch {
      setFailed(true);
    }
    reading.current = false;
  };
  return { ...pages, failed, readMore };
};

const Line = ({ row, scope }: { row: Row; scope: LibraryScope }) => {
  const { i18n } = useLingui();
  if (row.kind === "folder") {
    return (
      <Link
        search={searchIn(scope, { folder: row.id })}
        to="/brain-look"
        {...stylex.props(styles.line, focusRing)}
      >
        <span {...stylex.props(styles.name)}>
          <span aria-hidden="true" {...stylex.props(styles.mark)}>
            <Icon icon={FolderIcon} />
          </span>
          <span {...stylex.props(styles.cut)}>{row.title}</span>
        </span>
      </Link>
    );
  }
  const { icon, words } = kinds[row.ref.kind];
  return (
    <Link
      search={searchIn(scope, { doc: docOf(row.ref) })}
      to="/brain-look"
      {...stylex.props(styles.line, focusRing)}
    >
      <span {...stylex.props(styles.name)}>
        <span aria-hidden="true" {...stylex.props(styles.mark)}>
          <Icon icon={icon} />
        </span>
        <span {...stylex.props(styles.cut, styles.title)}>{row.title}</span>
        {"snippet" in row ? (
          <span {...stylex.props(styles.cut, styles.snippet)}>
            {row.snippet}
          </span>
        ) : null}
      </span>
      <span {...stylex.props(styles.cut, styles.wide)}>
        {"path" in row
          ? row.path.map((folder) => folder.title).join(" / ")
          : i18n._(words)}
      </span>
      <time
        dateTime={row.updatedAt}
        title={formatDateTime(row.updatedAt)}
        {...stylex.props(styles.cut, styles.when)}
      >
        {formatDate(row.updatedAt)}
      </time>
    </Link>
  );
};

const keyOf = (row: Row): string =>
  row.kind === "folder" ? `folder:${row.id}` : docOf(row.ref);

/**
 * `first` and the pages after it as rows in a pane that scrolls, under
 * `lead`, which takes the place of the first `skip` of them.
 */
export const LibraryLines = ({
  first,
  readNext,
  scope,
  label,
  empty,
  lead,
  skip = 0,
}: {
  first: Page<Row>;
  readNext: (cursor: string) => Promise<Page<Row>>;
  scope: LibraryScope;
  /** What the rows are, said as the list's name. */
  label: string;
  /** Said in place of the rows when there are none. */
  empty: string;
  lead?: ReactNode;
  skip?: number;
}) => {
  const { t } = useLingui();
  const pane = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { items, total, nextCursor, failed, readMore } = usePages(
    first,
    readNext
  );
  const count = items.length - skip;
  const [view, setView] = useState({ from: 0, to: SPARE });
  const measure = useEffectEvent(() => {
    const box = pane.current;
    const rows = list.current;
    if (!box || !rows) {
      return;
    }
    const top = Math.max(0, box.scrollTop - rows.offsetTop);
    const from = Math.max(0, Math.floor(top / ROW) - SPARE);
    const to = Math.ceil((top + box.clientHeight) / ROW) + SPARE;
    if (from !== view.from || to !== view.to) {
      setView({ from, to });
    }
    if (nextCursor !== null && !failed && to + AHEAD > count) {
      void readMore();
    }
  });
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const box = pane.current;
    const scrolled = () => {
      measure();
    };
    const resized = new ResizeObserver(scrolled);
    if (box) {
      resized.observe(box);
      box.addEventListener("scroll", scrolled, { passive: true });
    }
    return () => {
      resized.disconnect();
      box?.removeEventListener("scroll", scrolled);
    };
  }, []);
  // Never past the end: a shorter list keeps its last rows in view.
  const from = Math.min(view.from, Math.max(0, count - 1));
  return (
    <div ref={pane} {...stylex.props(styles.pane)}>
      {lead}
      {count === 0 && lead === undefined ? (
        <p {...stylex.props(styles.empty)}>{empty}</p>
      ) : null}
      {count === 0 ? null : (
        <ul
          aria-label={label}
          ref={list}
          {...stylex.props(
            styles.list,
            styles.room(`${count * ROW}px`, `${from * ROW}px`)
          )}
        >
          {items.slice(skip + from, skip + view.to).map((row, index) => (
            <li
              aria-posinset={from + index + 1}
              aria-setsize={total - skip}
              key={keyOf(row)}
              {...stylex.props(styles.item)}
            >
              <Line row={row} scope={scope} />
            </li>
          ))}
        </ul>
      )}
      {failed ? (
        <Button
          onClick={() => {
            void readMore();
          }}
          size="sm"
          style={styles.retry}
          variant="ghost"
        >
          {t`Couldn't load more. Try again`}
        </Button>
      ) : null}
    </div>
  );
};
