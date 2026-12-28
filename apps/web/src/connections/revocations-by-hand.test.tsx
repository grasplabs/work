// @vitest-environment happy-dom
import type { RevocationToDo } from "@grasp-os/shared/connections";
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

import type { Loaded } from "../core/load-from-core.tsx";
import { RevocationsByHand } from "./revocations-by-hand.tsx";

// Access at an app Grasp couldn't remove, shown to admins with what to do.
// From the ways it can fail: a warning that silently goes when its read
// fails, as if there were nothing to remove; a former member's access
// left to "ask" someone no longer here.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const toDo = (change: Partial<RevocationToDo> = {}): RevocationToDo => ({
  id: "r1",
  connectionId: "c1",
  provider: "google",
  scope: "personal",
  state: "given_up",
  owedFor: "disconnected",
  since: "2026-10-01T08:00:00.000Z",
  attempts: 9,
  givenUpAt: "2026-10-20T08:00:00.000Z",
  reason: "expired",
  accountName: null,
  ownerUserId: "u1",
  ownerName: "Ada",
  ownerIsMember: true,
  revokeByHand: "https://myaccount.google.com/connections",
  ...change,
});

let root: Root | undefined;

/** The section's text, shown with `loaded`. */
const shown = async (loaded: Loaded<RevocationToDo[]>): Promise<string> => {
  const host = document.createElement("div");
  document.body.append(host);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <RevocationsByHand
          nameOf={() => "Google Workspace"}
          toDos={Promise.resolve(loaded)}
        />
      ),
    }),
    history: createMemoryHistory(),
    // Out of reach, the section reads again once core is back: never, here.
    context: { core: { connected: false, onConnected: () => () => {} } },
  });
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return host.textContent ?? "";
};

describe("the access to remove by hand", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("asks a member to remove it at the app themselves", async () => {
    await expect(shown({ state: "ready", data: [toDo()] })).resolves.toContain(
      "Ask Ada to remove Grasp"
    );
  });

  it("says of each whether Grasp still tries it, and how often, or gave it up, and since what; a shared one by its account", async () => {
    const text = await shown({
      state: "ready",
      data: [
        toDo({
          state: "stuck",
          givenUpAt: null,
          attempts: 9,
          owedFor: "disconnected",
        }),
        toDo({
          id: "r2",
          scope: "shared",
          ownerUserId: null,
          ownerName: null,
          accountName: "mailbox@acme.test",
          owedFor: "needs_reauth",
        }),
      ],
    });

    expect({
      stuck: text.includes("Still trying · 9 tries"),
      disconnected: text.includes("Disconnected on"),
      givenUp: text.includes("Given up"),
      reauth: text.includes("Asked to connect again on"),
      shared: [
        "Google Workspace, shared: mailbox@acme.test",
        "signed in as mailbox@acme.test.",
      ].every((words) => text.includes(words)),
      // Where it goes, as the app's sign-in declares it.
      links: [...document.querySelectorAll("a")].map((link) =>
        link.getAttribute("href")
      ),
    }).toStrictEqual({
      stuck: true,
      disconnected: true,
      givenUp: true,
      reauth: true,
      shared: true,
      links: [
        "https://myaccount.google.com/connections",
        "https://myaccount.google.com/connections",
      ],
    });
  });

  it("sends them where the app's sign-in says its access is removed, and else to the app's settings", async () => {
    // None declared, or a connect from before it was sent: the same.
    const { revokeByHand: _declared, ...undeclared } = toDo({ id: "r2" });
    const text = await shown({
      state: "ready",
      data: [toDo(), undeclared],
    });
    expect({
      declared: text.includes(
        "Ask Ada to remove Grasp at myaccount.google.com/connections"
      ),
      undeclared: text.includes(
        "Ask Ada to remove Grasp's access in Google Workspace's settings for connected apps."
      ),
    }).toStrictEqual({ declared: true, undeclared: true });
  });

  it("names a connector that was removed as it was called, and a shared one with no account by that alone", async () => {
    const { revokeByHand: _declared, ...undeclared } = toDo({
      provider: "mcp_0123456789abcdef0123456789abcdef",
      name: "Planner",
      scope: "shared",
      ownerUserId: null,
      ownerName: null,
      reason: "removed",
    });
    const text = await shown({ state: "ready", data: [undeclared] });
    expect({
      named: text.includes("Planner"),
      shared: text.includes("shared:"),
      where: text.includes(
        "Remove Grasp's access in Planner's settings for connected apps."
      ),
    }).toStrictEqual({ named: true, shared: false, where: true });
  });

  it("sends a former member's, their name still known, to the app's admin settings", async () => {
    const text = await shown({
      state: "ready",
      data: [toDo({ ownerIsMember: false })],
    });
    expect({
      former: text.includes("former member"),
      ask: text.includes("Ask Ada"),
    }).toStrictEqual({ former: true, ask: false });
  });

  it("says it couldn't be read, rather than showing nothing", async () => {
    const text = await shown({ state: "offline" });
    expect({
      section: text.includes("Access to remove by hand"),
      unreachable: text.includes("can't be reached"),
    }).toStrictEqual({ section: true, unreachable: true });
  });

  it("shows nothing while there is nothing to remove", async () => {
    await expect(shown({ state: "ready", data: [] })).resolves.toBe("");
  });
});
