import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  Icon,
  SearchIcon,
  PanelRightIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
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

import { highlights, matchesIn } from "./find.ts";

// A file open as the whole page, the Artifact workspace: what Brain ›
// Memories opens a memory document in, from edge to edge of the App
// shell's card, as #2503's Artifact viewer stands in its shell
// (`grasplabs/ui`, artifact-viewer). One quiet bar, the page's own: Back,
// and the file as a tab (its mark, name, a quiet badge and ×); at its end,
// find, download, the page's own actions and its inspector. It keeps the
// room the shell lays over the card's top corners: the sidebar's button
// where the sidebar is folded away, the chat's at the end. Under it, on
// the canvas's ground, what the page draws, with the inspector on its
// right while open. Find marks its matches with the browser's highlights.

/** Narrower than this, the inspector lies over the canvas. */
const NARROW = "@container artifact-workspace (width < 48rem)";

/** The highlights find draws, by their names in the canvas's styles. */
const MATCHES = "artifact-workspace-match";
const CURRENT = "artifact-workspace-match-current";

const styles = stylex.create({
  root: {
    containerType: "inline-size",
    containerName: "artifact-workspace",
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: colors.muted,
    outline: "none",
  },
  // The page's bar, as the App shell's: its height, the card's ground, a
  // hairline at its foot; room at its end for the chat's button.
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    height: sizes.appShellBar,
    paddingInlineStart: sizes.appShellPageInline,
    paddingInlineEnd: `calc(${sizes.appShellPageInline} + ${appShellVars.barEndRoom})`,
    backgroundColor: colors.card,
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
  },
  // The sidebar's button, as the App shell's bar shows it: on a narrow
  // window, or while the sidebar is folded away.
  trigger: {
    display: {
      default: "none",
      [media.maxLg]: "flex",
      [stylex.when.ancestor(
        ':has([data-slot="sidebar"][data-state="collapsed"])',
        sidebarWrapperMarker
      )]: "flex",
    },
    flexShrink: 0,
    marginInlineEnd: space["1"],
  },
  start: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
  },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  // The file as a tab: its mark, name, badge, "…" and ×.
  tab: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    maxWidth: "32rem",
    height: sizes.controlSm,
    paddingInlineStart: space["2"],
    paddingInlineEnd: space["1"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    borderWidth: sizes.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
  },
  mark: { display: "flex", flexShrink: 0, alignItems: "center" },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  badge: { display: "flex", flexShrink: 0 },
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
  // Under the bar: the canvas and the inspector, side by side.
  body: {
    position: "relative",
    display: "flex",
    minWidth: 0,
    minHeight: 0,
  },
  // A side pane: beside the canvas, or over it where the workspace is narrow.
  pane: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    padding: space["4"],
    backgroundColor: colors.card,
    position: { default: "relative", [NARROW]: "absolute" },
    insetBlock: { default: null, [NARROW]: 0 },
    zIndex: { default: null, [NARROW]: 1 },
    boxShadow: { default: null, [NARROW]: sizes.borderStrong },
  },
  inspector: {
    width: "20rem",
    maxWidth: "90%",
    insetInlineEnd: { default: null, [NARROW]: 0 },
    borderInlineStartWidth: sizes.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // The canvas: what the page draws, on the workspace's ground, scrolling.
  canvas: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    boxSizing: "border-box",
    padding: { default: space["6"], [NARROW]: space["3"] },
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
  // The canvas's drawing fills the canvas.
  filled: { minHeight: "100%", display: "flex", flexDirection: "column" },
});

/** The inspector on the workspace's right: its name, whether it is open, and what it holds. */
export interface ArtifactInspector {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: ReactNode;
}

/** Every prop an ArtifactWorkspace takes. */
export interface ArtifactWorkspaceProps {
  /** The file's name, in its tab and as the workspace's name. */
  title: string;
  /** Its mark, before its name (a source's format, a skill's tile). */
  icon?: ReactNode;
  /** A quiet pill after its name ("v2", "Draft", "Only you"). */
  badge?: ReactNode;
  /** Back's name: where it leads ("Back to sources"). */
  backLabel: string;
  /** Back, ×, and Escape outside a field: the workspace closes. */
  onClose: () => void;
  /** Find in the canvas's words (⌘F, `/`). */
  searchable?: boolean;
  /** Saves the file. */
  onDownload?: () => void;
  /** The page's own actions, at the bar's end (Save, Share, Try in chat). */
  actions?: ReactNode;
  /** The inspector, on the right. */
  inspector?: ArtifactInspector;
  /** The canvas: what the page draws. */
  children: ReactNode;
}

