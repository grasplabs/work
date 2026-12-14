import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppFiles, ViewedApp } from "@grasp-os/shared/apps";
import type { Draft } from "@grasp-os/shared/drafts";
import { Button } from "@grasp-os/ui/components/button";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CodeIcon,
  DownloadIcon,
  Icon,
  Minimize2Icon,
  SearchIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  edgeFade,
  focusRingInset,
  listStyles,
  scrollbarHidden,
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
import { saveFile } from "@grasp-os/ui/lib/utils";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { renderElement } from "@ui-sdk/react/primitive";
import {
  Tree as TreePrimitive,
  TreeGroup as GroupPrimitive,
  TreeItem as ItemPrimitive,
  TreeItemIndicator as IndicatorPrimitive,
  TreeItemLabel as LabelPrimitive,
} from "@ui-sdk/react/tree";
import type { TreeItemData } from "@ui-sdk/react/tree";
import { useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { hasChanges } from "../drafts/use-draft.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { extensionOf, fileMarkOf } from "./file-icon.ts";
import { useHeldCoreRead } from "./use-core-read.ts";

// An App's code in its workspace, for its builders (app-workspace.tsx's
// Code view), as a read-only full-bleed split-pane editor: a compact
// searchable file tree on the left and open file tabs over Damsko's
// CodeBlockContent on the right. While the App's draft changes it, that is
// the draft's files as they are now, read again at each of its writes;
// otherwise the live version's. Everything is read with core's own reads
// for builders (`drafts.files`, `versions.files`), which refuse anyone else.
//
// What Grasp generates among an App's files (`server/_generated/`), which
// no one edits and every save writes again, isn't shown, as Convex's
// dashboard leaves out `convex/_generated/`: the builder's editor reads it.

/** A folder of the tree: the folders and files in it, by name. */
interface Folder {
  folders: Map<string, Folder>;
  files: { name: string; path: string }[];
}

/** One entry of the file tree: a folder (`children` defined) or a file. */
interface CodeTreeNode {
  value: string;
  label: string;
  path: string;
  children?: CodeTreeNode[];
}

/** The tree of `paths`. */
const treeOf = (paths: readonly string[]): Folder => {
  const root: Folder = { folders: new Map(), files: [] };
  for (const path of paths) {
    const parts = path.split("/");
    const name = parts.pop() ?? path;
    let folder = root;
    for (const part of parts) {
      let inner = folder.folders.get(part);
      if (inner === undefined) {
        inner = { folders: new Map(), files: [] };
        folder.folders.set(part, inner);
      }
      folder = inner;
    }
    folder.files.push({ name, path });
  }
  return root;
};

const byName = (a: string, b: string): number => a.localeCompare(b);

const HOVER = media.hover;
const COARSE = media.pointerCoarse;
const FORCED = media.forcedColors;

// Sidebar and header measures for the split-pane code viewer: 250px wide
// sidebar on desktop, 40px top bar, 22px aligned file-kind mark slot,
// 20px tab close target with 12px icon, 14px folder chevron.
const TREE_WIDE = "15.625rem";
const TREE_TALL = "14rem";
const BAR_HEIGHT = "2.5rem";
const MARK_WIDTH = "1.375rem";
const MARK_SIZE = "0.59375rem";
const CLOSE_SIZE = "1.25rem";
const CLOSE_ICON = "0.75rem";
const TAB_MAX_WIDTH = "16rem";
const TREE_CHEVRON = "0.875rem";

const styles = stylex.create({
  fill: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // Centered empty or loading state when no split-pane editor is shown.
  stateBox: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    padding: space[6],
  },
  // Full-bleed split pane: file tree beside the code pane on desktop,
  // stacked cleanly on narrow viewports with a 1px hairline between them.
  editor: {
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.background,
  },
  sidebar: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minHeight: 0,
    minWidth: 0,
    width: { default: "100%", [media.md]: TREE_WIDE },
    maxHeight: { default: TREE_TALL, [media.md]: "none" },
    backgroundColor: colors.sidebar,
    borderBlockEndWidth: { default: size.hairline, [media.md]: 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    borderInlineEndWidth: { default: 0, [media.md]: size.hairline },
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  // Aligned with the right pane's tab bar so one crisp hairline runs across.
  sidebarHeader: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    boxSizing: "border-box",
    height: BAR_HEIGHT,
    flexShrink: 0,
    paddingInline: space[2],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  searchField: {
    flexGrow: 1,
    minWidth: 0,
  },
  treeScroller: {
    flexGrow: 1,
    minHeight: 0,
  },
  treeWrap: {
    padding: space[2],
  },
  tree: {
    display: "flex",
    flexDirection: "column",
    gap: size.hairline,
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.sidebarForeground,
    listStyle: "none",
  },
  treeItem: {
    display: "flex",
    flexDirection: "column",
    gap: size.hairline,
    minWidth: 0,
    outline: "none",
  },
  // Nested folder group: compact indent with a quiet 1px guide rail under the
  // parent folder's chevron so deep paths stay readable inside 250px.
  treeGroup: {
    display: "flex",
    flexDirection: "column",
    gap: size.hairline,
    marginBlock: 0,
    marginInlineStart: `calc(${space[1]} + ${TREE_CHEVRON} / 2)`,
    marginInlineEnd: 0,
    paddingBlock: 0,
    paddingInlineStart: space[2],
    paddingInlineEnd: 0,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: colors.sidebarBorder,
      [FORCED]: "GrayText",
    },
    listStyle: "none",
  },
  treeRow: {
    [iconVars.size]: TREE_CHEVRON,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space[1],
    boxSizing: "border-box",
    minWidth: 0,
    height: { default: size.controlXs, [COARSE]: size.treeViewRowTouch },
    paddingInline: space[1],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    color: {
      default: colors.sidebarForeground,
      ":is([data-selected])": {
        default: colors.foreground,
        [FORCED]: "HighlightText",
      },
    },
    backgroundColor: {
      default: "transparent",
      ":hover:not([data-selected])": {
        default: null,
        [HOVER]: colors.sidebarHover,
      },
      ":is([data-selected])": {
        default: colors.sidebarAccent,
        [FORCED]: "Highlight",
      },
    },
    fontWeight: {
      default: font.weightNormal,
      ":is([data-selected])": font.weightMedium,
    },
    cursor: "pointer",
    userSelect: "none",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  focusRow: {
    outline: {
      default: "none",
      ":is([data-slot=code-tree-item]:focus-visible > *)": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
  },
  chevron: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: TREE_CHEVRON,
    height: TREE_CHEVRON,
    color: colors.sidebarSecondaryForeground,
    transform: { default: "none", ":is([data-expanded])": "rotate(90deg)" },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // Aligned monochrome file-kind mark (TS, TSX, {}, CSS, MD, SQL or a quiet icon).
  fileMark: {
    [iconVars.size]: TREE_CHEVRON,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: MARK_WIDTH,
    height: size.iconSm,
    fontFamily: font.mono,
    fontSize: MARK_SIZE,
    fontWeight: font.weightSemibold,
    lineHeight: 1,
    letterSpacing: "-0.03em",
    color: colors.subtleForeground,
    userSelect: "none",
  },
  fileMarkActive: {
    color: colors.mutedForeground,
  },
  // Single-line filename / folder name: never wraps onto a second line.
  nodeLabel: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  folderLabel: {
    color: colors.sidebarSecondaryForeground,
    fontWeight: font.weightMedium,
  },
  noMatch: {
    display: "block",
    margin: 0,
    paddingBlock: space[2],
    paddingInline: space[2],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // Right pane: pure ground, 40px tab bar above full-bleed code content.
  codePane: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.background,
  },
  tabBar: {
    display: "flex",
    alignItems: "stretch",
    justifyContent: "space-between",
    boxSizing: "border-box",
    height: BAR_HEIGHT,
    flexShrink: 0,
    minWidth: 0,
    backgroundColor: colors.sidebar,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  tabList: {
    display: "flex",
    alignItems: "stretch",
    flexGrow: 1,
    minWidth: 0,
    overflowX: "auto",
    overflowY: "hidden",
  },
  // Single inner wrapper observed by useScrollEdges so edgeFade updates
  // immediately whenever tabs are opened or closed.
  tabTrack: {
    display: "inline-flex",
    alignItems: "stretch",
    height: "100%",
    minWidth: "max-content",
  },
  tabShell: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    maxWidth: TAB_MAX_WIDTH,
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [HOVER]: colors.sidebarHover },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  tabShellActive: {
    backgroundColor: {
      default: colors.background,
      ":hover": colors.background,
    },
    boxShadow: `inset 0 calc(-1 * ${size.tabLineWidth}) 0 ${colors.tabLine}`,
  },
  tabTrigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[1],
    minWidth: 0,
    height: "100%",
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space[3],
    paddingInlineEnd: space[1],
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [HOVER]: colors.foreground },
    },
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  tabTriggerActive: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
  },
  tabLabel: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  tabClose: {
    [iconVars.size]: CLOSE_ICON,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
    marginInlineEnd: space[1],
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [HOVER]: colors.accent },
    },
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [HOVER]: colors.foreground },
    },
    opacity: {
      default: 1,
      [HOVER]: {
        default: 0,
        [stylex.when.ancestor(":hover")]: 1,
        [stylex.when.ancestor(":focus-within")]: 1,
      },
    },
    cursor: "pointer",
    transitionProperty: "opacity, color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  tabCloseActive: {
    opacity: {
      default: 1,
      [HOVER]: {
        default: 0.7,
        ":hover": 1,
        [stylex.when.ancestor(":hover")]: 1,
        [stylex.when.ancestor(":focus-within")]: 1,
      },
    },
  },
  tabActions: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
    paddingInline: space[2],
    backgroundColor: colors.sidebar,
  },
  codeScroller: {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // Strips Damsko's inset card chrome so CodeBlockContent sits full-bleed on
  // pure colors.background with Damsko's syntax tokens and line-number gutter.
  codeSurface: {
    "--damsko-code-block-bg": colors.background,
    "--damsko-border-strong": "none",
    "--damsko-radius-xl": "0px",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    width: "100%",
    minWidth: 0,
    minHeight: "100%",
  },
  block: {
    flexGrow: 1,
  },
  emptyPane: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
  },
});

