// @vitest-environment happy-dom
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { activeChat, forgetActiveChats } from "../chat/active-chat.ts";
import { closeChat, resetChatLayout } from "../chat/chat-layout.ts";
import { ChatPanel } from "../chat/chat-panel.tsx";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { Route as newWorkflow } from "../routes/_shell.workflows.new.tsx";
import { withSessionOn } from "../testing/test-core.ts";
import { wordsOf } from "../testing/test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await newWorkflow.options.component?.preload?.();

let root: Root | undefined;

const settle = async () => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The chat beside the page, as the frame holds it. */
const Dock = () => (useGlobalChat().available ? <ChatPanel /> : null);

const show = async (models: readonly string[] = ["openai/gpt-5"]) => {
  const created: string[] = [];
  const edited: { id: string; source: string }[] = [];
  const session = {
    chats: {
      offered: async () => await Promise.resolve({ models, efforts: {} }),
    },
    workflowResources: {
      create: async (_name: string, title: string) => {
        created.push(title);
        return await Promise.resolve({ id: "made" });
      },
      edit: async (id: string, { source }: { source: string }) => {
        edited.push({ id, source });
        return await Promise.resolve({ revision: 1 });
      },
    },
  };
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    id: "_shell",
    getParentRoute: () => top,
    beforeLoad: () => ({
      identity: { role: "builder", userId: "person", name: "Sam" },
    }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
          <Dock />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const location = { path: "/workflows/new", getParentRoute: () => shell };
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        // SAFETY: the path and parent the generated route tree assigns.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        newWorkflow.update(location as never),
        createRoute({
          getParentRoute: () => shell,
          path: "/workflows/$workflow",
          component: () => <h1>Its canvas</h1>,
        }),
      ]),
    ]),
    context: { core: { withSession: withSessionOn(session) } },
    history: createMemoryHistory({ initialEntries: ["/workflows/new"] }),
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
  await settle();
  return { router, created, edited };
};

const buttonNamed = (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (item) => wordsOf(item) === name
  );
  if (button === undefined) {
    throw new Error(`Missing button ${name}: ${document.body.textContent}`);
  }
  return button;
};

const press = async (name: string) => {
  await act(async () => {
    const button = buttonNamed(name);
    button.focus();
    button.click();
    await Promise.resolve();
  });
  await settle();
};

const chatNow = () => ({
  open: document.querySelector('[data-slot="chat-panel"][data-open]') !== null,
  boxes: document.querySelectorAll('[role="textbox"]').length,
  inBox: document.activeElement?.getAttribute("role") === "textbox",
  chat: activeChat(),
});

describe("New workflow", () => {
  afterEach(async () => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    forgetActiveChats();
    resetChatLayout();
    localStorage.clear();
    sessionStorage.clear();
    await settle();
  });

  it("takes the person to the one chat's box, whether the chat is open or closed, without starting a chat", async () => {
    await show();
    const there = { open: true, boxes: 1, inBox: true, chat: undefined };
    await press("Describe in chat");
    expect(chatNow()).toStrictEqual(there);

    act(() => {
      closeChat();
    });
    await settle();
    expect(chatNow().open).toBeFalsy();
    await press("Describe in chat");
    expect(chatNow()).toStrictEqual(there);
  });

  it("offers no way to a box that is off, and still a start by hand, without an AI provider", async () => {
    await show([]);

    expect({
      describe: buttonNamed("Describe in chat").disabled,
      scratch: buttonNamed("Start from scratch").disabled,
    }).toStrictEqual({ describe: true, scratch: false });
  });

  it("makes the example under the name its button gives it, and opens it", async () => {
    const { router, created, edited } = await show();
    await press("Try an example: Draft customer replies");

    expect({
      created,
      edited: edited.map(({ id }) => id),
      at: router.state.location.pathname,
    }).toStrictEqual({
      created: ["Draft customer replies"],
      edited: ["made"],
      at: "/workflows/made",
    });
  });
});
