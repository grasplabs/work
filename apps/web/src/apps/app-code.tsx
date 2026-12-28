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
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { TreeView } from "@grasp-os/ui/components/tree-view";
import type { TreeNode } from "@grasp-os/ui/components/tree-view";
import {
  ChevronsUpDownIcon,
  CodeIcon,
  DownloadIcon,
  FolderIcon,
  Icon,
  Minimize2Icon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { saveFile } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { Ref } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { hasChanges } from "../drafts/use-draft.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { extensionOf, fileIconOf } from "./file-icon.ts";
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

// The tree's width beside the code, and its height over it on a narrow
// screen; the bar over each of the two, so one hairline runs across both.
const TREE_WIDE = "15.625rem";
const TREE_TALL = "14rem";
const BAR_HEIGHT = "2.75rem";
const TAB_NAME_WIDE = "14rem";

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
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    boxSizing: "border-box",
    height: BAR_HEIGHT,
    flexShrink: 0,
    minWidth: 0,
    paddingInline: space[2],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  treeScroller: {
    flexGrow: 1,
    minHeight: 0,
  },
  treeWrap: {
    padding: space[2],
  },
  // The bar of open files over the open one's code.
  codePane: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.background,
  },
  // The tabs and their panel lay nothing out: the bar and the code stand in
  // the pane's own column, to its edges.
  tabs: { display: "contents" },
  tabList: { flexShrink: 1, minWidth: 0 },
  tabActions: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
  },
  // A long path ends in an ellipsis, so its × stays in view.
  tabName: {
    display: "block",
    maxWidth: TAB_NAME_WIDE,
    overflow: "hidden",
    textOverflow: "ellipsis",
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
 * folders, then its files, each by name. A folder opens and folds; only a
 * file is chosen.
 */
const nodesOf = (folder: Folder, at = ""): TreeNode[] => [
  ...[...folder.folders.entries()]
    .toSorted(([a], [b]) => byName(a, b))
    .map(([name, inner]) => ({
      value: `folder:${at}${name}`,
      label: name,
      icon: FolderIcon,
      selectable: false,
      children: nodesOf(inner, `${at}${name}/`),
    })),
  ...folder.files
    .toSorted((a, b) => byName(a.name, b.name))
    .map(({ name, path }) => ({
      value: path,
      label: name,
      icon: fileIconOf(path),
    })),
];

/** Every folder of the tree's nodes: an App is a few files, so all stand open. */
const foldersOf = (nodes: readonly TreeNode[]): string[] =>
  nodes.flatMap(({ value, children }) =>
    children === undefined ? [] : [value, ...foldersOf(children)]
  );

/** The first file of the tree, as it lists them. */
const firstIn = (nodes: readonly TreeNode[]): string | undefined => {
  const [first] = nodes;
  return first?.children === undefined ? first?.value : firstIn(first.children);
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

/** The file asked to be open, and how to ask for another (or none). */
interface OpenFile {
  asked: string | undefined;
  onAsk: (path: string | undefined) => void;
}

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

/** The files on the left: every folder's fold at once, and the tree with its filter. */
const FileTree = ({
  nodes,
  file,
  onOpen,
  ref,
}: {
  nodes: TreeNode[];
  file: string | undefined;
  onOpen: (path: string) => void;
  ref: Ref<HTMLElement>;
}) => {
  const { t } = useLingui();
  const folders = foldersOf(nodes);
  // Every folder starts open, a new one too: only those folded are kept.
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [filter, setFilter] = useState("");
  const expanded = folders.filter((folder) => !folded.includes(folder));
  const anyExpanded = expanded.length > 0;
  return (
    <aside ref={ref} {...stylex.props(styles.sidebar)}>
      <div {...stylex.props(styles.bar)}>
        <Text size="sm" weight="medium">{t`Files`}</Text>
        <Button
          aria-label={anyExpanded ? t`Collapse all` : t`Expand all`}
          // While the filter stands, the tree opens what matches.
          disabled={folders.length === 0 || filter.trim() !== ""}
          focusableWhenDisabled
          onClick={() => {
            setFolded(anyExpanded ? folders : []);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={anyExpanded ? Minimize2Icon : ChevronsUpDownIcon} />
        </Button>
      </div>
      <ScrollArea style={styles.treeScroller}>
        <div {...stylex.props(styles.treeWrap)}>
          <TreeView
            aria-label={t`Files`}
            expandedValue={expanded}
            filter={filter}
            filterable
            items={nodes}
            onExpandedChange={(open) => {
              setFolded(folders.filter((folder) => !open.includes(folder)));
            }}
            onFilterChange={setFilter}
            onValueChange={(value) => {
              if (typeof value === "string") {
                onOpen(value);
              }
            }}
            value={file ?? null}
          />
        </div>
      </ScrollArea>
    </aside>
  );
};

/** A file's code, copied or saved. */
const FileActions = ({ file, text }: { file: string; text: string }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.tabActions)}>
      <CopyButton size="icon-xs" value={text} />
      <Button
        aria-label={t({ message: "Download", context: "download a file" })}
        onClick={() => {
          saveFile(text, file.split("/").at(-1) ?? file, "text/plain");
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={DownloadIcon} />
      </Button>
    </div>
  );
};

/** The files of one version: their tree on the left, open tabs and code on the right. */
const FilesView = ({ files, asked, onAsk }: OpenFile & { files: AppFiles }) => {
  const { t } = useLingui();
  const treeRef = useRef<HTMLElement>(null);
  const paths = Object.keys(files).filter(
    (path) => !isGeneratedServerFile(path)
  );
  const nodes = nodesOf(treeOf(paths));
  const available = new Set(paths);
  // Open tabs (`null` before the user opens or closes any tab).
  const [tabsState, setTabsState] = useState<string[] | null>(null);

  const fallback =
    asked !== undefined && available.has(asked)
      ? asked
      : (paths.find((path) => path === "grasp.config.ts") ?? firstIn(nodes));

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
    // With none left beside it to take focus, the files' first control does:
    // not their filter, which would open a phone's keyboard.
    if (next.length === 0) {
      treeRef.current?.querySelector("button")?.focus();
    }
  };

  const text = file === undefined ? "" : (files[file] ?? "");

  return (
    <div {...stylex.props(styles.editor)}>
      <FileTree file={file} nodes={nodes} onOpen={openFile} ref={treeRef} />
      <section
        aria-label={file === undefined ? t`Code` : t`Code of ${file}`}
        {...stylex.props(styles.codePane)}
      >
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
          <Tabs
            onValueChange={(value) => {
              if (value !== null) {
                onAsk(value);
              }
            }}
            style={styles.tabs}
            value={file}
          >
            <div {...stylex.props(styles.bar)}>
              <TabsList aria-label={t`Open files`} style={styles.tabList}>
                {openTabs.map((path) => (
                  <TabsTrigger
                    icon={fileIconOf(path)}
                    key={path}
                    // The middle button closes a tab, as in a browser: it
                    // presses the tab's own ×, which keeps the focus.
                    onAuxClick={(event) => {
                      const close = event.currentTarget.nextElementSibling;
                      if (event.button === 1 && close instanceof HTMLElement) {
                        event.preventDefault();
                        close.click();
                      }
                    }}
                    onClose={() => {
                      closeTab(path);
                    }}
                    value={path}
                  >
                    <span title={path} {...stylex.props(styles.tabName)}>
                      {path}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
              <FileActions file={file} text={text} />
            </div>
            {/* Each file gets its own panel, so switching starts at the top. */}
            <TabsContent key={file} style={styles.tabs} value={file}>
              <ScrollArea style={styles.codeScroller}>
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
            </TabsContent>
          </Tabs>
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
