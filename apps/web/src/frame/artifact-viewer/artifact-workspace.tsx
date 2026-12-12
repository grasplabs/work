import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuMore,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { Input } from "@grasp-os/ui/components/input";
import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  PlusIcon,
  ChevronUpIcon,
  ScanIcon,
  Icon,
  InfoIcon,
  ListIcon,
  SearchIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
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
import { Fragment, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { formatPercent } from "../../format.ts";
import { highlights, matchesIn, zoomStep } from "./find.ts";
import type { Zoom } from "./find.ts";
import type { ArtifactHeading } from "./format.ts";
import { workspaceTabMarker } from "./workspace-tab.stylex.ts";
import { useWorkspaceTab, useWorkspaceTabs } from "./workspace-tabs.ts";
import type { WorkspaceTabKind } from "./workspace-tabs.ts";

// A file open as the whole window, the Artifact workspace: what Brain ›
// Sources, Skills and Memories open a document, a skill or a memory in,
// from edge to edge of the App shell's card, the app's sidebar folded away
// while it is (workspace-tabs.ts), as #2503's Artifact viewer stands in its
// shell (`grasplabs/ui`, artifact-viewer). One quiet bar of the shell's
// height, the page's own: the sidebar's button where the sidebar is folded
// away, Back (to the shelf the file came from, its tabs kept), then the
// files open as tabs (workspace-tabs.ts), each its mark and its name, the
// one shown a calm pill, a × on the others as the pointer is over them, a
// hairline between them; and `+` for a new file where the page offers one
// (New document, Import file…). At its end, the views it has, the outline,
// the page's own one or two actions (Save while it has changes), Export ▾
// (export-menu.tsx), Share (share-popover.tsx), and one "…" holding the
// rest: what may be done to the file, and Details (the inspector). Every
// icon button is the bar's smallest (`icon-xs`). Under the bar, docked
// flush, the page's ribbon while its document is written in place
// (document-editor/ribbon.tsx). Find is the ⌘F key, a button only where a
// page asks for it; zoom only where a page asks (a PDF, slides, a wide
// table). It keeps the room the shell lays over the card's top corners:
// the chat's button at the end. Under it, what the page draws
// (renderers.tsx, or a page's own editor): a `document` is paper from edge
// to edge, its column centred; a `canvas` is the muted ground fixed-size
// pages stand on; a viewer of its own fills it edge to edge. The outline
// opens on its left and the inspector on its right, each only while open.
// Find marks its matches with the browser's highlights. Narrow, the zoom
// folds into the "…" too (container queries on its own width).

/** Narrower than this, the quiet controls fold into the menu and the side panes lie over the canvas. */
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
    outline: "none",
  },
  // The ground under the bar: paper for a document, muted for a canvas.
  paper: { backgroundColor: colors.card },
  ground: { backgroundColor: colors.muted },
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
  // The bar, and the ribbon docked flush under it.
  head: { display: "flex", flexDirection: "column", minWidth: 0 },
  // Why the file opens as it does, in one quiet line under the bar.
  notice: {
    margin: 0,
    boxSizing: "border-box",
    paddingBlock: space["2"],
    paddingInline: sizes.appShellPageInline,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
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
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [media.maxSm]: colors.foreground,
    },
  },
  // Aligned to the exact X-line of SidebarTrigger: its empty rim hangs out
  // past appShellPageInline so the leading icon's ink starts right on the
  // page's margin, whether SidebarTrigger or Back stands first.
  start: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
    marginInlineStart: `calc((${sizes.sidebarIcon} - ${sizes.sidebarIconButton}) / 2)`,
  },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  // The files open, as tabs: they scroll sideways where there are many.
  tabs: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    flexShrink: 1,
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
  },
  // One tab: its name and mark, then its × (shown as the pointer is over it).
  tab: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    maxWidth: "15rem",
    minWidth: 0,
    height: sizes.controlSm,
    paddingInlineEnd: space["1"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.accent,
    },
    transitionProperty: "background-color",
    transitionDuration: duration.mark,
    transitionTimingFunction: duration.ease,
  },
  // The tab shown: a calm pill.
  tabShown: {
    backgroundColor: {
      default: colors.muted,
      ":hover": colors.muted,
      [media.forcedColors]: "Highlight",
    },
  },
  tabButton: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    height: "100%",
    paddingInlineStart: space["2"],
    paddingInlineEnd: space["1"],
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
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
  },
  tabButtonShown: { color: colors.foreground, fontWeight: font.weightMedium },
  // The × of a tab not shown waits for the pointer, or focus.
  tabClose: {
    display: "flex",
    flexShrink: 0,
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        [stylex.when.ancestor(":hover", workspaceTabMarker)]: 1,
        ":focus-within": 1,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: duration.mark,
    transitionTimingFunction: duration.ease,
  },
  tabCloseShown: { opacity: 1 },
  // A whisper between two tabs, neither shown.
  whisper: {
    flexShrink: 0,
    width: sizes.hairline,
    height: space["4"],
    backgroundColor: colors.border,
  },
  mark: { display: "flex", flexShrink: 0, alignItems: "center" },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  badge: { display: "flex", flexShrink: 0 },
  rule: {
    width: sizes.hairline,
    height: space["5"],
    marginInline: space["1"],
    backgroundColor: colors.border,
    flexShrink: 0,
  },
  wide: {
    display: { default: "flex", [NARROW]: "none" },
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  narrow: { display: { default: "none", [NARROW]: "flex" }, flexShrink: 0 },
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
  // Under the bar: the outline, the canvas and the inspector, side by side.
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
  outline: {
    width: "16rem",
    maxWidth: "80%",
    insetInlineStart: { default: null, [NARROW]: 0 },
    borderInlineEndWidth: sizes.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  inspector: {
    width: "20rem",
    maxWidth: "90%",
    insetInlineEnd: { default: null, [NARROW]: 0 },
    borderInlineStartWidth: sizes.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  paneTitle: {
    margin: 0,
    marginBlockEnd: space["3"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  headings: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A heading's indent by its level, in the outline.
  level: (level: number) => ({
    paddingInlineStart: `calc(${space["3"]} * ${Math.max(0, level - 1)})`,
  }),
  // What the page draws, scrolling: a document's paper from edge to edge
  // (its column brings its own room), or a canvas with room round it.
  canvas: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    boxSizing: "border-box",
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
  canvasRoom: { padding: { default: space["6"], [NARROW]: space["3"] } },
  zoomed: (zoom: number) => ({ zoom }),
  // At its own size, the canvas's drawing fills the canvas: a table's head stays in view.
  filled: { minHeight: "100%", display: "flex", flexDirection: "column" },
  // A viewer of its own (a PDF, a workbook, slides, a picture) fills the
  // canvas edge to edge, and scrolls and zooms itself.
  viewer: { overflow: "hidden", padding: 0 },
  viewing: {
    position: "relative",
    height: "100%",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
});

/** Each surface's ground: a document's paper, a canvas's muted ground. */
const grounds = { document: styles.paper, canvas: styles.ground } as const;

/** Each surface's room round what is drawn: a document's column brings its own. */
const rooms = { document: null, canvas: styles.canvasRoom } as const;

/** The canvas on `surface`: a viewer's edge to edge. */
const canvasProps = (surface: keyof typeof rooms, viewer: boolean) =>
  stylex.props(styles.canvas, rooms[surface], viewer && styles.viewer);

/** What the canvas holds, at `zoom`: a viewer filling it. */
const filledProps = (viewer: boolean, zoom: Zoom) =>
  stylex.props(
    styles.filled,
    viewer && styles.viewing,
    zoom !== "fit" && styles.zoomed(zoom / 100)
  );

/** One of the views a file has (Preview and Source, Table and Raw, Preview and Edit). */
export interface ArtifactMode {
  value: string;
  label: string;
}

/** The inspector on the workspace's right: its name, whether it is open, and what it holds. */
export interface ArtifactInspector {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: ReactNode;
}

/** Every prop an ArtifactWorkspace takes. */
export interface ArtifactWorkspaceProps {
  /** The file's name, on its tab and as the workspace's name. */
  title: string;
  /** Its mark, before its name (a source's format, a skill's tile). */
  icon?: ReactNode;
  /** A quiet pill after its tabs ("v2", "Draft", "Only you"). */
  badge?: ReactNode;
  /**
   * Which file it is, for its tab among the files open (workspace-tabs.ts):
   * one tab per `id`. Left out, it shows as its one tab.
   */
  tab?: { id: string; kind: WorkspaceTabKind };
  /** `+` in the bar: the new files the page offers (New document, Import file…). */
  newMenu?: readonly DropdownMenuMoreItem[];
  /** The "…": what may be done to the file, before Details. */
  overflowMenu?: readonly DropdownMenuMoreItem[];
  /** Back's name: where it leads ("Back to sources"). */
  backLabel: string;
  /** Back, and Escape outside a field: the workspace closes onto its shelf, its tabs kept. */
  onClose: () => void;
  /**
   * `document`: paper from edge to edge, for prose, notes and skills.
   * `canvas`: the muted ground fixed-size pages stand on (a PDF, slides,
   * a wide table).
   * @default "document"
   */
  surface?: "document" | "canvas";
  /** The views it has, and the one shown. */
  modes?: readonly ArtifactMode[];
  mode?: string;
  onModeChange?: (mode: string) => void;
  /** Its headings, for the outline: none, or one, offers no outline. */
  outline?: readonly ArtifactHeading[];
  /** Find in the canvas's words (⌘F, `/`). */
  searchable?: boolean;
  /** A find button in the bar too, besides its keys. @default false */
  showFindButton?: boolean;
  /** Zoom the canvas, 50% to 300%: for a PDF, slides or a wide table only. @default false */
  zoomable?: boolean;
  /**
   * The canvas is a viewer of the page's own, edge to edge, which scrolls,
   * zooms and finds in itself (viewers/: a PDF, a workbook, slides, a
   * picture): left with `zoomable` off, so the workspace's own zoom stays
   * out of it. @default false
   */
  viewer?: boolean;
  /** The page's own one or two actions, at the bar's end (Saved, Save, Try in chat). */
  actions?: ReactNode;
  /** Docked flush under the bar: the document's ribbon while it is written in place. */
  ribbon?: ReactNode;
  /**
   * Why the file opens as it does, in one plain line under the bar: read
   * only (kept in sync from elsewhere, a kind Grasp can't write), or only
   * its text kept.
   */
  notice?: ReactNode;
  /** Export ▾ (export-menu.tsx). */
  exportMenu?: ReactNode;
  /** Share (share-popover.tsx). */
  share?: ReactNode;
  /** The inspector, on the right, opened from the "…" (Details). */
  inspector?: ArtifactInspector;
  /** The canvas: a renderer (renderers.tsx) or the page's own editor. */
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
        size="icon-xs"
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

/** The outline: the file's headings, each a jump to where it is drawn. */
const Outline = ({
  headings,
  active,
  onJump,
}: {
  headings: readonly ArtifactHeading[];
  active: number | undefined;
  onJump: (index: number) => void;
}) => {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Outline`} {...stylex.props(styles.pane, styles.outline)}>
      <p {...stylex.props(styles.paneTitle)}>{t`Outline`}</p>
      <ul {...stylex.props(styles.headings)}>
        {headings.map((heading) => (
          <li
            key={heading.index}
            {...stylex.props(styles.level(heading.level))}
          >
            <Button
              aria-current={heading.index === active ? "location" : undefined}
              onClick={() => {
                onJump(heading.index);
              }}
              size="sm"
              variant="ghost"
            >
              {heading.text}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
};

/** The file this workspace shows, as its own tab. */
interface OwnTab {
  id: string;
  title: string;
  icon?: ReactNode;
}

/** One tab: its mark and name, which go to it; its × where tabs are kept. */
const TabItem = ({
  tab,
  shown,
  onGo,
  onClose,
}: {
  tab: OwnTab;
  shown: boolean;
  onGo: () => void;
  /** Closes it: none where tabs aren't kept. */
  onClose: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const { title } = tab;
  return (
    // A middle click closes it, as a browser's tab.
    <span
      data-shown={shown || undefined}
      data-slot="artifact-workspace-tab"
      onAuxClick={(event) => {
        if (event.button === 1 && onClose !== undefined) {
          event.preventDefault();
          onClose();
        }
      }}
      {...stylex.props(
        styles.tab,
        shown && styles.tabShown,
        workspaceTabMarker
      )}
    >
      <button
        aria-current={shown ? "page" : undefined}
        onClick={onGo}
        title={title}
        type="button"
        {...stylex.props(styles.tabButton, shown && styles.tabButtonShown)}
      >
        {tab.icon === undefined ? null : (
          <span {...stylex.props(styles.mark)}>{tab.icon}</span>
        )}
        <span {...stylex.props(styles.name)}>{title}</span>
      </button>
      {onClose === undefined ? null : (
        <span {...stylex.props(styles.tabClose, shown && styles.tabCloseShown)}>
          <Button
            aria-label={t`Close ${title}`}
            onClick={onClose}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </span>
      )}
    </span>
  );
};

/**
 * The files open, as tabs (workspace-tabs.ts): this workspace's own the one
 * shown, and the others kept open beside it; its own alone where no tabs
 * are kept.
 */
const TabStrip = ({ own }: { own: OwnTab }) => {
  const { t } = useLingui();
  const tabs = useWorkspaceTabs();
  const kept: readonly OwnTab[] = tabs?.tabs ?? [];
  // Its own, drawn as it is now, in its place, or at the end until it is kept.
  const shown = kept.some((each) => each.id === own.id)
    ? kept.map((each) => (each.id === own.id ? own : each))
    : [...kept, own];
  return (
    <nav aria-label={t`Open files`} {...stylex.props(styles.tabs)}>
      {shown.map((tab, index) => {
        const isOwn = tab.id === own.id;
        const before = shown[index - 1];
        const whisper = before !== undefined && !isOwn && before.id !== own.id;
        return (
          <Fragment key={tab.id}>
            {whisper ? (
              <span aria-hidden="true" {...stylex.props(styles.whisper)} />
            ) : null}
            <TabItem
              onClose={
                tabs === null
                  ? undefined
                  : () => {
                      tabs.close(tab.id);
                    }
              }
              onGo={() => {
                tabs?.activate(tab.id);
              }}
              shown={isOwn}
              tab={tab}
            />
          </Fragment>
        );
      })}
    </nav>
  );
};

/** `+`: the new files the page offers, where it offers any. */
const NewMenu = ({
  items,
}: {
  items: readonly DropdownMenuMoreItem[] | undefined;
}) => {
  const { t } = useLingui();
  if (items === undefined || items.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={t`New`} size="icon-xs" variant="ghost">
          <Icon icon={PlusIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {items.map((item) => (
          <DropdownMenuItem
            disabled={item.disabled}
            icon={item.icon}
            key={item.label}
            onSelect={() => {
              item.onSelect?.();
            }}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * The bar's start: the sidebar's button where it is folded away, Back,
 * the files open as tabs (this workspace's own kept among them), `+`, and
 * the file's badge.
 */
const BarStart = ({
  title,
  icon,
  badge,
  tab,
  newMenu,
  backLabel,
  onClose,
}: Pick<
  ArtifactWorkspaceProps,
  "title" | "icon" | "badge" | "tab" | "newMenu" | "backLabel" | "onClose"
>) => {
  useWorkspaceTab(tab === undefined ? undefined : { ...tab, title, icon });
  return (
    <div {...stylex.props(styles.start)}>
      <SidebarTrigger style={styles.trigger} />
      <Button
        aria-label={backLabel}
        onClick={onClose}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ArrowLeftIcon} />
      </Button>
      <TabStrip
        own={{
          id: tab?.id ?? "artifact-workspace",
          title,
          ...(icon === undefined ? {} : { icon }),
        }}
      />
      <NewMenu items={newMenu} />
      {badge === undefined ? null : (
        <span {...stylex.props(styles.badge)}>{badge}</span>
      )}
    </div>
  );
};

/** The views a file has, the one shown pressed: none for a file of one view. */
const ModeSwitch = ({
  modes,
  mode,
  onModeChange,
}: Pick<ArtifactWorkspaceProps, "modes" | "mode" | "onModeChange">) => {
  const { t } = useLingui();
  if (modes === undefined || modes.length < 2) {
    return null;
  }
  return (
    <ToggleGroup
      aria-label={t`View`}
      onValueChange={(chosen: unknown[]) => {
        const [next] = chosen;
        const found = modes.find((each) => each.value === next);
        if (found !== undefined) {
          onModeChange?.(found.value);
        }
      }}
      value={mode === undefined ? [] : [mode]}
    >
      {modes.map((each) => (
        <ToggleGroupItem key={each.value} value={each.value}>
          {each.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** What zooms the canvas: out, the zoom in words, in, and back to fit. */
interface Zooming {
  zoom: Zoom;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomToFit: () => void;
}

/** Find's button, where a page asks for one besides ⌘F. */
const FindButton = ({ onOpen }: { onOpen: () => void }) => {
  const { t } = useLingui();
  return (
    <Button
      aria-label={t`Find in the file`}
      onClick={onOpen}
      size="icon-xs"
      variant="ghost"
    >
      <Icon icon={SearchIcon} />
    </Button>
  );
};

/** The zoom: in the bar where the workspace is wide, folded into a menu of its own where narrow. */
const ZoomControls = ({ zoom, zoomIn, zoomOut, zoomToFit }: Zooming) => {
  const { t } = useLingui();
  return (
    <>
      <span {...stylex.props(styles.narrow)}>
        <DropdownMenuMore
          aria-label={t`Zoom`}
          items={[
            { label: t`Zoom in`, icon: ZoomInIcon, onSelect: zoomIn },
            { label: t`Zoom out`, icon: ZoomOutIcon, onSelect: zoomOut },
            { label: t`Zoom to fit`, icon: ScanIcon, onSelect: zoomToFit },
          ]}
          size="icon-xs"
        />
      </span>
      <span {...stylex.props(styles.wide)}>
        <span {...stylex.props(styles.rule)} />
        <Button
          aria-label={t`Zoom out`}
          onClick={zoomOut}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={ZoomOutIcon} />
        </Button>
        <output aria-live="polite" {...stylex.props(styles.words)}>
          {zoom === "fit" ? t`Fit` : formatPercent(zoom / 100)}
        </output>
        <Button
          aria-label={t`Zoom in`}
          onClick={zoomIn}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={ZoomInIcon} />
        </Button>
        <Button
          aria-label={t`Zoom to fit`}
          onClick={zoomToFit}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={ScanIcon} />
        </Button>
      </span>
    </>
  );
};

/** The workspace's keys, by what it offers: each also a control in the bar. */
const keysOf = ({
  onClose,
  openFind,
  zooming,
  stepHeading,
}: {
  onClose: () => void;
  /** Find, when it is offered. */
  openFind: (() => void) | undefined;
  /** The zoom, when it is offered. */
  zooming: Zooming | undefined;
  /** The outline's next or previous heading, when there is an outline. */
  stepHeading: ((direction: 1 | -1) => void) | undefined;
}): Record<string, () => void> => ({
  Escape: onClose,
  ...(openFind === undefined ? {} : { "/": openFind }),
  ...(zooming === undefined
    ? {}
    : {
        "=": zooming.zoomIn,
        "+": zooming.zoomIn,
        "-": zooming.zoomOut,
        "0": zooming.zoomToFit,
      }),
  ...(stepHeading === undefined
    ? {}
    : {
        j: () => {
          stepHeading(1);
        },
        k: () => {
          stepHeading(-1);
        },
      }),
});

/** The one "…": what may be done to the file, then Details. */
const moreOf = ({
  overflowMenu,
  inspector,
}: Pick<
  ArtifactWorkspaceProps,
  "overflowMenu" | "inspector"
>): DropdownMenuMoreItem[] => [
  ...(overflowMenu ?? []),
  ...(inspector === undefined
    ? []
    : [
        {
          label: inspector.label,
          icon: InfoIcon,
          onSelect: () => {
            inspector.onOpenChange(!inspector.open);
          },
        },
      ]),
];

/**
 * A file open as the whole page (see the file's head): its bar, and under
 * it the canvas, between the outline and the inspector while they are open.
 */
export const ArtifactWorkspace = ({
  title,
  icon,
  badge,
  tab,
  newMenu,
  overflowMenu,
  backLabel,
  onClose,
  surface = "document",
  modes,
  mode,
  onModeChange,
  outline,
  searchable = false,
  showFindButton = false,
  zoomable = false,
  viewer = false,
  actions,
  ribbon,
  notice,
  exportMenu,
  share,
  inspector,
  children,
}: ArtifactWorkspaceProps) => {
  const { t } = useLingui();
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState("");
  const [current, setCurrent] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [heading, setHeading] = useState<number>();
  const field = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const headings = outline ?? [];
  const hasOutline = headings.length > 1;
  useMarks(ranges, current);
  // The matches, found again whenever the words or what is drawn change
  // (a version read, another view): watched while find is open.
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
  const zooming: Zooming = {
    zoom,
    zoomIn: () => {
      setZoom(zoomStep(zoom, 1));
    },
    zoomOut: () => {
      setZoom(zoomStep(zoom, -1));
    },
    zoomToFit: () => {
      setZoom("fit");
    },
  };
  /** Brings the heading at `index` of the canvas's headings into view. */
  const jump = (index: number) => {
    setHeading(index);
    const drawn = canvas.current?.querySelectorAll("h1, h2, h3, h4, h5, h6");
    drawn?.[index]?.scrollIntoView({ block: "start" });
  };
  const stepHeading = (direction: 1 | -1) => {
    const last = headings.length - 1;
    const from = heading ?? (direction > 0 ? -1 : headings.length);
    jump(Math.min(last, Math.max(0, from + direction)));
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
    const keys = keysOf({
      onClose,
      openFind: searchable ? openFind : undefined,
      zooming: zoomable ? zooming : undefined,
      stepHeading: hasOutline ? stepHeading : undefined,
    });
    const action = keys[event.key];
    if (action !== undefined) {
      event.preventDefault();
      action();
    }
  };
  const more = moreOf({
    overflowMenu,
    inspector,
  });
  return (
    // The workspace takes the keys while focus is in it: a section, named by its file.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys are the bar's own, each also a control
    <section
      aria-label={title}
      data-slot="artifact-workspace"
      onKeyDown={onKey}
      ref={root}
      tabIndex={-1}
      {...stylex.props(styles.root, grounds[surface])}
    >
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.bar)}>
          <BarStart
            backLabel={backLabel}
            badge={badge}
            icon={icon}
            newMenu={newMenu}
            onClose={onClose}
            tab={tab}
            title={title}
          />
          <div {...stylex.props(styles.end)}>
            <ModeSwitch mode={mode} modes={modes} onModeChange={onModeChange} />
            {hasOutline ? (
              <Button
                aria-label={t`Outline`}
                aria-pressed={outlineOpen}
                onClick={() => {
                  setOutlineOpen(!outlineOpen);
                }}
                size="icon-xs"
                variant="ghost"
              >
                <Icon icon={ListIcon} />
              </Button>
            ) : null}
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
            {searchable && showFindButton && !findOpen ? (
              <FindButton onOpen={openFind} />
            ) : null}
            {zoomable ? <ZoomControls {...zooming} /> : null}
            {actions}
            {exportMenu}
            {share}
            {more.length === 0 ? null : (
              <DropdownMenuMore
                aria-label={t`More, ${title}`}
                items={more}
                size="icon-xs"
              />
            )}
          </div>
        </div>
        {ribbon}
        {notice === undefined ? null : (
          <p role="note" {...stylex.props(styles.notice)}>
            {notice}
          </p>
        )}
      </div>
      <div {...stylex.props(styles.body)}>
        {hasOutline && outlineOpen ? (
          <Outline active={heading} headings={headings} onJump={jump} />
        ) : null}
        <div ref={canvas} {...canvasProps(surface, viewer)}>
          <div {...filledProps(viewer, zoom)}>{children}</div>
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
