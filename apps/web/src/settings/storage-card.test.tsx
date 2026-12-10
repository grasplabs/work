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
  reclaimable: number
): OrgStorageSummary => {
  const categories = storageCategoryIds.map((id): StorageCategory => ({
    id,
    bytes: parts[id] ?? 0,
    count: (parts[id] ?? 0) > 0 ? 12 : 0,
    largestBytes: Math.round((parts[id] ?? 0) / 4),
    reclaimableBytes: id === "caches" ? reclaimable : 0,
  }));
  return {
    includedBytes: 500 * gigabyte,
    overageStepBytes: 100 * gigabyte,
    overageStepEur: 200,
    totalBytes: categories.reduce((sum, { bytes }) => sum + bytes, 0),
    reclaimableCacheBytes: reclaimable,
    scannedAt: "2026-12-10T09:00:00.000Z",
    truncated: false,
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
        0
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

const text = (): string => document.body.textContent ?? "";

describe("Settings › Storage", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says what is stored against the plan, part by part", async () => {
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
      total: text().includes("126 GB"),
      plan: text().includes("of 500 GB used"),
      available: text().includes("374 GB available · Included in your plan"),
      legend,
      reclaim: text().includes(
        "Caches are using 3 GB. Apps and voice rebuild them automatically when needed."
      ),
      overage: text().includes("€200 a month per 100 GB"),
    }).toStrictEqual({
      total: true,
      plan: true,
      available: true,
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
      overage: true,
    });
  });

  it("says what a part holds while it is pointed at, and keeps it when pressed", async () => {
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
    const pointed = text().includes(
      "Chat attachments · 8 GB · 12 files · Largest 2 GB"
    );
    await act(async () => {
      chat?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    const left = text().includes("Chat attachments · 8 GB");
    await press("Chat attachments8 GB");
    expect({
      pointed,
      left,
      pinned: text().includes(
        "Chat attachments · 8 GB · 12 files · Largest 2 GB"
      ),
      pressed: chat?.getAttribute("aria-pressed"),
    }).toStrictEqual({
      pointed: true,
      left: false,
      pinned: true,
      pressed: "true",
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
      freed: text().includes("Freed 5 GB · 459 GB available"),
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