/** Whether a key press was typed into a field, where it is the field's. */
const typing = (target: EventTarget): boolean =>
  target instanceof HTMLElement &&
  target.closest("input, textarea, select, [contenteditable=true]") !== null;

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
        onClick={() => {
          onMove(-1);
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next match`}
        disabled={count === 0}
        onClick={() => {
          onMove(1);
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
      <Button
        aria-label={t`Close find`}
        onClick={onClose}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/** The file as the bar's tab: its mark, name, badge and ×. */
const DocumentTab = ({
  title,
  icon,
  badge,
  onClose,
}: Pick<ArtifactWorkspaceProps, "title" | "icon" | "badge" | "onClose">) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.tab)}>
      {icon === undefined ? null : (
        <span {...stylex.props(styles.mark)}>{icon}</span>
      )}
      <span title={title} {...stylex.props(styles.name)}>
        {title}
      </span>
      {badge === undefined ? null : (
        <span {...stylex.props(styles.badge)}>{badge}</span>
      )}
      <Button
        aria-label={t`Close ${title}`}
        onClick={onClose}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/**
 * A file open as the whole page (see the file's head): its bar, and under
 * it the canvas, beside the inspector while it is open.
 */
export const ArtifactWorkspace = ({
  title,
  icon,
  badge,
  backLabel,
  onClose,
  searchable = false,
  onDownload,
  actions,
  inspector,
  children,
}: ArtifactWorkspaceProps) => {
  const { t } = useLingui();
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState("");
  const [current, setCurrent] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  useMarks(ranges, current);
  // The matches, found again whenever the words or what is drawn change
  // (another page of it read): watched while find is open.
  useEffect(() => {
    const where = findOpen ? canvas.current : null;
    const again = () => {
      setRanges(where === null ? [] : matchesIn(where, find));
      setCurrent(0);
    };
    again();
    const watcher = new MutationObserver(again);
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
  // The workspace takes the keys as it opens, so Escape and find work at once.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  const openFind = () => {
    setFindOpen(true);
    field.current?.select();
  };
  const closeFind = () => {
    setFindOpen(false);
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
    // Keys pressed in a menu or dialog the workspace opened (drawn
    // elsewhere in the document) are theirs.
    if (
      event.defaultPrevented ||
      !(event.target instanceof Node) ||
      root.current?.contains(event.target) !== true
    ) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (searchable && mod && event.key.toLowerCase() === "f") {
      event.preventDefault();
      openFind();
      return;
    }
    if (typing(event.target) || mod || event.altKey) {
      return;
    }
    // Each key is also a control in the bar.
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
    if (searchable && event.key === "/") {
      event.preventDefault();
      openFind();
    }
  };
  return (
    // The workspace takes the keys while focus is in it: a section, named by its file.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys are the bar's own, each also a control
    <section
      aria-label={title}
      data-slot="artifact-workspace"
      onKeyDown={onKey}
      ref={root}
      tabIndex={-1}
      {...stylex.props(styles.root)}
    >
      <div {...stylex.props(styles.bar)}>
        <div {...stylex.props(styles.start)}>
          <SidebarTrigger style={styles.trigger} />
          <Button
            aria-label={backLabel}
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ArrowLeftIcon} />
          </Button>
          <DocumentTab
            badge={badge}
            icon={icon}
            onClose={onClose}
            title={title}
          />
        </div>
        <div {...stylex.props(styles.end)}>
          {searchable && findOpen ? (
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
          {onDownload === undefined ? null : (
            <Button
              aria-label={t`Download ${title}`}
              onClick={onDownload}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={DownloadIcon} />
            </Button>
          )}
          {actions}
          {inspector === undefined ? null : (
            <Button
              aria-label={inspector.label}
              aria-pressed={inspector.open}
              onClick={() => {
                inspector.onOpenChange(!inspector.open);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={PanelRightIcon} />
            </Button>
          )}
        </div>
      </div>
      <div {...stylex.props(styles.body)}>
        <div ref={canvas} {...stylex.props(styles.canvas)}>
          <div {...stylex.props(styles.filled)}>{children}</div>
        </div>
        {inspector?.open === true ? (
          <aside
            aria-label={inspector.label}
            {...stylex.props(styles.pane, styles.inspector)}
          >
            {inspector.content}
          </aside>
        ) : null}
      </div>
    </section>
  );
};
