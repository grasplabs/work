import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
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
  ChevronUpIcon,
  DownloadIcon,
  ScanIcon,
  Icon,
  ListIcon,
  SearchIcon,
  PanelRightIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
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

import { formatPercent } from "../../format.ts";
import { highlights, matchesIn, zoomStep } from "./find.ts";
import type { Zoom } from "./find.ts";
import type { ArtifactHeading } from "./format.ts";

// A file open as the whole page, the Artifact workspace: what Brain ›
// Sources, Skills and Memories open a document, a skill or a memory in,
// from edge to edge of the App shell's card, as #2503's Artifact viewer
// stands in its shell (`grasplabs/ui`, artifact-viewer). One quiet bar,
// the page's own: Back, and the file as a tab (its mark, name, a quiet
// badge, its "…" and ×); at its end, the views it has, the outline, find,
// zoom, download, the page's own actions and its inspector. It keeps the
// room the shell lays over the card's top corners: the sidebar's button
// where the sidebar is folded away, the chat's at the end. Under it, on
// the canvas's ground, what the page draws (renderers.tsx, or a page's
// own editor), with the outline on its left and the inspector on its
// right, each only while open. Find marks its matches with the browser's
// highlights. The bar folds as it narrows (container queries on the
// workspace's own width): the zoom and download first, into a menu.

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
  zoomed: (zoom: number) => ({ zoom }),
  // At its own size, the canvas's drawing fills the canvas: a table's head stays in view.
  filled: { minHeight: "100%", display: "flex", flexDirection: "column" },
});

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
  /** The file's name, in its tab and as the workspace's name. */
  title: string;
  /** Its mark, before its name (a source's format, a skill's tile). */
  icon?: ReactNode;
  /** A quiet pill after its name ("v2", "Draft", "Only you"). */
  badge?: ReactNode;
  /** The tab's "…": what may be done to the file. */
  overflowMenu?: readonly DropdownMenuMoreItem[];
  /** Back's name: where it leads ("Back to sources"). */
  backLabel: string;
  /** Back, ×, and Escape outside a field: the workspace closes. */
  onClose: () => void;
  /** The views it has, and the one shown. */
  modes?: readonly ArtifactMode[];
  mode?: string;
  onModeChange?: (mode: string) => void;
  /** Its headings, for the outline: none, or one, offers no outline. */
  outline?: readonly ArtifactHeading[];
  /** Find in the canvas's words (⌘F, `/`). */
  searchable?: boolean;
  /** Zoom the canvas, 50% to 300%. */
  zoomable?: boolean;
  /** Saves the file. */
  onDownload?: () => void;
  /** The page's own actions, at the bar's end (Save, Share, Try in chat). */
  actions?: ReactNode;
  /** The inspector, on the right. */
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

/** The file as the bar's tab: its mark, name, badge, "…" and ×. */
const DocumentTab = ({
  title,
  icon,
  badge,
  overflowMenu,
  onClose,
}: Pick<
  ArtifactWorkspaceProps,
  "title" | "icon" | "badge" | "overflowMenu" | "onClose"
>) => {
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
      {overflowMenu === undefined || overflowMenu.length === 0 ? null : (
        <DropdownMenuMore
          aria-label={t`More, ${title}`}
          items={overflowMenu}
          size="icon-xs"
        />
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

/** The zoom, in the bar where the workspace is wide. */
const ZoomControls = ({ zoom, zoomIn, zoomOut, zoomToFit }: Zooming) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.wide)}>
      <span {...stylex.props(styles.rule)} />
      <Button
        aria-label={t`Zoom out`}
        onClick={zoomOut}
        size="icon-sm"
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
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ZoomInIcon} />
      </Button>
      <Button
        aria-label={t`Zoom to fit`}
        onClick={zoomToFit}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ScanIcon} />
      </Button>
    </span>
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

/**
 * A file open as the whole page (see the file's head): its bar, and under
 * it the canvas, between the outline and the inspector while they are open.
 */
export const ArtifactWorkspace = ({
  title,
  icon,
  badge,
  overflowMenu,
  backLabel,
  onClose,
  modes,
  mode,
  onModeChange,
  outline,
  searchable = false,
  zoomable = false,
  onDownload,
  actions,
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
  // What folds into the bar's menu where the workspace is narrow.
  const folded: DropdownMenuMoreItem[] = [
    ...(zoomable
      ? [
          { label: t`Zoom in`, icon: ZoomInIcon, onSelect: zooming.zoomIn },
          { label: t`Zoom out`, icon: ZoomOutIcon, onSelect: zooming.zoomOut },
          {
            label: t`Zoom to fit`,
            icon: ScanIcon,
            onSelect: zooming.zoomToFit,
          },
        ]
      : []),
    ...(onDownload === undefined
      ? []
      : [{ label: t`Download`, icon: DownloadIcon, onSelect: onDownload }]),
  ];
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
            overflowMenu={overflowMenu}
            title={title}
          />
        </div>
        <div {...stylex.props(styles.end)}>
          <ModeSwitch mode={mode} modes={modes} onModeChange={onModeChange} />
          {hasOutline ? (
            <Button
              aria-label={t`Outline`}
              aria-pressed={outlineOpen}
              onClick={() => {
                setOutlineOpen(!outlineOpen);
              }}
              size="icon-sm"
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
          {zoomable ? <ZoomControls {...zooming} /> : null}
          {onDownload === undefined ? null : (
            <span {...stylex.props(styles.wide)}>
              <Button
                aria-label={t`Download ${title}`}
                onClick={onDownload}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={DownloadIcon} />
              </Button>
            </span>
          )}
          {folded.length === 0 ? null : (
            <span {...stylex.props(styles.narrow)}>
              <DropdownMenuMore
                aria-label={t`More view options`}
                items={folded}
              />
            </span>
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
        {hasOutline && outlineOpen ? (
          <Outline active={heading} headings={headings} onJump={jump} />
        ) : null}
        <div ref={canvas} {...stylex.props(styles.canvas)}>
          <div
            {...stylex.props(
              styles.filled,
              zoom !== "fit" && styles.zoomed(zoom / 100)
            )}
          >
            {children}
          </div>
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