/**
 * One folder's entries as the tree's nodes, as an editor sorts them: its
 * folders, then its files, each by name.
 */
const nodesOf = (folder: Folder, at = ""): CodeTreeNode[] => [
  ...[...folder.folders.entries()]
    .toSorted(([a], [b]) => byName(a, b))
    .map(([name, inner]) => ({
      value: `folder:${at}${name}`,
      label: name,
      path: `${at}${name}`,
      children: nodesOf(inner, `${at}${name}/`),
    })),
  ...folder.files
    .toSorted((a, b) => byName(a.name, b.name))
    .map((file) => ({
      value: file.path,
      label: file.name,
      path: file.path,
    })),
];

/** Every folder of the tree's nodes: an App is a few files, so all stand open. */
const foldersOf = (nodes: readonly CodeTreeNode[]): string[] =>
  nodes.flatMap((node) =>
    node.children === undefined ? [] : [node.value, ...foldersOf(node.children)]
  );

/** The items as UI SDK's Tree holds them for keyboard navigation and typeahead. */
const toTreeData = (nodes: readonly CodeTreeNode[]): TreeItemData[] =>
  nodes.map((node) => ({
    value: node.value,
    label: node.label,
    ...(node.children === undefined
      ? {}
      : { children: toTreeData(node.children) }),
  }));

