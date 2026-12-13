// @vitest-environment happy-dom
import type {
  ClearCachesResult,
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
// over RPC (the boundary from the web app), faked: a count answers with
// what is stored, and clearing the caches deletes what may be deleted of
// them, so what the page shows after is what core holds.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const gigabyte = 1_000_000_000;

/** Storage holding `parts`' bytes (every other part empty), `reclaimable` of the caches clearable. */
const summaryOf = (
  parts: Partial<Record<StorageCategoryId, number>>,
  reclaimable: number,
  { truncated = false }: { truncated?: boolean } = {}
): OrgStorageSummary => {
  const categories = storageCategoryIds.map((id): StorageCategory => {
    const bytes = parts[id] ?? 0;
    let count = 0;
    if (bytes > 0) {
      count = id === "workspace_db" ? 1 : 12;
    }
    return {
      id,
      bytes,
      count,
      reclaimableBytes: id === "caches" ? reclaimable : 0,
    };
  });
  return {
    totalBytes: categories.reduce((sum, { bytes }) => sum + bytes, 0),
    reclaimableCacheBytes: reclaimable,
    scannedAt: "2026-12-10T09:00:00.000Z",
    truncated,
    categories,
  };
};

/** Core's org settings, holding `stored`, and how often each call was asked. */
const fakeSettings = (stored: OrgStorageSummary) => {
  const asked = { storage: 0, clearCaches: 0 };
  let current = stored;
  const orgSettings = {
    storage: async (): Promise<OrgStorageSummary> => {
      await Promise.resolve();
      asked.storage += 1;
      return current;
    },
    clearCaches: async (): Promise<ClearCachesResult> => {
      await Promise.resolve();
      asked.clearCaches += 1;
      const freedBytes = current.reclaimableCacheBytes;
      const caches = current.categories.find(({ id }) => id === "caches");
      current = summaryOf(
        Object.fromEntries(
          current.categories.map(({ id, bytes }) => [
            id,
            id === "caches" ? bytes - (caches?.reclaimableBytes ?? 0) : bytes,
          ])
        ),
        0,
        { truncated: current.truncated }
      );
      return {
        freedBytes,
        deletedCount: freedBytes > 0 ? 3 : 0,
        storage: current,
      };
    },
  };
  return { session: { orgSettings }, asked };
};

let root: Root | undefined;

/** The page on what `session` holds. */
const shown = async (
  session: ReturnType<typeof fakeSettings>["session"]
): Promise<void> => {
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

  it("shows what is stored, part by part, with its scope note and no pricing", async () => {
    const { session } = fakeSettings(
      summaryOf(
        {
          brain_sources: 120 * gigabyte,
          caches: 4 * gigabyte,
          workspace_db: 2 * gigabyte,
        },
        3 * gigabyte
      )
    );
    await shown(session);
    const legend = [...document.querySelectorAll("li button")].map(wordsOf);
    expect({
      total: text().includes("126 GB stored"),
      files: text().includes("24 files stored across your deployment"),
      legend,
      reclaim: text().includes(
        "Caches are using 3 GB. Apps and voice rebuild them automatically when needed."
      ),
      scope: text().includes(
        "Counts stored files, Brain files and index, the audit archive, and the main database. Chat conversations and the Brain's own database aren't counted."
      ),
      hasEuro: text().includes("€"),
      hasPlanLimit: text().includes("500 GB"),
    }).toStrictEqual({
      total: true,
      files: true,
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
      reclaim: true,
      scope: true,
      hasEuro: false,
      hasPlanLimit: false,
    });
  });

  it("says what a part holds while it is pointed at, and keeps it when pressed, without single-file sizes", async () => {
    const { session } = fakeSettings(
      summaryOf({ chat_files: 8 * gigabyte }, 0)
    );
    await shown(session);
    const chat = [...document.querySelectorAll("li button")].find((each) =>
      each.textContent?.startsWith("Chat attachments")
    );
    await act(async () => {
      chat?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    const pointed = text().includes("Chat attachments · 8 GB · 12 files");
    const hasLargest = text().includes("Largest");
    await act(async () => {
      chat?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const left = text().includes("Chat attachments · 8 GB");
    await press("Chat attachments8 GB");
    expect({
      pointed,
      hasLargest,
      left,
      pinned: text().includes("Chat attachments · 8 GB · 12 files"),
      pressed: chat?.getAttribute("aria-pressed"),
    }).toStrictEqual({
      pointed: true,
      hasLargest: false,
      left: false,
      pinned: true,
      pressed: "true",
    });
  });

  it("marks every figure as a minimum and explains next steps when the scan was cut off", async () => {
    const { session } = fakeSettings(
      summaryOf(
        { brain_sources: 200 * gigabyte, caches: 5 * gigabyte },
        4 * gigabyte,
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
      "Brain sources · At least 200 GB · at least 12 files"
    );
    await act(async () => {
      brain?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const legend = [...document.querySelectorAll("li button")].map(wordsOf);
    expect({
      total: text().includes("At least 205 GB stored"),
      idle: text().includes("At least 24 files counted across your deployment"),
      focused,
      note: text().includes(
        "Only the first 50,000 files per storage area were counted, so every figure here is a minimum. Clear caches or remove unused files and rescan, or contact Grasp for a full count."
      ),
      caches: text().includes(
        "Caches are using at least 4 GB. Apps and voice rebuild them automatically when needed."
      ),
      everyLegendHasAtLeast: legend.every((row) => row.includes("At least ")),
    }).toStrictEqual({
      total: true,
      idle: true,
      focused: true,
      note: true,
      caches: true,
      everyLegendHasAtLeast: true,
    });
  });

  it("clears the caches, says what it freed, and has nothing more to clear", async () => {
    const { session, asked } = fakeSettings(
      summaryOf(
        { app_files: 40 * gigabyte, caches: 6 * gigabyte },
        5 * gigabyte
      )
    );
    await shown(session);

    await press("Clear caches");

    expect({
      asked,
      freed: text().includes("Freed 5 GB"),
      total: text().includes("41 GB"),
      nothingLeft: text().includes("Nothing else needs clearing right now."),
      button: buttonNamed("Clear caches"),
    }).toStrictEqual({
      asked: { storage: 1, clearCaches: 1 },
      freed: true,
      total: true,
      nothingLeft: true,
      button: undefined,
    });
  });

  it("counts again on Rescan", async () => {
    const { session, asked } = fakeSettings(summaryOf({}, 0));
    await shown(session);

    await press("Rescan");

    expect({
      asked,
      empty: text().includes("Nothing else needs clearing right now."),
    }).toStrictEqual({ asked: { storage: 2, clearCaches: 0 }, empty: true });
  });
});
