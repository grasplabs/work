// @vitest-environment happy-dom
import type { RemovedPerson } from "@grasp-os/shared/members";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withSessionOn } from "../testing/test-core.ts";
import { untilShown } from "../testing/test-dom.ts";
import { RemovedActions } from "./erasures.tsx";

// Settings › Members, someone erased: their old address let in again, and
// what a screen reader hears of it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Bo, erased, whose address is kept out. */
const bo: RemovedPerson = {
  userId: "bo",
  name: "Bo",
  email: null,
  removedAt: "2026-11-02T09:00:00.000Z",
  erasure: {
    requestedAt: "2026-11-03T09:00:00.000Z",
    completedAt: "2026-11-03T09:05:00.000Z",
    areas: [],
  },
  addressKeptOut: true,
};

/** Bo's row, on a core that kept out `kept` alone. */
const shown = async (kept: string): Promise<void> => {
  const session = {
    members: {
      releaseAddress: async (email: string) =>
        await Promise.resolve({ released: email === kept }),
    },
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <RemovedActions person={bo} staff={false} />,
    }),
    history: createMemoryHistory(),
    context: { core: { withSession: withSessionOn(session) } },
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

const press = async (element: Element): Promise<void> => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
    await Promise.resolve();
  });
};

/** What the page's one polite live region says, once it says something. */
const heard = async (): Promise<string> =>
  await vi.waitFor(() => {
    const said = document.querySelector(
      '[data-ui-sdk-announcer=""]'
    )?.textContent;
    if (said === undefined || said === null || said === "") {
      throw new Error("Nothing read out yet");
    }
    return said;
  });

/** Types `email` in the dialog that lets Bo's old address in again, and sends it. */
const release = async (email: string): Promise<void> => {
  await press(await untilShown('[aria-label="Actions for Bo"]'));
  await press(await untilShown('[role="menuitem"]'));
  const field = await untilShown('input[type="email"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, email);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await press(await untilShown('[role="dialog"] button[type="submit"]'));
};

describe("Settings › Members › the address of someone erased", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it.each([
    ["bo@acme.test", "The address can sign in again."],
    ["other@acme.test", "That address wasn’t kept out."],
  ])("says and reads out what became of %s", async (email, words) => {
    await shown("bo@acme.test");
    await release(email);

    expect({
      heard: await heard(),
      shown: document
        .querySelector('[role="dialog"]')
        ?.textContent?.includes(words),
    }).toStrictEqual({ heard: words, shown: true });
  });
});
