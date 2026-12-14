// @vitest-environment happy-dom
import type { AppFiles, ViewedApp } from "@grasp-os/shared/apps";
import type { Draft } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AppCode } from "./app-code.tsx";

// An App's Code, in its workspace, against core's Apps API as the page
// reaches it over RPC, faked: version 2 is live, and the App's draft, while
// it changes the App, is read from `drafts`.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const appId = appIdSchema.parse("app-1");

const builtApp = (
  role: ViewedApp["role"],
  currentVersion: number | null
): ViewedApp => ({
  id: appId,
  name: "Invoices",
  description: "",
  owner: "user-1",
  responsible: "user-1",
  audience: null,
  process: null,
  blueprint: null,
  currentVersion,
  liveLabel: currentVersion === null ? null : `26.11.${currentVersion}`,
  archived: false,
  link: null,
  createdAt: "2026-10-20T08:00:00.000Z",
  role,
});

/**
 * grasp.config.ts, its limit far enough from both ends that the lines above and
 * below it fold.
 */
const appWith = (limit: number): string =>
  [
    'export const title = "Invoices";',
    ...Array.from({ length: 6 }, (_, note) => `// Note ${note + 1}`),
    `export const limit = ${limit};`,
    ...Array.from({ length: 5 }, (_, end) => `// End ${end + 1}`),
    "",
  ].join("\n");
const appV1 = appWith(10);
const appV2 = appWith(25);
const schemaText = "export const schema = {};\n";
const inboxText = "export default function Inbox() {}\n";

/** Each version's files, by version. */
type Versions = Record<number, AppFiles>;

const smallVersions: Versions = {
  1: { "grasp.config.ts": appV1, "schema.ts": schemaText },
  2: {
    "grasp.config.ts": appV2,
    "schema.ts": schemaText,
    "src/routes/inbox.tsx": inboxText,
  },
};

const notesAt = (limit: number): string => `export const limit = ${limit};\n`;

/**
 * The App's draft at each revision, as a chat's agent wrote it; at 3, an
 * App made from a blueprint, never live, its draft changing nothing over
 * the version it was made with, whose files core serves for it.
 */
const draftAt: Record<number, AppFiles> = {
  1: { "grasp.config.ts": appV1, "server/notes.ts": notesAt(10) },
  2: {
    "grasp.config.ts": appV1,
    "server/notes.ts": notesAt(25),
    "src/routes/inbox.tsx": inboxText,
  },
  3: smallVersions[1] ?? {},
};

/** The version each revision's draft is over, where it is over one. */
const draftBases: Record<number, number> = { 3: 1 };

/** The App's draft, at `revision`. */
const appDraft = (revision: number): Draft => ({
  subject: { kind: "app", id: appId },
  base: draftBases[revision] ?? null,
  changed:
    draftBases[revision] === undefined
      ? Object.keys(draftAt[revision] ?? {}).toSorted()
      : [],
  deleted: [],
  definitionChanged: false,
  revision,
  updatedAt: "2026-11-05T08:00:00.000Z",
  updatedBy: "person-1",
});

/**
 * Core's drafts, as far as the Code tab reads them: the App's draft's
 * files at the revision it is at now (`revisionNow`), as core reads them.
 */
let revisionNow = 1;
const drafts = {
  files: async (subject: { kind: string; id: string }): Promise<AppFiles> => {
    await Promise.resolve();
    if (subject.kind !== "app" || subject.id !== appId) {
      throw new Error("Not this App's draft");
    }
    return draftAt[revisionNow] ?? {};
  },
};

/** Core's versions, as far as the Code tab reads them, on `filesOf`. */
const versionsOn = (filesOf: Versions) => ({
  files: async (_subject: { kind: string; id: string }, at: number) => {
    await Promise.resolve();
    const files: AppFiles = filesOf[at] ?? {};
    return files;
  },
});

