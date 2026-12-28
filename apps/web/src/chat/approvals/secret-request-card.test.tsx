// @vitest-environment happy-dom
import type { ChatsApi } from "@grasp-os/shared/chat";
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
import { afterEach, describe, it, expect, vi } from "vite-plus/test";

import { withSessionOn } from "../../testing/test-core.ts";
import { SecretRequestCard } from "./secret-request-card.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
let root: Root | undefined;
const render = async (readOutside: boolean) => {
  const chats = {
    submitSecret: vi.fn<ChatsApi["submitSecret"]>(
      async () => await Promise.resolve({ key: "…9999" })
    ),
    declineSecret: vi.fn<ChatsApi["declineSecret"]>(async () => {
      await Promise.resolve();
    }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SecretRequestCard
          chatId="chat"
          request={{
            target: "example",
            label: "Connect",
            reason: "Read orders",
            state: "pending",
            readOutside,
            callId: "call",
            helpUrl: "https://help.example.com/key",
            fields: [{ name: "key", label: "API key", secret: true }],
          }}
        />
      ),
    }),
    history: createMemoryHistory(),
    context: { core: { withSession: withSessionOn({ chats }) } },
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
  return chats;
};
const button = (text: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (b) =>
      b.textContent.trim() === text ||
      b.getAttribute("aria-label") === text ||
      b.querySelector("[aria-label]")?.getAttribute("aria-label") === text
  );
  if (!found) {
    throw new Error(`Missing ${text}: ${document.body.textContent}`);
  }
  return found;
};
describe("a private chat request", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("names the help host, masks until revealed and saves only once", async () => {
    const chats = await render(false);
    const key = document.querySelector<HTMLInputElement>(
      "input[type=password]"
    );
    if (!key) {
      throw new Error("Missing password control");
    }
    expect({
      autocomplete: key.autocomplete,
      host: document.querySelector("a")?.textContent,
    }).toStrictEqual({ autocomplete: "off", host: "help.example.com" });
    act(() => {
      button("Show password").click();
    });
    expect(key.type).toBe("text");
    act(() => {
      button("Hide password").click();
    });
    expect(key.type).toBe("password");
    await act(async () => {
      key.value = "sk-canary-SECRET-9999";
      const save = button("Save securely");
      save.click();
      save.click();
      await Promise.resolve();
    });
    expect(chats.submitSecret.mock.calls).toStrictEqual([
      ["chat", "call", "example", { key: "sk-canary-SECRET-9999" }],
    ]);
    expect(document.body.textContent).toContain("…9999");
  });

  it("warns without linking after an external read and declines without submitting", async () => {
    const chats = await render(true);
    expect(document.body.textContent).toContain(
      "This chat read external content"
    );
    expect(document.querySelector("a")).toBeNull();
    await act(async () => {
      button("Decline").click();
      await Promise.resolve();
    });
    expect(chats.declineSecret.mock.calls).toStrictEqual([
      ["chat", "call", "example"],
    ]);
    expect(chats.submitSecret.mock.calls).toStrictEqual([]);
    expect(document.body.textContent).toContain("Request declined");
  });
});
