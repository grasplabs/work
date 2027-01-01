import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  SearchIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { highlights, isAside, matchesIn } from "./find.ts";

// A file open as the whole window. One quiet bar: Back, the files there
// are beside it as tabs, each its mark and its name, the one shown a calm
// pill; at its end what the page has for it (its versions, its views, how
// it is saved) and find (⌘F). Under it, what the page draws: `viewer`, a
// viewer of its own (viewers/) from edge to edge, which scrolls and zooms
// itself, else a page on the paper or the muted ground. Find marks its
// matches with the browser's highlights. On a phone what the page has
// stands on a line of its own under the tabs.

/** The highlights find draws, by their names in the canvas's styles. */
const MATCHES = "artifact-workspace-match";
const CURRENT = "artifact-workspace-match-current";

const styles = stylex.create({
  root: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    outline: "none",
  },
  bar: {
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: sizes.appShellBar,
    paddingBlockStart: `max(${space["2"]}, env(safe-area-inset-top))`,
    paddingBlockEnd: space["2"],
    paddingLeft: `max(${space["3"]}, env(safe-area-inset-left))`,
    paddingRight: `max(${space["3"]}, env(safe-area-inset-right))`,
    backgroundColor: colors.card,
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
  },
  // What changed in the file, in one quiet line under the bar.
  notice: {
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    backgroundColor: colors.card,
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The files, as tabs: they scroll sideways where there are many.
  tabs: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
  },
  tab: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    maxWidth: "16rem",
    minWidth: 0,
    height: sizes.controlSm,
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.accent,
    },
    cursor: "pointer",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${colors.ring}`,
    },
    outlineOffset: "-2px",
    transitionProperty: "background-color",
    transitionDuration: duration.mark,
    transitionTimingFunction: duration.ease,
  },
  tabShown: {
    backgroundColor: {
      default: colors.muted,
      ":hover": colors.muted,
    },
    color: colors.foreground,
    fontWeight: font.weightMedium,
  },
  // One file alone is no choice: its name.
  tabAlone: {
    maxWidth: "100%",
    backgroundColor: "transparent",
    cursor: "default",
  },
  mark: { display: "flex", flexShrink: 0 },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // On a phone a line of their own, under the tabs.
  tools: {
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    order: { default: 0, [media.maxSm]: 1 },
    width: { default: "auto", [media.maxSm]: "100%" },
    ":empty": { display: "none" },
  },
  words: {
    paddingInline: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  find: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    flexShrink: 1,
  },
  findField: { width: "14rem", minWidth: "6rem", flexShrink: 1 },
  canvas: {
    position: "relative",
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    overscrollBehavior: "contain",
    boxSizing: "border-box",
    backgroundColor: { default: colors.muted, [media.maxSm]: colors.card },
    outline: "none",
    "::highlight(artifact-workspace-match)": {
      backgroundColor: colors.warningSubtle,
      color: "inherit",
    },
    "::highlight(artifact-workspace-match-current)": {
      backgroundColor: `color-mix(in oklch, ${colors.warning} 40%, transparent)`,
      color: "inherit",
    },
  },
  viewer: {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
});

/** One of the files there are, as its tab shows it. */
export interface ArtifactTab {
  /** Which file it is: one tab each. */
  id: string;
  title: string;
  icon: ReactNode;
}

/**
 * Marks `ranges` as find's matches, `current` the one shown, and brings it
 * into view; clears them when find closes or the workspace goes.
 */
const useMarks = (ranges: readonly Range[], current: number): void => {
  useEffect(() => {
    const registry = highlights();
    const shown = ranges[current];
    if (registry !== undefined) {
      registry.set(MATCHES, new Highlight(...ranges));
      registry.set(
        CURRENT,
        shown === undefined ? new Highlight() : new Highlight(shown)
      );
    }
    shown?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    return () => {
      registry?.delete(MATCHES);
      registry?.delete(CURRENT);
    };
  }, [ranges, current]);
};

/** Find, in the bar's end: the words, which match of how many, the way between them, and close. */
const FindBar = ({
  value,
  count,
  current,
  field,
  onChange,
  onMove,
  onClose,
}: {
  value: string;
  count: number;
  current: number;
  field: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onMove: (direction: 1 | -1) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const shown = current + 1;
  let counted = "";
  if (value.trim() !== "") {
    counted = count === 0 ? t`No matches` : t`${shown} / ${count}`;
  }
  return (
    <div {...stylex.props(styles.find)}>
      <Input
        aria-label={t`Find in the file`}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onMove(event.shiftKey ? -1 : 1);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onValueChange={onChange}
        placeholder={t`Find in the file`}
        ref={field}
        size="sm"
        style={styles.findField}
        type="search"
        value={value}
      />
      <output aria-live="polite" {...stylex.props(styles.words)}>
        {counted}
      </output>
      <Button
        aria-label={t`Previous match`}
        disabled={count === 0}
        focusableWhenDisabled
        onClick={() => {
          onMove(-1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next match`}
        disabled={count === 0}
        focusableWhenDisabled
        onClick={() => {
          onMove(1);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
      <Button
        aria-label={t`Close find`}
        onClick={onClose}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/** The files there are, as tabs, the one shown brought into view. */
const TabStrip = ({
  tabs,
  shown,
  onTab,
}: {
  tabs: readonly ArtifactTab[];
  shown: string;
  onTab: (id: string) => void;
}) => {
  const { t } = useLingui();
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector(`[data-tab="${CSS.escape(shown)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown]);
  const [only] = tabs;
  return tabs.length === 1 && only !== undefined ? (
    <div {...stylex.props(styles.tabs)}>
      <span {...stylex.props(styles.tab, styles.tabShown, styles.tabAlone)}>
        <span {...stylex.props(styles.mark)}>{only.icon}</span>
        <span {...stylex.props(styles.name)}>{only.title}</span>
      </span>
    </div>
  ) : (
    <nav
      aria-label={t`Documents in this chat`}
      ref={strip}
      {...stylex.props(styles.tabs)}
    >
      {tabs.map(({ id, title, icon }) => (
        <button
          aria-current={id === shown ? "page" : undefined}
          data-tab={id}
          key={id}
          onClick={() => {
            onTab(id);
          }}
          title={title}
          type="button"
          {...stylex.props(styles.tab, id === shown && styles.tabShown)}
        >
          <span {...stylex.props(styles.mark)}>{icon}</span>
          <span {...stylex.props(styles.name)}>{title}</span>
        </button>
      ))}
    </nav>
  );
};

/** A file open as the whole window (see the file's head). */
export const ArtifactWorkspace = ({
  tabs,
  shown,
  onTab,
  backLabel,
  onClose,
  tools,
  actions,
  notice,
  searchable = false,
  viewer = false,
  children,
}: {
  /** The files there are, and the `id` of the one shown. */
  tabs: readonly ArtifactTab[];
  shown: string;
  onTab: (id: string) => void;
  /** Back's name: where it leads. */
  backLabel: string;
  onClose: () => void;
  /** What the page has for the file: its versions, its views. */
  tools?: ReactNode;
  /** How it is saved. */
  actions: ReactNode;
  /** One plain line about the file, under the bar. */
  notice?: string | undefined;
  /** Find in the canvas's words (⌘F). */
  searchable?: boolean;
  /** The canvas is a viewer, edge to edge, which scrolls and zooms itself. */
  viewer?: boolean;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [findAsked, setFindAsked] = useState(false);
  const [find, setFind] = useState("");
  const [current, setCurrent] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const findOpen = searchable && findAsked;
  useMarks(ranges, current);
  // The matches, found again whenever the words or what is drawn change
  // (another version, another view): watched while find is open.
  useEffect(() => {
    const where = findOpen ? canvas.current : null;
    const again = () => {
      setRanges(where === null ? [] : matchesIn(where, find));
      setCurrent(0);
    };
    again();
    const watcher = new MutationObserver((changes) => {
      // The viewer's own controls change as it zooms: the words stay.
      if (changes.some(({ target }) => !isAside(target))) {
        again();
      }
    });
    if (where !== null) {
      watcher.observe(where, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    return () => {
      watcher.disconnect();
    };
  }, [find, findOpen]);
  // Focus goes to find as it opens.
  useEffect(() => {
    if (findOpen) {
      field.current?.select();
    }
  }, [findOpen]);
  const openFind = () => {
    setFindAsked(true);
    field.current?.select();
  };
  const closeFind = () => {
    setFindAsked(false);
    setFind("");
    root.current?.focus({ preventScroll: true });
  };
  const moveMatch = (direction: 1 | -1) => {
    if (ranges.length > 0) {
      setCurrent(
        (before) => (before + direction + ranges.length) % ranges.length
      );
    }
  };
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (
      searchable &&
      !event.defaultPrevented &&
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      openFind();
    }
  };
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the key is the bar's own, also a control
    <div
      data-slot="artifact-workspace"
      onKeyDown={onKey}
      ref={root}
      tabIndex={-1}
      {...stylex.props(styles.root)}
    >
      <div>
        <div {...stylex.props(styles.bar)}>
          <Button
            aria-label={backLabel}
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ArrowLeftIcon} />
          </Button>
          <TabStrip onTab={onTab} shown={shown} tabs={tabs} />
          <div {...stylex.props(styles.tools)}>
            {findOpen ? (
              <FindBar
                count={ranges.length}
                current={current}
                field={field}
                onChange={setFind}
                onClose={closeFind}
                onMove={moveMatch}
                value={find}
              />
            ) : null}
            {tools}
          </div>
          {searchable && !findOpen ? (
            <Button
              aria-label={t`Find in the file`}
              onClick={openFind}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={SearchIcon} />
            </Button>
          ) : null}
          {actions}
        </div>
        {notice === undefined ? null : (
          <p {...stylex.props(styles.notice)}>{notice}</p>
        )}
      </div>
      <div
        ref={canvas}
        {...stylex.props(styles.canvas, viewer && styles.viewer)}
      >
        {children}
      </div>
    </div>
  );
};