/** Moves the App's draft on to `revision`, as a write of a chat's agent does. */
let moveDraft: (revision: number) => void = () => {
  throw new Error("No draft is shown");
};

/** Moves the live App on to `version`, as a publish or rollback does. */
let moveVersion: (version: number) => void = () => {
  throw new Error("No App is shown");
};

/** The Code view, with the App's draft at the revision it is at, if `building`. */
const CodeOf = ({ app, building }: { app: ViewedApp; building: boolean }) => {
  const [revision, setRevision] = useState(revisionNow);
  const [version, setVersion] = useState(app.currentVersion);
  useEffect(() => {
    moveDraft = (next) => {
      revisionNow = next;
      setRevision(next);
    };
    moveVersion = (next) => {
      setVersion(next);
    };
  }, []);
  const shownApp: ViewedApp = {
    ...app,
    currentVersion: version,
    liveLabel: version === null ? null : `26.11.${version}`,
  };
  return (
    <AppCode
      app={shownApp}
      building={building ? appDraft(revision) : undefined}
    />
  );
};

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/**
 * The App's Code in its workspace, for one of `role` in it; version
 * `current` runs. With `building`, beside the App's draft.
 */
const shown = async (
  role: ViewedApp["role"],
  current: number | null = 2,
  versions: Versions = smallVersions,
  building = false
): Promise<void> => {
  const read = versionsOn(versions);
  const core = {
    withSession: async <T,>(
      action: (session: {
        versions: typeof read;
        drafts: typeof drafts;
      }) => Promise<T>
    ): Promise<T> => await action({ versions: read, drafts }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps/$app",
    component: () => (
      <CodeOf app={builtApp(role, current)} building={building} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: [`/apps/${appId}?view=code`],
    }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  await settled();
};

const press = async (element: Element | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
  await settled();
};

/** A tree entry's own name, without the entries inside it. */
const entryName = (entry: Element): string =>
  (entry.matches('[role="treeitem"]')
    ? entry.querySelector('[data-slot="tree-label"]')?.textContent.trim()
    : entry.textContent?.trim()) ?? "";

/** The tree's entries. */
const entries = '[role="tree"][aria-label="Files"] [role="treeitem"]';

const named = (selector: string, name: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (each) => entryName(each) === name
  );

/** The text of the open file's code, as the view shows it. */
const codeShown = (): string =>
  document.querySelector('section[aria-label^="Code of"] code')?.textContent ??
  "";

/** Where the open file is, as the active tab over its code says it. */
const pathShown = (): string | undefined =>
  document
    .querySelector(
      'section[aria-label^="Code of"] [role="tab"][aria-selected="true"] [title]'
    )
    ?.textContent.trim();

/** All open file tabs in the tab bar, left to right. */
const tabsShown = (): string[] =>
  [
    ...document.querySelectorAll(
      '[role="tablist"][aria-label="Open files"] [role="tab"] [data-slot="tab-path"]'
    ),
  ].map((each) => each.textContent?.trim() ?? "");

/** The tab button for `path`. */
const tabFor = (path: string): HTMLButtonElement | undefined =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="tablist"][aria-label="Open files"] [role="tab"]'
    ),
  ].find(
    (each) => each.querySelector('[data-slot="tab-path"]')?.textContent === path
  );

/** The close button for open tab `path`. */
const closeTabButton = (path: string): HTMLButtonElement | undefined =>
  document.querySelector<HTMLButtonElement>(
    `button[aria-label="Close ${path}"]`
  ) ?? undefined;

/** The file search input in the tree header. */
const searchInput = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search files"]'
  );
  if (input === null) {
    throw new Error("No file search input");
  }
  return input;
};