const matchesQuery = (node: CodeTreeNode, query: string): boolean =>
  node.label.toLocaleLowerCase().includes(query) ||
  (node.children === undefined &&
    node.path.toLocaleLowerCase().includes(query));

/** The nodes the filter keeps, preserving ancestor folders for every match. */
const narrowed = (
  nodes: readonly CodeTreeNode[],
  query: string
): CodeTreeNode[] =>
  nodes.flatMap((node) => {
    if (matchesQuery(node, query)) {
      return [node];
    }
    const kept =
      node.children === undefined ? [] : narrowed(node.children, query);
    return kept.length > 0 ? [{ ...node, children: kept }] : [];
  });

/** Folders to expand while a search filter is active so matches are visible. */
const expandedForFilter = (
  nodes: readonly CodeTreeNode[],
  query: string
): string[] =>
  nodes.flatMap((node) => {
    if (node.children === undefined) {
      return [];
    }
    const below = expandedForFilter(node.children, query);
    return matchesQuery(node, query) ||
      node.children.some((child) => matchesQuery(child, query)) ||
      below.length > 0
      ? [node.value, ...below]
      : below;
  });

/** Highlights every occurrence of `query` inside `words`. */
const Marked = ({ words, query }: { words: string; query: string }) => {
  if (query === "") {
    return words;
  }
  const lower = words.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (
    let at = lower.indexOf(query);
    at !== -1;
    at = lower.indexOf(query, at + query.length)
  ) {
    parts.push(
      words.slice(from, at),
      <mark key={at} {...stylex.props(listStyles.match)}>
        {words.slice(at, at + query.length)}
      </mark>
    );
    from = at + query.length;
  }
  parts.push(words.slice(from));
  return parts;
};

