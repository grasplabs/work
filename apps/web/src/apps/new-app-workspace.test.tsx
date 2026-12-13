// @vitest-environment happy-dom
import type { ChatQuestion, ChatUpdate } from "@grasp-os/shared/chat";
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

import {
  activeChat,
  forgetActiveChats,
  setActiveChat,
} from "../chat/active-chat.ts";
import { ChatFooter } from "../chat/chat-body.tsx";
import { newAppSlot } from "../chat/chat-subject.ts";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import { draftFor } from "../chat/drafts.ts";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { Route as apps } from "../routes/_shell.apps.index.tsx";
import { Route as newApp } from "../routes/_shell.apps.new.tsx";
import { withSessionOn } from "../test-core.ts";
import { wordsOf } from "../test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await Promise.all([
  apps.options.component?.preload?.(),
  newApp.options.component?.preload?.(),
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

const show = async (
  path: string,
  role: Identity["role"],
  models = Promise.resolve(["openai/gpt-5"])
) => {
  const sent: { id: string; question: ChatQuestion }[] = [];
  let opportunitiesRead = 0;
  let receive: ((update: ChatUpdate) => void) | undefined;
  const session = {
    apps: { overview: async () => await Promise.resolve([]) },
    opportunities: {
      list: async () => {
        opportunitiesRead += 1;
        return await Promise.resolve([]);
      },
    },
    chats: {
      offered: async () => ({ models: await models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        await Promise.resolve();
      },
      watch: async (
        _id: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        receive = onUpdate;
        return await Promise.withResolvers<never>().promise;
      },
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
          <ChatToggle />
          <Dock />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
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
        newApp.update(place("/apps/new")),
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
  return {
    router,
    sent,
    opportunitiesRead: () => opportunitiesRead,
    update: (next: ChatUpdate) => receive?.(next),
  };
};

const buttonNamed = (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (item) => wordsOf(item) === name || item.getAttribute("aria-label") === name
  );
  if (button === undefined) {
    throw new Error(`Missing button ${name}: ${document.body.textContent}`);
  }
  return button;
};

const press = async (name: string) => {
  await act(async () => {
    buttonNamed(name).click();
    await Promise.resolve();
  });
  await settle();
};

const panel = () =>
  document
    .querySelector('[aria-label="Show or hide the chat"]')
    ?.getAttribute("aria-expanded");

const descriptionOf = (element: Element): string =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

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

describe("New app", () => {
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

  it("explains how to start on the canvas and keeps the chosen idea editable until sent", async () => {
    const { sent, router } = await show("/apps/new", "builder");
    expect(wordsOf(document.body)).toContain("Describe your App in chat.");
    await press("Track open quotes");
    await press("Onboard new hires");
    expect(promptBox().textContent).toContain("their checklist");
    expect(sent).toHaveLength(0);
    act(() => {
      typeInPrompt(promptBox(), " Include payroll.");
    });
    await press("Track invoice approvals");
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

  it("keeps linked and clicked ideas out of the draft without an AI provider", async () => {
    const models = Promise.withResolvers<string[]>();
    const { sent } = await show(
      "/apps/new?idea=quote",
      "builder",
      models.promise
    );
    const pill = buttonNamed("Track invoice approvals");
    expect({
      description: descriptionOf(pill),
      ariaDescription: pill.getAttribute("aria-description"),
    }).toStrictEqual({
      description: "Loading models…",
      ariaDescription: null,
    });
    await press("Track invoice approvals");
    expect(draftFor("person", undefined, newAppSlot).text).toBe("");
    await act(async () => {
      models.resolve([]);
      await models.promise;
    });
    await settle();
    act(() => {
      pill.focus();
    });
    expect(document.activeElement).toBe(pill);
    expect({
      description: descriptionOf(pill),
      ariaDescription: pill.getAttribute("aria-description"),
    }).toStrictEqual({
      description: "No AI provider connected.",
      ariaDescription: null,
    });
    await press("Track invoice approvals");
    const starters = [
      "Track invoice approvals",
      "Track open quotes",
      "Onboard new hires",
    ];
    expect({
      off: document.querySelector('[data-slot="no-provider-box"]')?.textContent,
      sent,
      disabled: starters.map(
        (name) => buttonNamed(name).getAttribute("aria-disabled") === "true"
      ),
      draft: draftFor("person", undefined, newAppSlot).text,
    }).toStrictEqual({
      off: "Off until an AI provider is connected",
      sent: [],
      disabled: [true, true, true],
      draft: "",
    });
  });

  it("takes an example from Apps into the box without starting a chat", async () => {
    const { router, sent } = await show("/apps", "builder");
    const example = [...document.links].find((item) =>
      item.textContent.startsWith("Track open quotes")
    );
    await act(async () => {
      example?.click();
      await Promise.resolve();
    });
    await settle();
    expect(router.state.location.href).toBe("/apps/new");
    expect(promptBox().textContent).toContain("every open quote");
    await press("Onboard new hires");
    expect(promptBox().textContent).toContain("their checklist");
    expect(activeChat()).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("ignores an unknown example and keeps an edited draft on a later visit", async () => {
    const { router, sent } = await show("/apps/new?idea=unknown", "builder");
    expect(promptBox().textContent).toBe("");
    act(() => {
      typeInPrompt(promptBox(), "My own plan");
    });
    await act(async () => {
      await router.navigate({ to: "/apps" });
      await router.navigate({ to: "/apps/new", search: { idea: "invoice" } });
    });
    await settle();
    expect(promptBox().textContent).toBe("My own plan");
    expect(sent).toHaveLength(0);
  });

  it("restores a previously closed chat panel on return to Apps", async () => {
    const { router } = await show("/apps/new", "builder");
    expect(panel()).toBe("true");
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await settle();
    expect(router.state.location.pathname).toBe("/apps");
    expect(panel()).toBe("false");
  });

  it("resumes the chat in the address, leaving the personal chat alone", async () => {
    setActiveChat("personal", "chat");
    const { sent, update } = await show("/apps/new?chat=existing", "builder");
    expect(activeChat()).toBe("existing");
    expect(activeChat("chat")).toBe("personal");
    expect(wordsOf(document.body)).toContain("Continue in chat.");
    act(() => {
      update({
        messages: [
          {
            id: 1,
            role: "assistant",
            text: "",
            code: [],
            tools: [],
            planned: {
              callId: "plan",
              parts: [{ kind: "app", name: "Quotes", does: "Tracks quotes." }],
              who: "Sales",
            },
            end: "done",
            at: "2026-11-11T09:01:00.000Z",
          },
        ],
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        worked: [],
      });
    });
    await settle();
    expect(wordsOf(document.body)).toContain("Review the plan in chat.");
    expect(sent).toHaveLength(0);
  });

  it("drops an empty opportunity query and still reads an idea beside it", async () => {
    const empty = await show("/apps/new?opportunity=", "admin");
    const validatedSearch: unknown = empty.router.state.matches.at(-1)?.search;
    const opportunity: unknown =
      typeof validatedSearch === "object" && validatedSearch !== null
        ? Reflect.get(validatedSearch, "opportunity")
        : undefined;
    expect({
      opportunity,
      reads: empty.opportunitiesRead(),
      box: promptBox().textContent,
    }).toStrictEqual({
      opportunity: undefined,
      reads: 0,
      box: "",
    });

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();

    const withIdea = await show("/apps/new?opportunity=&idea=quote", "admin");
    expect({
      reads: withIdea.opportunitiesRead(),
      prefilled: promptBox().textContent.includes("every open quote"),
    }).toStrictEqual({
      reads: 0,
      prefilled: true,
    });
  });

  it("takes a reader back to the Apps they can open", async () => {
    const { router } = await show("/apps/new", "user");
    expect(router.state.location.pathname).toBe("/apps");
    expect(document.body.textContent).toContain("No Apps yet");
  });
});
