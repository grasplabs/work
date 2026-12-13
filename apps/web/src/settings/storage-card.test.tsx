// @vitest-environment happy-dom
import type {
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { StorageSettings } from "./storage-card.tsx";

// Settings › Storage against core's org settings as the page reaches them
// over RPC (the boundary from the web app), faked: a read-only count
// answers with what is stored.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const gigabyte = 1_000_000_000;

/** Storage holding `parts`' bytes (every other part empty), with optional per-part counts. */
const summaryOf = (
  parts: Partial<Record<StorageCategoryId, number>>,
  {
    truncated = false,
    scannedAt = "2026-12-10T09:00:00.000Z",
    counts = {},
  }: {
    truncated?: boolean;
    scannedAt?: string;
    counts?: Partial<Record<StorageCategoryId, number>>;
  } = {}
): OrgStorageSummary => {
  const categories = storageCategoryIds.map((id): StorageCategory => {
    const bytes = parts[id] ?? 0;
    let count = counts[id] ?? 0;
    if (counts[id] === undefined && bytes > 0) {
      count = id === "workspace_db" ? 1 : 12;
    }
    return { id, bytes, count };
  });
  return {
    totalBytes: categories.reduce((sum, { bytes }) => sum + bytes, 0),
    scannedAt,
    truncated,
    categories,
  };
};

/** Core's org settings, returning successive snapshots on each read. */
const fakeSettings = (
  ...snapshots: [OrgStorageSummary, ...OrgStorageSummary[]]
) => {
  const asked = { storage: 0 };
  const orgSettings = {
    storage: async (): Promise<OrgStorageSummary> => {
      await Promise.resolve();
      const index = Math.min(asked.storage, snapshots.length - 1);
      asked.storage += 1;
      return snapshots[index] ?? snapshots[0];
    },
  };
  return { session: { orgSettings }, asked };
};

let root: Root | undefined;

/** Mounts the page on what `session` holds and returns its router for revalidation. */
const shown = async (session: ReturnType<typeof fakeSettings>["session"]) => {
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({
    loader: async () => await session.orgSettings.storage(),
    component: () => <StorageSettings initial={rootRoute.useLoaderData()} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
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
  return router;
};

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** An element's words as a screen reader hears them: what is hidden from it left out. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name
  );

const press = async (name: string): Promise<void> => {
  const button = buttonNamed(name);
  if (button === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

const text = (): string => wordsOf(document.body);

describe("Settings › Storage", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("shows what is stored, part by part, including the database and zero-byte stored items", async () => {
    const { session } = fakeSettings(
      summaryOf(
        {
          brain_sources: 120 * gigabyte,
          caches: 4 * gigabyte,
          workspace_db: 2 * gigabyte,
        },
        { counts: { workflow_files: 1 } }
      )
    );
    await shown(session);
    const workflow = [...document.querySelectorAll("li button")].find((each) =>
      each.textContent?.startsWith("Workflow files")
    );
    await act(async () => {
      workflow?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    const zeroByteItem = text().includes(
      "Workflow files · 0 bytes · 1 stored item"
    );
    await act(async () => {
      workflow?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const legend = [...document.querySelectorAll("li button")].map(wordsOf);
    expect({
      total: text().includes("126 GB stored"),
      // 12 brain_sources + 12 caches + 1 workflow_files (0 bytes) + 1 workspace_db
      items: text().includes("26 stored items across your deployment"),
      zeroByteItem,
      legend,
      scope: text().includes(
        "Counts stored items across files, Brain sources and index, the audit archive, and the main database. Chat conversations and the Brain's own database aren't counted."
      ),
    }).toStrictEqual({
      total: true,
      items: true,
      zeroByteItem: true,
      legend: [
        "Brain sources120 GB",
        "Brain index0 bytes",
        "App files0 bytes",
        "Workflow files0 bytes",
        "Chat attachments0 bytes",
        "Caches4 GB",
        "Apps and releases0 bytes",
        "Audit archive0 bytes",
        "Database2 GB",
      ],
      scope: true,
    });
  });

  it("says what a part holds while it is pointed at, restores status on blur, and keeps it when pressed", async () => {
    const { session } = fakeSettings(summaryOf({ chat_files: 8 * gigabyte }));
    await shown(session);
    const chat = [...document.querySelectorAll("li button")].find((each) =>
      each.textContent?.startsWith("Chat attachments")
    );
    await act(async () => {
      chat?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    const pointed = text().includes(
      "Chat attachments · 8 GB · 12 stored items"
    );
    await act(async () => {
      chat?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const restored = text().includes("12 stored items across your deployment");
    await press("Chat attachments8 GB");
    expect({
      pointed,
      restored,
      pinned: text().includes("Chat attachments · 8 GB · 12 stored items"),
      pressed: chat?.getAttribute("aria-pressed"),
    }).toStrictEqual({
      pointed: true,
      restored: true,
      pinned: true,
      pressed: "true",
    });
  });

  it("rounds minima down and explains incomplete scans without a fixed cutoff, keeping Database exact", async () => {
    const { session } = fakeSettings(
      summaryOf(
        {
          brain_sources: 1_060_000_000,
          caches: 999_960_000,
          workspace_db: 2_060_000_000,
        },
        { truncated: true }
      )
    );
    await shown(session);
    const brain = [...document.querySelectorAll("li button")].find((each) =>
      each.textContent?.startsWith("Brain sources")
    );
    await act(async () => {
      brain?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    const focused = text().includes(
      "Brain sources · At least 1 GB · at least 12 stored items"
    );
    await act(async () => {
      brain?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const database = [...document.querySelectorAll("li button")].find((each) =>
      each.textContent?.startsWith("Database")
    );
    await act(async () => {
      database?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    const focusedDatabase = text().includes("Database · 2.1 GB");
    await act(async () => {
      database?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const legend = [...document.querySelectorAll("li button")].map(wordsOf);
    expect({
      total: text().includes("At least 4.1 GB stored"),
      idle: text().includes(
        "At least 25 stored items counted across your deployment"
      ),
      focused,
      focusedDatabase,
      note: text().includes(
        "Some stored items couldn't be counted, so every figure here is a minimum. Rescan later, or contact Grasp for a full count."
      ),
      brainRow: legend.includes("Brain sourcesAt least 1 GB"),
      cachesRow: legend.includes("CachesAt least 999.9 MB"),
      databaseRow: legend.includes("Database2.1 GB"),
      nonDbLegendsHaveAtLeast: legend
        .filter((row) => !row.startsWith("Database"))
        .every((row) => row.includes("At least ")),
    }).toStrictEqual({
      total: true,
      idle: true,
      focused: true,
      focusedDatabase: true,
      note: true,
      brainRow: true,
      cachesRow: true,
      databaseRow: true,
      nonDbLegendsHaveAtLeast: true,
    });
  });

  it("updates numbers and truncation warning when the route revalidates after an earlier rescan", async () => {
    const first = summaryOf(
      { app_files: 10 * gigabyte },
      { scannedAt: "2026-12-10T09:00:00.000Z" }
    );
    const rescanned = summaryOf(
      { app_files: 15 * gigabyte },
      { scannedAt: "2026-12-10T09:05:00.000Z" }
    );
    const revisited = summaryOf(
      { app_files: 20 * gigabyte, workspace_db: 2 * gigabyte },
      { truncated: true, scannedAt: "2026-12-10T09:10:00.000Z" }
    );
    const { session, asked } = fakeSettings(first, rescanned, revisited);
    const router = await shown(session);

    await press("Rescan");
    const afterRescan = text().includes("15 GB stored");

    await act(async () => {
      await router.invalidate();
    });
    await settled();

    expect({
      asked,
      afterRescan,
      afterRevisitTotal: text().includes("At least 22 GB stored"),
      afterRevisitItems: text().includes(
        "At least 13 stored items counted across your deployment"
      ),
      afterRevisitWarning: text().includes(
        "Some stored items couldn't be counted, so every figure here is a minimum. Rescan later, or contact Grasp for a full count."
      ),
    }).toStrictEqual({
      asked: { storage: 3 },
      afterRescan: true,
      afterRevisitTotal: true,
      afterRevisitItems: true,
      afterRevisitWarning: true,
    });
  });
});