/**
 * The code block's language for a file, by its extension: those it
 * highlights, the rest as text.
 */
const languages: Readonly<Record<string, string>> = {
  ts: "ts",
  mts: "ts",
  tsx: "tsx",
  js: "js",
  mjs: "js",
  jsx: "jsx",
  json: "json",
  css: "css",
  html: "html",
  svg: "svg",
  md: "markdown",
  yaml: "yaml",
  yml: "yaml",
  sql: "sql",
};

const languageOf = (path: string): string => {
  const extension = extensionOf(path);
  return extension !== undefined && Object.hasOwn(languages, extension)
    ? (languages[extension] ?? "text")
    : "text";
};

/** Compact monochrome file-kind mark aligned in a fixed-width slot. */
const FileKindMark = ({
  path,
  active = false,
}: {
  path: string;
  active?: boolean;
}) => {
  const mark = fileMarkOf(path);
  return (
    <span
      aria-hidden="true"
      {...stylex.props(styles.fileMark, active && styles.fileMarkActive)}
    >
      {mark.kind === "label" ? mark.label : <Icon icon={mark.icon} />}
    </span>
  );
};

/** A folder's chevron: turns 90deg as the folder opens. */
const FolderChevron = (props: Record<string, unknown>) => (
  <span {...props} {...stylex.props(styles.chevron)}>
    <Icon icon={ChevronRightIcon} />
  </span>
);

/** Recursive folder and file entries inside UI SDK's Tree. */
const TreeNodes = ({
  nodes,
  active,
  query,
}: {
  nodes: readonly CodeTreeNode[];
  active: string | undefined;
  query: string;
}) =>
  nodes.map((node) => {
    const branch = node.children !== undefined;
    return (
      <ItemPrimitive
        branch={branch || undefined}
        key={node.value}
        label={node.label}
        render={(props: Record<string, unknown>) =>
          renderElement("div", {
            ...props,
            "data-slot": "code-tree-item",
            ...(branch ? { "aria-selected": undefined } : {}),
          })
        }
        value={node.value}
        {...stylex.props(styles.treeItem)}
      >
        <LabelPrimitive
          render={({ id, ...row }: Record<string, unknown>) => (
            <div {...row} data-slot="code-tree-row">
              {branch ? (
                <IndicatorPrimitive render={FolderChevron} />
              ) : (
                <FileKindMark active={active === node.value} path={node.path} />
              )}
              <span
                data-slot="tree-label"
                id={String(id)}
                title={node.label}
                {...stylex.props(
                  styles.nodeLabel,
                  branch && styles.folderLabel
                )}
              >
                <Marked query={query} words={node.label} />
              </span>
            </div>
          )}
          {...stylex.props(styles.treeRow, styles.focusRow)}
        />
        {branch ? (
          <GroupPrimitive {...stylex.props(styles.treeGroup)}>
            <TreeNodes
              active={active}
              nodes={node.children ?? []}
              query={query}
            />
          </GroupPrimitive>
        ) : null}
      </ItemPrimitive>
    );
  });

