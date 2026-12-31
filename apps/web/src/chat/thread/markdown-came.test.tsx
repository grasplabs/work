// @vitest-environment happy-dom
import { setImmediate } from "node:timers/promises";

import type { ChatMessage } from "@grasp-os/shared/chat";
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
import { describe, expect, it, vi } from "vite-plus/test";

import { ChatThread } from "./thread.tsx";

// The first answer a page draws, in a file of its own: only then has what
// draws Markdown not come yet.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const at = "2026-12-17T09:00:00.000Z";
const url = "https://www.nato.int/news/1";
const messages: ChatMessage[] = [
  { id: 1, role: "user", text: "What happened?", at },
  {
    id: 2,
    role: "assistant",
    text: "",
    code: [],
    tools: [{ callId: "a", tool: "webSearch", codeBefore: 0, input: {} }],
    end: "done",
    at,
  },
  {
    id: 3,
    role: "result",
    callId: "a",
    text: "{}",
    failed: false,
    at,
    webSources: [{ title: "Talks", url, host: "www.nato.int" }],
  },
];
const text = `They met ([NATO](${url})), up [20%](${url}) on last year`;

describe(ChatThread, () => {
  it("shows a first answer's words, never its source, until its numbers can be drawn", async () => {
    // With less motion all there is shows at once, not word by word.
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
    const host = document.createElement("div");
    document.body.append(host);
    const shown: string[] = [];
    const note = () => {
      const words = host.querySelector(
        '[data-slot="message-response"]'
      )?.textContent;
      if (words !== undefined && words !== shown.at(-1)) {
        shown.push(words);
      }
    };
    new MutationObserver(note).observe(host, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <ChatThread
            chatId="chat"
            held={new Map()}
            loaded
            messages={messages}
            modelWait={null}
            onRetry={undefined}
            partial={{ text, reasoning: "", code: [], tools: [] }}
            running
            sourceNames={new Map()}
            tools={[]}
          />
        ),
      }),
      history: createMemoryHistory(),
      context: { core: {} },
    });
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
      await router.load();
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await setImmediate();
      });
      expect(shown.at(-1)).toContain("met 1");
    });
    act(() => {
      root.unmount();
    });

    expect(shown).toStrictEqual([
      "They met , up 20% on last year",
      "They met 1, up 20%1 on last year",
    ]);
  });
});
