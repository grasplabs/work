// @vitest-environment happy-dom
import type { DirectoryReadFailure } from "@grasp-os/shared/directory";
import type { DirectoryRead } from "@grasp-os/shared/members";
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

import { DirectoryReads } from "./directory-reads.tsx";

// Settings › Members' Directory card as an admin reads it while the daily
// reads fail, against core's `members.directoryReads`, faked: what it
// tells them to do about each kind of failure.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** What the card says while the reads fail with `code`. */
const saidOf = async (code: DirectoryReadFailure): Promise<string> => {
  const read: DirectoryRead = {
    provider: "microsoft-directory",
    readAt: "2026-11-01T09:00:00.000Z",
    people: 12,
    disabled: 0,
    failure: { code, at: "2026-11-02T09:00:00.000Z" },
    deletedFailure: null,
  };
  const session = {
    members: { directoryReads: async () => await Promise.resolve([read]) },
  };
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: DirectoryReads }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
  const said = host.querySelector('[role="alert"]')?.textContent ?? "";
  act(() => {
    root?.unmount();
  });
  root = undefined;
  return said;
};

describe("Settings › Members › Directory, while its reads fail", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
  });

  it("asks to connect again only where the connection fails, to contact support about a directory too large, and else says Grasp tries again", async () => {
    await expect(saidOf("directory.not_connected")).resolves.toContain(
      "Connect it again with an admin account of your directory."
    );
    await expect(saidOf("directory.too_large")).resolves.toContain(
      "more people than Grasp can read at once. Contact Grasp support."
    );
    await expect(saidOf("directory.throttled")).resolves.toContain(
      "Grasp tries again every 15 minutes."
    );
  });
});