/** The first focusable item in the tree, for ArrowDown from the search field. */
const firstTreeItem = (root: HTMLElement | null): HTMLElement | null =>
  root?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
  root?.querySelector<HTMLElement>('[role="treeitem"]') ??
  null;

/** The first file of `folder`, as its tree lists them. */
const firstIn = (folder: Folder): string | undefined => {
  for (const [, inner] of [...folder.folders.entries()].toSorted(([a], [b]) =>
    byName(a, b)
  )) {
    const first = firstIn(inner);
    if (first !== undefined) {
      return first;
    }
  }
  return folder.files.toSorted((a, b) => byName(a.name, b.name))[0]?.path;
};

/** The file asked to be open, and how to ask for another (or none). */
interface OpenFile {
  asked: string | undefined;
  onAsk: (path: string | undefined) => void;
}

/** The open file tabs and copy/download actions along the top of the code pane. */
const CodeTabBar = ({
  tabs,
  active,
  text,
  onSelect,
  onClose,
  onEmptyFocus,
}: {
  tabs: readonly string[];
  active: string | undefined;
  text: string;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
  /** Moves focus to a reachable control in the sidebar when the last tab closes. */
  onEmptyFocus: () => void;
}) => {
  const { t } = useLingui();
  const tabEdges = useScrollEdges();
  const listRef = useRef<HTMLDivElement>(null);

  const closeWithFocus = (
    name: string,
    index: number,
    shell: Element | null
  ): void => {
    const held = shell !== null && shell.contains(document.activeElement);
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="tab"]'
      ) ?? []),
    ];
    const neighbor = buttons[index + 1] ?? buttons[index - 1] ?? null;
    onClose(name);
    if (!held) {
      return;
    }
    queueMicrotask(() => {
      if (neighbor?.isConnected === true) {
        neighbor.focus();
      } else {
        onEmptyFocus();
      }
    });
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    name: string,
    index: number
  ) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      closeWithFocus(name, index, event.currentTarget.parentElement);
      return;
    }
    if (tabs.length < 2) {
      return;
    }
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === undefined) {
      return;
    }
    event.preventDefault();
    const target = tabs[nextIndex];
    if (target !== undefined) {
      onSelect(target);
      const buttons =
        listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIndex]?.focus();
    }
  };

  return (
    <div {...stylex.props(styles.tabBar)}>
      <div
        aria-label={t`Open files`}
        ref={(node) => {
          listRef.current = node;
          const stop = tabEdges(node);
          return () => {
            listRef.current = null;
            if (typeof stop === "function") {
              stop();
            }
          };
        }}
        role="tablist"
        {...stylex.props(styles.tabList, scrollbarHidden, edgeFade)}
      >
        <div role="presentation" {...stylex.props(styles.tabTrack)}>
          {tabs.map((name, index) => {
            const isActive = name === active;
            return (
              <span
                data-active={isActive ? "" : undefined}
                data-tab-closable=""
                key={name}
                role="presentation"
                {...stylex.props(
                  stylex.defaultMarker(),
                  styles.tabShell,
                  isActive && styles.tabShellActive
                )}
              >
                <button
                  aria-selected={isActive}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      closeWithFocus(
                        name,
                        index,
                        event.currentTarget.parentElement
                      );
                    }
                  }}
                  onClick={() => {
                    onSelect(name);
                  }}
                  onKeyDown={(event) => {
                    handleTabKeyDown(event, name, index);
                  }}
                  role="tab"
                  tabIndex={isActive ? 0 : -1}
                  type="button"
                  {...stylex.props(
                    styles.tabTrigger,
                    isActive && styles.tabTriggerActive,
                    focusRingInset
                  )}
                >
                  <FileKindMark active={isActive} path={name} />
                  <span
                    data-slot="tab-path"
                    title={name}
                    {...stylex.props(styles.tabLabel)}
                  >
                    {name}
                  </span>
                </button>
                <button
                  aria-label={t`Close ${name}`}
                  onClick={(event) => {
                    closeWithFocus(
                      name,
                      index,
                      event.currentTarget.parentElement
                    );
                  }}
                  // Active tab's close button is the one Tab stop after it;
                  // other tabs are reached with arrows and closed with Delete,
                  // matching Damsko's closable TabsTrigger pattern.
                  tabIndex={isActive ? 0 : -1}
                  type="button"
                  {...stylex.props(
                    styles.tabClose,
                    isActive && styles.tabCloseActive,
                    focusRingInset
                  )}
                >
                  <Icon icon={XIcon} />
                </button>
              </span>
            );
          })}
        </div>
      </div>
      {active === undefined ? null : (
        <div {...stylex.props(styles.tabActions)}>
          <CopyButton size="icon-xs" value={text} />
          <Button
            aria-label={t({ message: "Download", context: "download a file" })}
            onClick={() => {
              saveFile(text, active.split("/").at(-1) ?? active, "text/plain");
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={DownloadIcon} />
          </Button>
        </div>
      )}
    </div>
  );
};