/** Focuses `target` and dispatches a keydown event as a keyboard user does. */
const sendKey = async (
  target: HTMLElement | undefined,
  key: string
): Promise<void> => {
  if (target === undefined) {
    throw new TypeError(`No target for ${key}`);
  }
  await act(async () => {
    target.focus();
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** The open tab path that currently holds keyboard focus, if any. */
const focusedTab = (): string | null =>
  document.activeElement?.querySelector('[data-slot="tab-path"]')
    ?.textContent ?? null;

/** Sets the search input value as a person typing does. */
const typeSearch = async (value: string): Promise<void> => {
  const input = searchInput();
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** The tree's folders and files as they stand, top to bottom. */
const treeShown = (): string[] =>
  [...document.querySelectorAll(entries)].map((entry) => entryName(entry));

/** The file the tree marks as open. */
const openInTree = (): string | undefined =>
  [...document.querySelectorAll(`${entries}[aria-selected="true"]`)].map(
    (entry) => entryName(entry)
  )[0];

describe("An App's Code", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows the live version, read-only", async () => {
    await shown("builder");

    await expect.poll(codeShown).toContain("export const limit = 25;");
    expect({ path: pathShown(), open: openInTree() }).toStrictEqual({
      path: "grasp.config.ts",
      open: "grasp.config.ts",
    });
  });

  it("lays the files out as folders first, each folder opening and folding", async () => {
    await shown("builder", 2, {
      2: {
        "grasp.config.ts": appV2,
        "zeta.ts": schemaText,
        "server/b.ts": schemaText,
        "server/a/deep.ts": schemaText,
        "src/routes/inbox.tsx": inboxText,
      },
    });
    const all = treeShown();
    await press(named(entries, "server"));
    const folded = {
      tree: treeShown(),
      expanded: named(entries, "server")?.getAttribute("aria-expanded"),
    };
    await press(named(entries, "server"));

    expect({ all, folded, again: treeShown() }).toStrictEqual({
      all: [
        "server",
        "a",
        "deep.ts",
        "b.ts",
        "src",
        "routes",
        "inbox.tsx",
        "grasp.config.ts",
        "zeta.ts",
      ],
      folded: {
        tree: [
          "server",
          "src",
          "routes",
          "inbox.tsx",
          "grasp.config.ts",
          "zeta.ts",
        ],
        expanded: "false",
      },
      again: all,
    });
  });

  it("opens the tree's first file when the version has no app.ts", async () => {
    await shown("builder", 2, {
      2: {
        "zeta.ts": schemaText,
        "server/b.ts": "export const b = 1;\n",
        "server/a/deep.ts": "export const deep = 1;\n",
      },
    });

    await expect.poll(codeShown).toContain("export const deep = 1;");
    expect(openInTree()).toBe("deep.ts");
  });

  it("opens the file picked, where it is in the tree", async () => {
    await shown("builder");
    await press(named(entries, "inbox.tsx"));
    await expect.poll(codeShown).toContain("function Inbox()");

    expect({ path: pathShown(), open: openInTree() }).toStrictEqual({
      path: "src/routes/inbox.tsx",
      open: "inbox.tsx",
    });
  });

  it("shows an App made from a blueprint, never live, as its draft over its version has it, as the preview does", async () => {
    revisionNow = 3;
    await shown("builder", null, smallVersions, true);

    expect({
      tree: treeShown(),
      none: document.body.textContent.includes("No code yet"),
    }).toStrictEqual({
      tree: ["grasp.config.ts", "schema.ts"],
      none: false,
    });
  });

  it("shows the App's draft as a chat's agent writes it, the file open kept", async () => {
    revisionNow = 1;
    await shown("builder", 1, smallVersions, true);
    await press(named(entries, "notes.ts"));
    await expect.poll(codeShown).toContain("export const limit = 10;");
    const first = treeShown();
    await act(async () => {
      moveDraft(2);
      await Promise.resolve();
    });
    await settled();
    await settled();
    await expect.poll(codeShown).toContain("export const limit = 25;");

    expect({
      first,
      written: treeShown(),
      open: openInTree(),
    }).toStrictEqual({
      first: ["server", "notes.ts", "grasp.config.ts"],
      written: [
        "server",
        "notes.ts",
        "src",
        "routes",
        "inbox.tsx",
        "grasp.config.ts",
      ],
      open: "notes.ts",
    });
  });

  it("opens files into tabs, switches between them, closes tabs cleanly, and lets you reopen after closing the last tab", async () => {
    await shown("builder");
    const initialTabs = tabsShown();

    await press(named(entries, "inbox.tsx"));
    await press(named(entries, "schema.ts"));
    await expect.poll(codeShown).toContain("export const schema = {};");
    const opened = {
      tabs: tabsShown(),
      active: pathShown(),
      open: openInTree(),
    };

    // Clicking an already-open file activates its tab without duplicating it.
    await press(named(entries, "inbox.tsx"));
    const deduplicated = { tabs: tabsShown(), active: pathShown() };

    // Clicking a tab directly switches to it.
    await press(tabFor("grasp.config.ts"));
    const switched = { active: pathShown(), open: openInTree() };

    // Closing an inactive tab keeps the active tab intact.
    await press(closeTabButton("schema.ts"));
    const afterInactiveClose = { tabs: tabsShown(), active: pathShown() };

    // Closing the active tab activates its neighbor.
    await press(closeTabButton("grasp.config.ts"));
    await expect.poll(codeShown).toContain("function Inbox()");
    const afterActiveClose = { tabs: tabsShown(), active: pathShown() };

    // Closing the last tab shows a calm prompt, and clicking a file opens it again.
    await press(closeTabButton("src/routes/inbox.tsx"));
    const afterLastClose = {
      tabs: tabsShown(),
      prompt: document.body.textContent.includes("No file open"),
    };

    await press(named(entries, "schema.ts"));
    const reopened = { tabs: tabsShown(), active: pathShown() };

    expect({
      initialTabs,
      opened,
      deduplicated,
      switched,
      afterInactiveClose,
      afterActiveClose,
      afterLastClose,
      reopened,
    }).toStrictEqual({
      initialTabs: ["grasp.config.ts"],
      opened: {
        tabs: ["grasp.config.ts", "src/routes/inbox.tsx", "schema.ts"],
        active: "schema.ts",
        open: "schema.ts",
      },
      deduplicated: {
        tabs: ["grasp.config.ts", "src/routes/inbox.tsx", "schema.ts"],
        active: "src/routes/inbox.tsx",
      },
      switched: {
        active: "grasp.config.ts",
        open: "grasp.config.ts",
      },
      afterInactiveClose: {
        tabs: ["grasp.config.ts", "src/routes/inbox.tsx"],
        active: "grasp.config.ts",
      },
      afterActiveClose: {
        tabs: ["src/routes/inbox.tsx"],
        active: "src/routes/inbox.tsx",
      },
      afterLastClose: {
        tabs: [],
        prompt: true,
      },
      reopened: {
        tabs: ["schema.ts"],
        active: "schema.ts",
      },
    });
  });

  it("drops a deleted file's tab when a draft revision removes it and does not resurrect it if recreated", async () => {
    revisionNow = 2;
    await shown("builder", 1, smallVersions, true);
    await press(named(entries, "inbox.tsx"));
    const beforeDelete = { tabs: tabsShown(), active: pathShown() };

    // Revision 1 has no src/routes/inbox.tsx.
    await act(async () => {
      moveDraft(1);
      await Promise.resolve();
    });
    await settled();
    await settled();
    const afterDelete = { tabs: tabsShown(), active: pathShown() };

    // Revision 2 recreates src/routes/inbox.tsx: the pruned tab stays closed.
    await act(async () => {
      moveDraft(2);
      await Promise.resolve();
    });
    await settled();
    await settled();
    const afterRecreate = { tabs: tabsShown(), active: pathShown() };

    expect({ beforeDelete, afterDelete, afterRecreate }).toStrictEqual({
      beforeDelete: {
        tabs: ["grasp.config.ts", "src/routes/inbox.tsx"],
        active: "src/routes/inbox.tsx",
      },
      afterDelete: {
        tabs: ["grasp.config.ts"],
        active: "grasp.config.ts",
      },
      afterRecreate: {
        tabs: ["grasp.config.ts"],
        active: "grasp.config.ts",
      },
    });
  });

  it("navigates open tabs with arrow/Home/End keys and moves focus cleanly on keyboard close", async () => {
    await shown("builder");
    await press(named(entries, "inbox.tsx"));
    await press(named(entries, "schema.ts"));

    await sendKey(tabFor("schema.ts"), "Home");
    const afterHome = { active: pathShown(), focused: focusedTab() };

    await sendKey(tabFor("grasp.config.ts"), "ArrowRight");
    const afterRight = { active: pathShown(), focused: focusedTab() };

    await sendKey(tabFor("src/routes/inbox.tsx"), "End");
    const afterEnd = { active: pathShown(), focused: focusedTab() };

    await sendKey(tabFor("schema.ts"), "ArrowLeft");
    const afterLeft = { active: pathShown(), focused: focusedTab() };

    // Pressing Delete closes the focused tab and moves focus to its neighbor.
    await sendKey(tabFor("src/routes/inbox.tsx"), "Delete");
    const afterDelete = {
      tabs: tabsShown(),
      active: pathShown(),
      focused: focusedTab(),
    };

    // Closing the remaining tabs with Backspace/Delete moves focus to search input.
    await sendKey(tabFor("schema.ts"), "Backspace");
    await sendKey(tabFor("grasp.config.ts"), "Delete");
    const afterLastClosed = {
      tabs: tabsShown(),
      focusedSearch: document.activeElement === searchInput(),
    };

    expect({
      afterHome,
      afterRight,
      afterEnd,
      afterLeft,
      afterDelete,
      afterLastClosed,
    }).toStrictEqual({
      afterHome: { active: "grasp.config.ts", focused: "grasp.config.ts" },
      afterRight: {
        active: "src/routes/inbox.tsx",
        focused: "src/routes/inbox.tsx",
      },
      afterEnd: { active: "schema.ts", focused: "schema.ts" },
      afterLeft: {
        active: "src/routes/inbox.tsx",
        focused: "src/routes/inbox.tsx",
      },
      afterDelete: {
        tabs: ["grasp.config.ts", "schema.ts"],
        active: "schema.ts",
        focused: "schema.ts",
      },
      afterLastClosed: {
        tabs: [],
        focusedSearch: true,
      },
    });
  });

  it("resets open tabs cleanly when the live version changes", async () => {
    await shown("builder", 2, smallVersions);
    await press(named(entries, "inbox.tsx"));
    await press(named(entries, "schema.ts"));
    const onV2 = { tabs: tabsShown(), active: pathShown() };

    await act(async () => {
      moveVersion(1);
      await Promise.resolve();
    });
    await settled();
    await settled();
    const onV1 = { tabs: tabsShown(), active: pathShown() };

    expect({ onV2, onV1 }).toStrictEqual({
      onV2: {
        tabs: ["grasp.config.ts", "src/routes/inbox.tsx", "schema.ts"],
        active: "schema.ts",
      },
      onV1: {
        tabs: ["schema.ts"],
        active: "schema.ts",
      },
    });
  });

  it("filters files by name or path and restores folds when cleared", async () => {
    await shown("builder");
    await press(named(entries, "src"));
    expect(treeShown()).toStrictEqual(["src", "grasp.config.ts", "schema.ts"]);

    await typeSearch("routes/inbox");
    expect(treeShown()).toStrictEqual(["src", "routes", "inbox.tsx"]);

    await typeSearch("does-not-exist");
    expect(document.body.textContent).toContain("No matching files");

    await act(async () => {
      searchInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect(treeShown()).toStrictEqual(["src", "grasp.config.ts", "schema.ts"]);
  });

  it("collapses and expands all folders from the tree header", async () => {
    await shown("builder", 2, {
      2: {
        "grasp.config.ts": appV2,
        "server/a/deep.ts": schemaText,
        "src/routes/inbox.tsx": inboxText,
      },
    });

    const collapseAll = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse all"]'
    );
    expect(collapseAll).not.toBeNull();
    await press(collapseAll ?? undefined);

    expect(treeShown()).toStrictEqual(["server", "src", "grasp.config.ts"]);

    const expandAll = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand all"]'
    );
    expect(expandAll).not.toBeNull();
    await press(expandAll ?? undefined);

    expect(treeShown()).toStrictEqual([
      "server",
      "a",
      "deep.ts",
      "src",
      "routes",
      "inbox.tsx",
      "grasp.config.ts",
    ]);
  });

  it("copies and downloads the active file without showing a redundant language label", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const created: Blob[] = [];
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob: Blob | MediaSource) => {
        if (blob instanceof Blob) {
          created.push(blob);
        }
        return "blob:code-download";
      });
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const downloads: string[] = [];
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function clicked(this: HTMLAnchorElement) {
        downloads.push(this.download);
      });

    try {
      await shown("builder");
      await press(named(entries, "inbox.tsx"));

      const tabBarText =
        document.querySelector('[role="tablist"][aria-label="Open files"]')
          ?.parentElement?.textContent ?? "";

      await press(
        document.querySelector<HTMLButtonElement>(
          'button[aria-label="Copy"]'
        ) ?? undefined
      );
      await press(
        document.querySelector<HTMLButtonElement>(
          'button[aria-label="Download"]'
        ) ?? undefined
      );

      expect({
        hasLanguageLabel: tabBarText.includes("TypeScript"),
        copied: writeText.mock.calls,
        downloads,
        downloadedText: await created[0]?.text(),
      }).toStrictEqual({
        hasLanguageLabel: false,
        copied: [[inboxText]],
        downloads: ["inbox.tsx"],
        downloadedText: inboxText,
      });
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      anchorClick.mockRestore();
    }
  });

  it("renders single-line non-wrapping file entries with tooltips, file-kind marks, chevron-only folders, and safe basename extensions", async () => {
    const longFile = "very-long-invoice-reconciliation-controller-service.tsx";
    await shown("builder", 2, {
      2: {
        "grasp.config.ts": appV2,
        [`src/routes/${longFile}`]: inboxText,
        "data/settings.json": '{"ok":true}\n',
        "v1.0/Makefile": "all:\n\techo ok\n",
        "src/.gitignore": "dist\n",
      },
    });

    const fileEntry = named(entries, longFile);
    const fileLabel = fileEntry?.querySelector<HTMLElement>(
      '[data-slot="tree-label"]'
    );
    const jsonEntry = named(entries, "settings.json");
    const folderRow = named(entries, "src")?.querySelector(
      ':scope > [data-slot="code-tree-row"]'
    );

    await press(named(entries, "Makefile"));
    const makefileLanguage = document.querySelector<HTMLElement>(
      'section[aria-label^="Code of"] code'
    )?.dataset.language;

    await press(named(entries, ".gitignore"));
    const gitignoreLanguage = document.querySelector<HTMLElement>(
      'section[aria-label^="Code of"] code'
    )?.dataset.language;

    expect({
      longFileTitle: fileLabel?.getAttribute("title"),
      tsxMark: fileEntry?.textContent.includes("TSX"),
      jsonMark: jsonEntry?.textContent.includes("{}"),
      folderSvgCount: folderRow?.querySelectorAll("svg").length,
      makefileLanguage,
      gitignoreLanguage,
    }).toStrictEqual({
      longFileTitle: longFile,
      tsxMark: true,
      jsonMark: true,
      folderSvgCount: 1,
      makefileLanguage: "text",
      gitignoreLanguage: "text",
    });
  });
});
