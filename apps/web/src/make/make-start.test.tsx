// @vitest-environment happy-dom
import type { ChatQuestion } from "@grasp-os/shared/chat";
import type { Identity } from "@grasp-os/shared/rpc";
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
import { ChatFooter } from "../chat/chat-body.tsx";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { Route as apps } from "../routes/_shell.apps.index.tsx";
import { Route as newApp } from "../routes/_shell.apps.new.tsx";
import { Route as workflows } from "../routes/_shell.workflows.index.tsx";
import { withSessionOn } from "../test-core.ts";
import { wordsOf } from "../test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await Promise.all([
  apps.options.component?.preload?.(),
  newApp.options.component?.preload?.(),
  workflows.options.component?.preload?.(),
]);

let root: Root | undefined;

// Only the docked workspace has its box in the panel.
const Dock = () => {
  const chat = useGlobalChat();
  return chat.stage.card ? <ChatFooter chat={chat} listening /> : null;
};

const settle = async () => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const show = async (path: string, role: Identity["role"]) => {
  const sent: { id: string; question: ChatQuestion }[] = [];
  let reads = 0;
  const session = {
    apps: { overview: async () => await Promise.resolve([]) },
    workflows: { overview: async () => await Promise.resolve([]) },
    workflowResources: { list: async () => await Promise.resolve([]) },
    opportunities: {
      list: async () => {
        reads += 1;
        return await Promise.resolve([]);
      },
    },
    chats: {
      offered: async () =>
        await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        await Promise.resolve();
      },
      watch: async () => await Promise.withResolvers<never>().promise,
      summary: async () => await Promise.withResolvers<never>().promise,
    },
  };
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    id: "_shell",
    getParentRoute: () => top,
    beforeLoad: () => ({ identity: { role, userId: "person", name: "Sam" } }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
          <Dock />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const chat = createRoute({
    path: "chats/$chatId",
    getParentRoute: () => shell,
    component: () => "Chat",
  });
  const place = (route: string) => {
    const location = { path: route, getParentRoute: () => shell };
    // SAFETY: these are the paths and parent assigned by the generated route tree.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return location as never;
  };
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        apps.update(place("/apps/")),
        workflows.update(place("/workflows/")),
        newApp.update(place("/apps/new")),
        chat,
      ]),
    ]),
    context: { core: { withSession: withSessionOn(session) } },
    history: createMemoryHistory({ initialEntries: [path] }),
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
  return { router, sent, reads: () => reads };
};

const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (item) => wordsOf(item) === name || item.getAttribute("aria-label") === name
  );
  if (button === undefined) {
    throw new Error(`Missing button ${name}: ${document.body.textContent}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settle();
};

const promptBox = () => {
  const box = document.querySelector('[role="textbox"]');
  if (box === null) {
    throw new Error("Missing composer");
  }
  return box;
};

const submit = async () => {
  await act(async () => {
    promptBox().closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

describe("making an App or a workflow", () => {
  afterEach(async () => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
    await settle();
  });

  it("starts an App chat from a builder's own words and keeps the full blueprint picker available", async () => {
    const { router, reads, sent } = await show("/apps", "builder");
    expect(document.querySelector('a[href="/?make=app"]')?.textContent).toBe(
      "Build new app"
    );
    expect(reads()).toBe(0);
    act(() => {
      typeInPrompt(promptBox(), "Track estimates");
    });
    await submit();
    expect(sent[0]?.question).toMatchObject({
      text: "Track estimates",
      start: { make: { kind: "app" } },
    });
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it("lets an admin edit an App idea without requesting Brain proposals or overwriting their edit", async () => {
    const { sent, reads } = await show("/apps", "admin");
    await press("Track invoice approvals");
    await press("Track open quotes");
    expect(promptBox().textContent).toContain("every open quote");
    act(() => {
      typeInPrompt(promptBox(), " Include VAT.");
    });
    await press("Onboard new hires");
    expect(sent).toHaveLength(0);
    expect(reads()).toBe(0);
    await submit();
    expect(sent[0]?.question.text).toContain("every open quote");
    expect(sent[0]?.question.text).toContain("Include VAT.");
  });

  it("lets an admin review a workflow example without requesting Brain proposals and keeps Runs available", async () => {
    const { sent, reads, router } = await show("/workflows", "admin");
    expect({
      runs: document
        .querySelector('a[href="/workflows/runs"]')
        ?.textContent?.includes("Runs"),
      make: document
        .querySelector('a[href="/?make=workflow"]')
        ?.textContent?.includes("Make something"),
    }).toStrictEqual({ runs: true, make: true });
    await press("Onboard a new hire");
    expect(promptBox().textContent).toContain("first-week plan");
    expect({ reads: reads(), sent }).toStrictEqual({ reads: 0, sent: [] });
    await submit();
    expect(sent[0]?.question).toMatchObject({
      text: "Onboard a new hire: laptop, accounts and a first-week plan.",
      start: { make: { kind: "workflow" } },
    });
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it("explains how to start on the canvas and keeps the chosen idea editable until sent", async () => {
    const { sent, router } = await show("/apps/new", "builder");
    expect(document.body.textContent).toContain(
      "Describe your App in chat to get a plan you can review."
    );
    await press("Onboard new hires");
    expect(promptBox().textContent).toContain("their checklist");
    expect(sent).toHaveLength(0);
    act(() => {
      typeInPrompt(promptBox(), " Include payroll.");
    });
    await submit();
    expect(sent[0]?.question.text).toContain("Include payroll.");
    expect({
      kind: sent[0]?.question.start?.make?.kind,
      href: router.state.location.href,
      personal: activeChat("chat"),
    }).toStrictEqual({
      kind: "app",
      href: `/apps/new?chat=${sent[0]?.id}`,
      personal: undefined,
    });
  });

  it("returns to the single App starter when leaving the canvas with a previously closed panel", async () => {
    const { router } = await show("/apps/new", "builder");
    expect(promptBox()).toBeTruthy();
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await settle();
    expect(document.body.textContent).toContain("Build your first App");
    expect(document.querySelectorAll('[role="textbox"]')).toHaveLength(1);
  });

  it("resumes the chat in the address, leaving the personal chat alone", async () => {
    const { sent } = await show("/apps/new?chat=existing", "builder");
    expect(activeChat()).toBe("existing");
    expect(document.body.textContent).toContain("Continue in chat.");
    expect(sent).toHaveLength(0);
  });

  it("takes a reader back to the Apps they can open", async () => {
    const { router } = await show("/apps/new", "user");
    expect(router.state.location.pathname).toBe("/apps");
    expect(document.body.textContent).toContain("No Apps yet");
  });
});