/** Resolves the sanitized open tabs and active file for the current file set. */
const resolveOpenState = ({
  tabsState,
  available,
  asked,
  fallback,
}: {
  tabsState: readonly string[] | null;
  available: ReadonlySet<string>;
  asked: string | undefined;
  fallback: string;
}): { openTabs: string[]; file: string | undefined } => {
  const keptTabs =
    tabsState === null
      ? [fallback]
      : tabsState.filter((path) => available.has(path));
  const openTabs =
    tabsState !== null && tabsState.length > 0 && keptTabs.length === 0
      ? [fallback]
      : keptTabs;
  if (openTabs.length === 0) {
    return { openTabs, file: undefined };
  }
  const file =
    asked !== undefined && openTabs.includes(asked)
      ? asked
      : (openTabs.at(-1) ?? fallback);
  return { openTabs, file };
};

/** Folders expanded in the tree: filter matches while searching, else all except folded. */
const expandedFoldersOf = ({
  filtering,
  query,
  filterFolds,
  nodes,
  folders,
  folded,
}: {
  filtering: boolean;
  query: string;
  filterFolds: { query: string; open: string[] } | null;
  nodes: readonly CodeTreeNode[];
  folders: readonly string[];
  folded: readonly string[];
}): string[] => {
  if (!filtering) {
    return folders.filter((folder) => !folded.includes(folder));
  }
  if (filterFolds?.query === query) {
    return filterFolds.open;
  }
  return expandedForFilter(nodes, query);
};

