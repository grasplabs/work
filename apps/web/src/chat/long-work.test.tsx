// @vitest-environment happy-dom
import type { ChatDocumentWritten, ChatMessage } from "@grasp-os/shared/chat";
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

import { ChatThread } from "./thread.tsx";

// Work that takes a while, in the chat's thread: the steps as they stand
// now, and the documents it wrote, to open and to save.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const at = "2026-11-11T09:00:00.000Z";

const asked: ChatMessage = {
  id: 1,
  role: "user",
  text: "Compare our suppliers.",
  at,
};

const replies = (
  id: number,
  text: string,
  documents?: ChatDocumentWritten[]
): ChatMessage => ({
  id,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end: "done",
  ...(documents === undefined ? {} : { calls: true, documents }),
  at,
});

const result = (
  id: number,
  callId: string,
  more: { failed?: boolean; done?: number; waits?: number } = {}
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: "",
  failed: more.failed ?? false,
  at,
  ...(more.done === undefined
    ? {}
    : {
        steps: ["Read the offers", "Ask for the mailbox", "Compare them"].map(
          (text, index) => ({
            text,
            done: index < (more.done ?? 0),
            ...(index === more.waits ? { waits: true } : {}),
          })
        ),
      }),
});

const comparison = (callId: string, markdown: string): ChatDocumentWritten => ({
  callId,
  title: "Suppliers compared",
  markdown,
});

const thread = async (messages: readonly ChatMessage[], running = false) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ChatThread
          chatId="chat-1"
          held={new Map()}
          loaded
          messages={messages}
          onRetry={undefined}
          partial={null}
          running={running}
          sourceNames={new Map()}
          tools={[]}
        />
      ),
    }),
    history: createMemoryHistory(),
    context: { core: {} },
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

const press = async (target: HTMLElement | undefined) => {
  await act(async () => {
    target?.click();
    await Promise.resolve();
  });
};

const openers = () => [
  ...document.querySelectorAll<HTMLElement>(
    'button[aria-label^="Open the document"]'
  ),
];

describe("work that takes a while, in its chat", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("shows its steps once, as they stand now, and which it is at", async () => {
    await thread(
      [
        asked,
        replies(2, ""),
        result(3, "call-1", { done: 0 }),
        replies(4, ""),
        result(5, "call-2", { done: 1, waits: 1 }),
      ],
      true
    );
    const steps = [...document.querySelectorAll('[aria-label="Steps"] > li')];
    expect(
      steps.map((step) => [step.textContent, step.getAttribute("aria-current")])
    ).toStrictEqual([
      ["Read the offers, Done", null],
      ["Ask for the mailbox, Waiting for you", null],
      ["Compare them", "step"],
    ]);
  });

  it("shows a document as it was written last, opens it whole and saves it", async () => {
    const latest = `# Suppliers compared\n\nC is the cheapest.\n\n${"All of it. ".repeat(200)}The end.`;
    await thread([
      asked,
      replies(2, "", [comparison("call-1", "A is the cheapest.")]),
      result(3, "call-1"),
      replies(4, "", [comparison("call-2", latest)]),
      result(5, "call-2"),
      replies(6, "Take C."),
    ]);
    const cards = openers().map((each) => each.textContent);
    const saved: { name: string; text: Promise<string> }[] = [];
    let file: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      file = blob instanceof Blob ? blob : undefined;
      return "blob:document";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function save(this: HTMLAnchorElement) {
        saved.push({
          name: this.download,
          text: file?.text() ?? Promise.resolve(""),
        });
      }
    );
    await press(openers()[0]);
    const dialog = document.querySelector('[role="dialog"]');
    await press(
      [...(dialog?.querySelectorAll("button") ?? [])].find(({ textContent }) =>
        textContent.includes("Markdown")
      )
    );
    expect({
      cards: cards.length,
      starts: cards[0]?.includes("C is the cheapest."),
      whole: dialog?.textContent.includes("The end."),
      // Its title heads it, and isn't said again under it.
      titles: dialog?.textContent.split("Suppliers compared").length,
      saved: await Promise.all(
        saved.map(async ({ name, text }) => [name, await text])
      ),
    }).toStrictEqual({
      cards: 1,
      starts: true,
      whole: true,
      titles: 2,
      saved: [["Suppliers-compared.md", latest]],
    });
  });

  it("shows no document of a call that was cut off or refused", async () => {
    await thread([
      asked,
      replies(2, "", [comparison("call-refused", "Half of")]),
      result(3, "call-refused", { failed: true }),
      replies(4, "", [comparison("call-cut", "Half of")]),
    ]);
    expect(document.body.textContent).toContain("Compare our suppliers.");
    expect(openers()).toHaveLength(0);
  });
});
