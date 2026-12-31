// @vitest-environment happy-dom
import type {
  ChatMessage,
  ChatQuestion,
  ChatUpdate,
} from "@grasp-os/shared/chat";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  activeChat,
  forgetActiveChats,
  setActiveChat,
} from "../chat/active-chat.ts";
import { ChatConversation, ChatFooter } from "../chat/chat-body.tsx";
import { newAppSlot } from "../chat/chat-subject.ts";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import { draftFor } from "../chat/composer/drafts.ts";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { Route as apps } from "../routes/_shell.apps.index.tsx";
import { Route as newApp } from "../routes/_shell.apps.new.tsx";
import { withSessionOn } from "../testing/test-core.ts";
import { wordsOf } from "../testing/test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await Promise.all([
  apps.options.component?.preload?.(),
  newApp.options.component?.preload?.(),
  // What the page and its chat load on their own, so no test waits on it.
  import("../chat/thread/thread.tsx"),
  import("./app-plan-view.tsx"),
]);

let root: Root | undefined;

// Only the docked workspace has its thread and box in the panel.
const Dock = () => {
  const chat = useGlobalChat();
  return chat.stage.card ? (
    <>
      <ChatConversation
        chat={chat}
        compact
        focusBox={() => {
          // The box is the footer's.
        }}
        seen={false}
      />
      <ChatFooter chat={chat} listening />
    </>
  ) : null;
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
  let receive: ((update: ChatUpdate) => void) | undefined;
  const session = {
    apps: {
      list: async () => await Promise.resolve([]),
      overview: async () => await Promise.resolve([]),
    },
    workflowResources: { list: async () => await Promise.resolve([]) },
    connections: {
      catalog: async () =>
        await Promise.resolve({
          entries: [
            { source: "native", id: "microsoft", name: "Microsoft 365" },
          ],
        }),
      list: async () => await Promise.resolve([]),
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

const at = "2026-11-11T09:01:00.000Z";

/**
 * The agent's reply that proposes an App by call `callId`, its plan saying
 * `words`, and that call's result, with the app core found the plan needs.
 */
const proposed = (
  id: number,
  callId: string,
  words: string
): [ChatMessage, ChatMessage] => [
  {
    id,
    role: "assistant",
    text: "",
    code: [],
    tools: [],
    planned: {
      callId,
      parts: [
        {
          kind: "app",
          name: "Quotes",
          does: "Tracks quotes.",
          needs: ["Outlook"],
        },
      ],
      who: "Sales",
      markdown: `## What you'll get\n\n${words}`,
    },
    end: "done",
    at,
  },
  {
    id: id + 1,
    role: "result",
    callId,
    text: "Proposed.",
    failed: false,
    at,
    planNeeds: [
      {
        source: "native",
        provider: "microsoft",
        name: "Outlook",
        parts: ["app"],
      },
    ],
  },
];

/** What the person said. */
const asked = (
  id: number,
  text: string,
  more: Partial<Extract<ChatMessage, { role: "user" }>> = {}
): ChatMessage => ({ id, role: "user", text, at, ...more });

/** The page's chat holds `messages`, its agent done unless `running`. */
const holds = async (
  update: (next: ChatUpdate) => void,
  messages: ChatMessage[],
  running = false
): Promise<void> => {
  act(() => {
    update({
      messages,
      partial: null,
      running,
      stopped: null,
      cutOff: false,
      checking: false,
      waiting: null,
      worked: [],
    });
  });
  await settle();
};

/** The plan, full size over the page, while open. */
const planView = (): HTMLElement | null =>
  document.querySelector('section[aria-label="Plan"]');

/** The plan once it shows: it loads on its own (lazy). */
const planOpened = async (): Promise<HTMLElement> =>
  await vi.waitFor(async () => {
    await settle();
    const view = planView();
    if (view?.querySelector("h1") === null || view === null) {
      throw new Error("No plan open");
    }
    return view;
  });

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
    vi.unstubAllGlobals();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
    await settle();
  });

  it("explains how to start on the canvas and keeps the chosen idea editable until sent", async () => {
    const { sent, router } = await show("/apps/new", "builder");
    expect(wordsOf(document.body)).toContain("Describe your app in chat.");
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

  it("opens New app from Apps and takes an example into the box without starting a chat", async () => {
    const { router, sent } = await show("/apps", "builder");
    const opener = [...document.links].find(
      (item) => item.textContent === "New app"
    );
    await act(async () => {
      opener?.click();
      await Promise.resolve();
    });
    await settle();
    expect(router.state.location.href).toBe("/apps/new");
    await press("Track open quotes");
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
        checking: false,
        waiting: null,
        worked: [],
      });
    });
    await settle();
    expect(wordsOf(document.body)).toContain("Review the plan in chat.");
    expect(sent).toHaveLength(0);
  });

  it("opens a plan by itself full size beside its chat, each revision too, and the canvas again on Back until Review", async () => {
    const { update } = await show("/apps/new?chat=existing", "builder");
    await holds(update, [...proposed(1, "plan-1", "Oldest quotes first.")]);
    const came = await planOpened();
    await press("Back");
    const back = { plan: planView(), page: wordsOf(document.body) };
    await press("Review");
    const again = await planOpened();
    await press("Back");
    await holds(update, [
      ...proposed(1, "plan-1", "Oldest quotes first."),
      asked(3, "Newest first."),
      ...proposed(4, "plan-2", "Newest quotes first."),
    ]);
    const revised = await planOpened();

    expect({
      came: {
        title: came.querySelector("h1")?.textContent,
        says: wordsOf(came).includes("Oldest quotes first."),
        parts: [...came.querySelectorAll("li")].map((each) => wordsOf(each)),
        connects: came.querySelector('a[href^="/connectors"]') !== null,
        chat: panel(),
      },
      back: {
        plan: back.plan,
        says: back.page.includes("Review the plan in chat."),
      },
      again: wordsOf(again).includes("Oldest quotes first."),
      revised: {
        newest: wordsOf(revised).includes("Newest quotes first."),
        before: wordsOf(revised).includes("Oldest quotes first."),
      },
    }).toStrictEqual({
      came: {
        title: "Quotes",
        says: true,
        parts: [
          expect.stringContaining("Tracks quotes."),
          expect.stringContaining("Sales"),
        ],
        connects: true,
        chat: "true",
      },
      back: { plan: null, says: true },
      again: true,
      revised: { newest: true, before: false },
    });
  });

  it("keeps a plan closed by Back closed as its chat works and stops again", async () => {
    const { update } = await show("/apps/new?chat=existing", "builder");
    const messages = [...proposed(1, "plan-1", "Oldest quotes first.")];
    await holds(update, messages);
    await planOpened();
    await press("Back");
    await holds(update, messages, true);
    await holds(update, messages);

    expect({
      plan: planView(),
      waits: wordsOf(document.body).includes("Review the plan in chat."),
    }).toStrictEqual({ plan: null, waits: true });
  });

  it("opens no plan of a chat turned to because another's was open, straight or by way of a new one", async () => {
    const { router, update } = await show("/apps/new?chat=first", "builder");
    const turnTo = async (chat?: string) => {
      await act(async () => {
        await router.navigate({ to: "/apps/new", search: { chat } });
      });
      await settle();
    };
    // Its plan waits no more: the person said something since.
    const movedOn = [
      ...proposed(1, "plan-2", "Newest quotes first."),
      asked(3, "Let me think."),
    ];
    await holds(update, [...proposed(1, "plan-1", "Oldest quotes first.")]);
    await planOpened();
    await turnTo("second");
    await holds(update, movedOn);
    const straight = planView();
    await turnTo("third");
    await holds(update, [...proposed(1, "plan-3", "Biggest quotes first.")]);
    await planOpened();
    await turnTo();
    const fresh = planView();
    await turnTo("fourth");
    await holds(update, movedOn);

    expect({
      straight,
      fresh,
      after: planView(),
      at: router.state.location.href,
    }).toStrictEqual({
      straight: null,
      fresh: null,
      after: null,
      at: "/apps/new?chat=fourth",
    });
  });

  it("asks the plan's chat to revise it by a comment on words picked in the plan, quoted", async () => {
    const { sent, update } = await show("/apps/new?chat=existing", "builder");
    await holds(update, [...proposed(1, "plan-1", "Oldest quotes first.")]);
    const plan = await planOpened();
    const words = [...plan.querySelectorAll("p")].find(
      (each) => each.textContent === "Oldest quotes first."
    );
    await act(async () => {
      const range = document.createRange();
      range.selectNodeContents(words ?? plan);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      words?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    const form = document.querySelector<HTMLFormElement>(
      'form[aria-label="Comment on the plan"]'
    );
    const box = form?.querySelector("textarea");
    await act(async () => {
      if (box !== null && box !== undefined) {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value"
        )?.set?.call(box, "Newest first instead.");
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      form?.requestSubmit();
      await Promise.resolve();
    });
    await settle();

    expect(
      sent.map(({ id, question }) => ({
        id,
        text: question.text,
        planMode: question.planMode,
      }))
    ).toStrictEqual([
      {
        id: "existing",
        text: "> Oldest quotes first.\n\nNewest first instead.",
        planMode: undefined,
      },
    ]);
  });

  it("shows the plan in the chat's place without room beside it, as on a phone, and the chat again on Back", async () => {
    const { matchMedia } = globalThis;
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(max-width: 767px)"
        ? Object.assign(new EventTarget(), { matches: true, media: query })
        : matchMedia(query)
    );
    const { update } = await show("/apps/new?chat=existing", "builder");
    await holds(update, [...proposed(1, "plan-1", "Oldest quotes first.")]);
    await planOpened();
    const reviewing = panel();
    await press("Back");

    expect({
      reviewing,
      back: { plan: planView(), chat: panel() },
    }).toStrictEqual({
      reviewing: "false",
      back: { plan: null, chat: "true" },
    });
  });

  it("opens no plan the tool refused, nor one that is built", async () => {
    const { update } = await show("/apps/new?chat=existing", "builder");
    await holds(update, [
      proposed(1, "plan-1", "Oldest quotes first.")[0],
      {
        id: 2,
        role: "result",
        callId: "plan-1",
        text: "Propose again within its parameters.",
        failed: true,
        at,
      },
    ]);
    const refused = planView();
    await holds(update, [
      ...proposed(1, "plan-1", "Oldest quotes first."),
      asked(3, "Build it", { built: { plan: "plan-1" } }),
    ]);

    expect({ refused, built: planView() }).toStrictEqual({
      refused: null,
      built: null,
    });
  });

  it("takes a reader back to the Apps they can open", async () => {
    const { router } = await show("/apps/new", "user");
    expect(router.state.location.pathname).toBe("/apps");
    expect(document.body.textContent).toContain(
      "You have no apps of your own yet."
    );
  });
});