/** The left sidebar: search bar, expand/collapse all toggle, and file tree. */
const FileTreeSidebar = ({
  nodes,
  folders,
  activeFile,
  onOpen,
  searchRef,
}: {
  nodes: readonly CodeTreeNode[];
  folders: readonly string[];
  activeFile: string | undefined;
  onOpen: (path: string) => void;
  searchRef: (node: HTMLInputElement | null) => void;
}) => {
  const { t } = useLingui();
  const treeBox = useRef<HTMLDivElement>(null);
  // Every folder starts open; `folded` tracks only those the person closed.
  const [folded, setFolded] = useState<string[]>([]);
  const [searchText, setSearchText] = useState("");
  const [filterFolds, setFilterFolds] = useState<{
    query: string;
    open: string[];
  } | null>(null);

  const query = searchText.trim().toLocaleLowerCase();
  const filtering = query !== "";
  const shownNodes = filtering ? narrowed(nodes, query) : nodes;
  const expanded = expandedFoldersOf({
    filtering,
    query,
    filterFolds,
    nodes,
    folders,
    folded,
  });
  const anyExpanded = expanded.length > 0;

  return (
    <aside {...stylex.props(styles.sidebar)}>
      <div {...stylex.props(styles.sidebarHeader)}>
        <InputGroup size="sm" style={styles.searchField}>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t`Search files`}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Escape" && searchText !== "") {
                event.preventDefault();
                event.stopPropagation();
                setSearchText("");
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                firstTreeItem(treeBox.current)?.focus();
              }
            }}
            onValueChange={(value: string) => {
              setSearchText(value);
            }}
            placeholder={t`Search files`}
            ref={searchRef}
            type="search"
            value={searchText}
          />
          <InputGroupClear aria-label={t`Clear search`} />
        </InputGroup>
        <Button
          aria-label={anyExpanded ? t`Collapse all` : t`Expand all`}
          disabled={folders.length === 0 || filtering}
          focusableWhenDisabled
          onClick={() => {
            setFolded(anyExpanded ? [...folders] : []);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={anyExpanded ? Minimize2Icon : ChevronsUpDownIcon} />
        </Button>
      </div>
      <ScrollArea style={styles.treeScroller}>
        <div ref={treeBox} {...stylex.props(styles.treeWrap)}>
          {filtering && shownNodes.length === 0 ? (
            <output {...stylex.props(styles.noMatch)}>
              {t`No matching files`}
            </output>
          ) : (
            <TreePrimitive
              aria-label={t`Files`}
              expandOnPress
              expanded={expanded}
              items={toTreeData(shownNodes)}
              mode="single"
              onExpandedChange={(next: string[]) => {
                if (filtering) {
                  setFilterFolds({ query, open: next });
                  return;
                }
                setFolded(folders.filter((folder) => !next.includes(folder)));
              }}
              onValueChange={(value) => {
                if (typeof value === "string" && !value.startsWith("folder:")) {
                  onOpen(value);
                }
              }}
              value={activeFile ?? null}
              {...stylex.props(styles.tree)}
            >
              <TreeNodes active={activeFile} nodes={shownNodes} query={query} />
            </TreePrimitive>
          )}
        </div>
      </ScrollArea>
    </aside>
  );
};

/** The files of one version: their tree on the left, open tabs and code on the right. */
const FilesView = ({ files, asked, onAsk }: OpenFile & { files: AppFiles }) => {
  const { t } = useLingui();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const paths = Object.keys(files).filter(
    (path) => !isGeneratedServerFile(path)
  );
  const tree = treeOf(paths);
  const nodes = nodesOf(tree);
  const folders = foldersOf(nodes);
  const available = new Set(paths);
  // Open tabs (`null` before the user opens or closes any tab).
  const [tabsState, setTabsState] = useState<string[] | null>(null);

  const fallback =
    asked !== undefined && available.has(asked)
      ? asked
      : (paths.find((path) => path === "grasp.config.ts") ?? firstIn(tree));

  if (fallback === undefined) {
    return (
      <div {...stylex.props(styles.stateBox)}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={CodeIcon} />
            <EmptyTitle>
              <Trans>No files</Trans>
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const { openTabs, file } = resolveOpenState({
    tabsState,
    available,
    asked,
    fallback,
  });

  // Prune tabs whose files disappeared so a deleted-then-recreated file never
  // silently resurrects an old tab.
  if (
    tabsState !== null &&
    (tabsState.length !== openTabs.length ||
      tabsState.some((path, index) => path !== openTabs[index]))
  ) {
    setTabsState(openTabs);
  }

  const openFile = (path: string): void => {
    setTabsState(openTabs.includes(path) ? openTabs : [...openTabs, path]);
    onAsk(path);
  };

  const closeTab = (path: string): void => {
    const index = openTabs.indexOf(path);
    if (index === -1) {
      return;
    }
    const next = openTabs.filter((item) => item !== path);
    setTabsState(next);
    if (file === path) {
      const neighbor = next[Math.min(index, next.length - 1)];
      onAsk(neighbor);
    }
  };

  const text = file === undefined ? "" : (files[file] ?? "");

  return (
    <div {...stylex.props(styles.editor)}>
      <FileTreeSidebar
        activeFile={file}
        folders={folders}
        nodes={nodes}
        onOpen={openFile}
        searchRef={(node) => {
          searchInputRef.current = node;
        }}
      />
      <section
        aria-label={file === undefined ? t`Code` : t`Code of ${file}`}
        {...stylex.props(styles.codePane)}
      >
        <CodeTabBar
          active={file}
          onClose={closeTab}
          onEmptyFocus={() => {
            searchInputRef.current?.focus();
          }}
          onSelect={openFile}
          tabs={openTabs}
          text={text}
        />
        {file === undefined ? (
          <div {...stylex.props(styles.emptyPane)}>
            <Empty>
              <EmptyHeader>
                <EmptyMedia icon={CodeIcon} />
                <EmptyTitle>
                  <Trans>No file open</Trans>
                </EmptyTitle>
                <EmptyDescription>
                  <Trans>Choose a file from the tree to read its code.</Trans>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          /* Each file gets its own scroller so switching tabs starts at the top. */
          <ScrollArea key={file} style={styles.codeScroller}>
            <div {...stylex.props(styles.codeSurface)}>
              <CodeBlock
                aria-label={file}
                language={languageOf(file)}
                style={styles.block}
              >
                <CodeBlockContent lineNumbers maxLines={false}>
                  {text}
                </CodeBlockContent>
              </CodeBlock>
            </div>
          </ScrollArea>
        )}
      </section>
    </div>
  );
};

/** A read not done: that it is being read, or why it failed. */
const ReadState = ({
  loaded,
  again,
}: {
  loaded: Exclude<Loaded<unknown>, { state: "ready" }> | undefined;
  again: () => void;
}) => (
  <div {...stylex.props(styles.stateBox)}>
    {loaded === undefined ? (
      <LoadingLines lines={6} />
    ) : (
      <NotLoadedState again={again} heading="h2" page={loaded} />
    )}
  </div>
);

/** One version's files, read. */
const VersionFiles = ({
  app,
  version,
  asked,
  onAsk,
}: OpenFile & { app: string; version: number }) => {
  const { loaded: files, again } = useHeldCoreRead(
    `${app}/${version}`,
    async (session) =>
      await session.versions.files({ kind: "app", id: app }, version)
  );
  return files?.state === "ready" ? (
    // A version's own tree and open tabs, reset when the app or version changes.
    <FilesView
      asked={asked}
      files={files.data}
      key={`${app}/${version}`}
      onAsk={onAsk}
    />
  ) : (
    <ReadState again={again} loaded={files} />
  );
};

/**
 * The files of the App's draft, read again at each of its revisions: the
 * file open stays open while the draft still has it.
 */
const DraftFiles = ({ app, revision }: { app: string; revision: number }) => {
  const [asked, setAsked] = useState<string>();
  const { loaded: files, again } = useHeldCoreRead(
    `${app}/${revision}`,
    async (session) => await session.drafts.files({ kind: "app", id: app }),
    app
  );
  return files?.state === "ready" ? (
    <FilesView asked={asked} files={files.data} key={app} onAsk={setAsked} />
  ) : (
    <ReadState again={again} loaded={files} />
  );
};

/**
 * The App's Code view: the files of the App's draft (`building`), as the
 * builders' preview shows it, which are its live version's while it
 * changes nothing, or the version it is over (core's drafts.files);
 * with none, as the team sees it, its live version's. No version and
 * nothing written: no code yet.
 */
export const AppCode = ({
  app,
  building,
}: {
  app: ViewedApp;
  /** The App's draft, while the workspace shows the builders' version. */
  building?: Draft;
}) => {
  const [file, setFile] = useState<string>();
  const current = app.currentVersion;
  if (
    building !== undefined &&
    (building.base !== null || hasChanges(building))
  ) {
    return (
      <div {...stylex.props(styles.fill)}>
        <DraftFiles app={app.id} revision={building.revision} />
      </div>
    );
  }
  if (current === null) {
    return (
      <div {...stylex.props(styles.stateBox)}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={CodeIcon} />
            <EmptyTitle>
              <Trans>No code yet</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>Grasp writes the first version in the chat.</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.fill)}>
      <VersionFiles
        app={app.id}
        asked={file}
        onAsk={setFile}
        version={current}
      />
    </div>
  );
};
