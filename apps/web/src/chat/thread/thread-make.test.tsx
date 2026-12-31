// @vitest-environment happy-dom
import type { ChatMessage, ChatSummary } from "@grasp-os/shared/chat";
import type { ChatBuild, ChatPlanned } from "@grasp-os/shared/chat-plans";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ChatQuestionCredential } from "@grasp-os/shared/models";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { activeChat, forgetActiveChats } from "../active-chat.ts";
import { slotOf } from "../chat-subject.ts";
import { answersText } from "../composer/asked-questions.tsx";
import { ChatThread } from "./thread.tsx";

// Making something in a chat's thread: the plan the agent proposes, as a
// card whose Build it waits for every connection it needs (core's own
// list, read again as the window comes back), builds the plan, nothing
// more, and lands the person on what it made with this chat as its chat,
// where the chat was started to make it; any other stays, with the way
// there;
// after Build it, the agent's steps under "Show details", a step it
// recovered from never a failure. The person's answers to the agent's
// questions read as questions and answers. Core is faked at its session;
// the thread is the real one.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const at = (minute: number): string =>
  `2026-11-11T09:${String(minute).padStart(2, "0")}:00.000Z`;

const plan: ChatPlanned = {
  callId: "call-plan",
  parts: [
    {
      kind: "workflow",
      name: "Late reminder",
      does: "Mails whoever is late.",
      needs: ["Outlook"],
    },
    { kind: "app", name: "Month-end close", does: "Every close task." },
  ],
  who: "Finance team",
};

const said = (
  id: number,
  minute: number,
  text: string,
  more: Partial<Extract<ChatMessage, { role: "user" }>> = {}
): ChatMessage => ({ id, role: "user", text, at: at(minute), ...more });

const reply = (
  id: number,
  minute: number,
  more: Partial<Extract<ChatMessage, { role: "assistant" }>> = {}
): ChatMessage => ({
  id,
  role: "assistant",
  text: "",
  code: [],
  tools: [],
  end: "done",
  at: at(minute),
  ...more,
});

const result = (
  id: number,
  minute: number,
  callId: string,
  failed: boolean
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: failed ? "It doesn't compile." : "Saved.",
  failed,
  at: at(minute),
});

/** The result of the call `callId` that proposed the plan, with the app core found it needs. */
const proposed = (
  id: number,
  minute: number,
  callId = plan.callId
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: "Proposed.",
  failed: false,
  at: at(minute),
  planNeeds: [
    {
      source: "native",
      provider: "microsoft",
      name: "Outlook",
      parts: ["workflow"],
    },
  ],
});

/** The agent's write of the App's page, by its call. */
const write = (callId: string) => ({
  callId,
  tool: "writeFile",
  codeBefore: 0,
  input: { app: "app-1", files: { "src/routes/index.tsx": "…" } },
});

/** The plan's App alone. */
const appOnly: ChatPlanned = {
  ...plan,
  parts: plan.parts.filter(({ kind }) => kind === "app"),
};

/** Whether the person connected what the plan needs, whether core can't say (`away`), and how often it was asked. */
interface Connected {
  current: boolean;
  away?: boolean;
  reads?: number;
}

/** Core's side of the thread: the person's connections, what the chat was started to make, and Build it. */
const fakeCore = (connected: Connected, make: ChatSummary["make"]) => {
  const built: ChatBuild[] = [];
  const session = {
    connections: {
      catalog: async () =>
        await Promise.resolve({
          entries: [
            { source: "native", id: "google", name: "Google Workspace" },
          ],
        }),
      list: async () => {
        connected.reads = (connected.reads ?? 0) + 1;
        await Promise.resolve();
        if (connected.away === true) {
          throw new Error("Out of reach.");
        }
        return connected.current
          ? [{ source: "native", provider: "microsoft", status: "active" }]
          : [];
      },
    },
    chats: {
      summary: async () => await Promise.resolve({ about: null, make }),
      build: async (_chat: string, build: ChatBuild) => {
        built.push(build);
        return await Promise.resolve({
          app: { id: "app-1", name: "Month-end close" },
          workflow: { id: "workflow-1", name: "Late reminder" },
        });
      },
    },
  };
  return {
    built,
    core: {
      withSession: async <T,>(
        action: (given: typeof session) => Promise<T>
      ): Promise<T> => await action(session),
    },
  };
};

/** The thread of `messages`, which can build, on a page of its own. */
const thread = async (
  messages: readonly ChatMessage[],
  {
    running = false,
    tools = [],
    connected = { current: true },
    make = null,
    credential,
  }: {
    running?: boolean;
    tools?: ChatToolEvent[];
    connected?: Connected;
    make?: ChatSummary["make"];
    credential?: ChatQuestionCredential;
  } = {}
) => {
  const { core, built } = fakeCore(connected, make);
  // The messages the page holds, which a test may change (`show`).
  const view: { show?: (next: readonly ChatMessage[]) => void } = {};
  const Page = () => {
    const [shown, setShown] = useState(messages);
    useEffect(() => {
      view.show = setShown;
    }, []);
    return (
      <ChatThread
        held={new Map()}
        sourceNames={new Map()}
        build={{
          model: "openai/gpt-5",
          ...(credential === undefined ? {} : { credential }),
          effort: undefined,
          onChangePlan: () => {
            // The box is the panel's.
          },
          onReview: () => {
            // The New app page's plan view, proven there.
          },
        }}
        chatId="chat-1"
        loaded
        messages={shown}
        onRetry={() => {
          // Not asked again here.
        }}
        partial={null}
        running={running}
        tools={tools}
      />
    );
  };
  const page = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: page,
    history: createMemoryHistory(),
    context: { core },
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
  await act(async () => {
    await Promise.resolve();
  });
  /** The page holds `next` now, as a follow or an older page changes it. */
  const show = async (next: readonly ChatMessage[]): Promise<void> => {
    await act(async () => {
      view.show?.(next);
      await Promise.resolve();
    });
  };
  return { built, router, show };
};

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === name
  );

const settle = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Try again on the plan's card, whose own words for how it went come after it. */
const tryAgain = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent?.startsWith("Try again")
  );

/** The agent's one question, asked by call `callId`. */
const asks = (callId: string) => ({
  callId,
  questions: [
    {
      kind: "choice" as const,
      question: "Who adds questions?",
      options: [{ label: "Everyone" }, { label: "Only me" }],
    },
  ],
});
/** Whether the thread says the agent asked the person anything, among its answer's steps. */
const askedLine = async () => {
  await act(async () => {
    for (const line of document.querySelectorAll<HTMLElement>(
      'section[aria-label="What Grasp did"] button[aria-expanded="false"]'
    )) {
      line.click();
    }
    await Promise.resolve();
  });
  return document.body.textContent?.includes("Asked you") ?? false;
};

describe("making something in a chat's thread", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    forgetActiveChats();
    document.body.replaceChildren();
  });

  it("shows the plan's parts and what they still need, and builds it once the connection is there, nothing else", async () => {
    const connected = { current: false };
    const { built, router } = await thread(
      [
        said(1, 0, "Keep track of the month-end close."),
        reply(2, 1, { planned: plan }),
        proposed(3, 1),
      ],
      { connected, make: { kind: "app" } }
    );
    await settle();
    const card = document.querySelector(
      '[aria-label="Here\'s what Grasp will make"]'
    );
    const review = card?.querySelector<HTMLButtonElement>(
      'button[aria-label^="Review the plan"]'
    );
    expect(review?.textContent).toContain("Month-end close");
    expect(card?.textContent).toContain("Connect Outlook first");
    act(() => {
      review?.click();
    });
    await settle();
    const sheet = document.querySelector('[role="dialog"]');
    const shown = {
      parts: [...(sheet?.querySelectorAll("li") ?? [])].map(
        (each) => each.textContent
      ),
      connect: decodeURIComponent(
        sheet
          ?.querySelector<HTMLAnchorElement>('a[href^="/connectors"]')
          ?.getAttribute("href") ?? ""
      ),
      off: button("Build it")?.disabled,
    };
    connected.current = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    await settle();
    const confirm = [...(sheet?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Build it"
    );
    const on = confirm?.disabled === false;
    await act(async () => {
      confirm?.click();
      await Promise.resolve();
    });
    await settle();

    expect({
      shown,
      on,
      built,
      // Landed on the App it made, this chat its chat there.
      at: router.state.location.pathname,
      docked: activeChat(slotOf({ kind: "app", id: "app-1" })),
    }).toStrictEqual({
      shown: {
        parts: [
          "Month-end closeA page your team opensEvery close task.",
          "Late reminderRuns on its ownMails whoever is late.Needs Outlook connectedConnect",
          "Finance teamWho gets itTry it first. Share it when it's ready.",
        ],
        connect: "/connectors/native:microsoft",
        off: true,
      },
      on: true,
      built: [{ plan: "call-plan", text: "Build it", model: "openai/gpt-5" }],
      at: "/apps/app-1",
      docked: "chat-1",
    });
  });

  it("stays in a chat that wasn't started to make it, with the way to each thing it made, whose page has a chat of its own", async () => {
    const asked = said(1, 0, "Keep track of the month-end close.");
    const planned = reply(2, 1, {
      planned: {
        ...plan,
        parts: plan.parts.map((part) => ({ ...part, needs: [] })),
      },
    });
    const { built, router, show } = await thread([asked, planned]);
    await settle();
    await act(async () => {
      button("Build it")?.click();
      await Promise.resolve();
    });
    await settle();
    const stayed = router.state.location.pathname;
    await show([
      asked,
      planned,
      said(3, 2, "Build it", {
        built: {
          plan: "call-plan",
          app: { id: "app-1", name: "Month-end close" },
          workflow: { id: "workflow-1", name: "Late reminder" },
        },
      }),
    ]);
    const card = document.querySelector(
      '[aria-label="Here\'s what Grasp will make"]'
    );

    expect({
      built: built.length,
      stayed,
      docked: [
        activeChat(slotOf({ kind: "app", id: "app-1" })),
        activeChat(slotOf({ kind: "workflow", id: "workflow-1" })),
      ],
      opens: [...(card?.querySelectorAll("a") ?? [])].map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    }).toStrictEqual({
      built: 1,
      stayed: "/",
      docked: [undefined, undefined],
      opens: [
        ["Open app", "/apps/app-1"],
        ["Open workflow", "/workflows/workflow-1"],
      ],
    });
  });

  it("keeps Build it on when a later read of the connections fails, and says why with Try again when none was answered", async () => {
    const focus = async () => {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
      await settle();
    };
    const messages = [
      said(1, 0, "Keep track of the month-end close."),
      reply(2, 1, { planned: plan }),
      proposed(3, 1),
    ];
    const connected: Connected = { current: true };
    await thread(messages, { connected });
    await settle();
    connected.away = true;
    await focus();
    const kept = {
      off: button("Build it")?.disabled,
      again: tryAgain() !== undefined,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await thread(messages, { connected });
    await settle();
    const unknown = {
      off: button("Build it")?.disabled,
      said: document.body.textContent?.includes(
        "Grasp can't be reached right now."
      ),
    };
    connected.away = false;
    await act(async () => {
      tryAgain()?.click();
      await Promise.resolve();
    });
    await settle();

    expect({
      kept,
      unknown,
      after: {
        off: button("Build it")?.disabled,
        again: tryAgain() !== undefined,
      },
    }).toStrictEqual({
      kept: { off: false, again: false },
      unknown: { off: true, said: true },
      after: { off: false, again: false },
    });
  });

  it("reads the connections only for the plan that waits for the person", async () => {
    const connected: Connected = { current: true };
    await thread(
      [
        said(1, 0, "Keep track of the month-end close."),
        reply(2, 1, { planned: { ...plan, callId: "call-first" } }),
        proposed(3, 1, "call-first"),
        said(4, 2, "Mail the team lead too."),
        reply(5, 3, { planned: plan }),
        proposed(6, 3),
      ],
      { connected }
    );
    await settle();

    expect({
      off: button("Build it")?.disabled,
      reads: connected.reads,
    }).toStrictEqual({ off: false, reads: 1 });
  });

  it("after Build it, shows the agent's work as any turn, a retried step no failure", async () => {
    const builtBy = {
      plan: "call-plan",
      app: { id: "app-1", name: "Month-end close" },
    };
    await thread([
      said(1, 0, "Keep track of the month-end close."),
      reply(2, 1, { planned: appOnly }),
      said(3, 2, "Build it", { built: builtBy }),
      reply(4, 3, { tools: [write("call-1")] }),
      result(5, 3, "call-1", true),
      reply(6, 4, { tools: [write("call-2")] }),
      result(7, 4, "call-2", false),
      reply(8, 5, { text: "It's ready to try." }),
    ]);
    // The steps are drawn once opened.
    await act(async () => {
      for (const steps of document.querySelectorAll<HTMLElement>(
        'section[aria-label="What Grasp did"] button[aria-expanded="false"]'
      )) {
        steps.click();
      }
      await Promise.resolve();
    });
    const shown = document.body.textContent ?? "";

    expect({
      retried: shown.includes("Retried"),
      failed: shown.includes("Failed"),
      said: shown.includes("It's ready to try."),
    }).toStrictEqual({
      retried: true,
      failed: false,
      said: true,
    });
  });

  it("shows the person's answers to the agent's questions as each question and its answer", async () => {
    const asked = {
      callId: "call-ask",
      questions: [
        {
          kind: "choice" as const,
          question: "How should the tasks be set up?",
          options: [{ label: "Reusable checklist" }, { label: "One-off" }],
        },
        {
          kind: "choice" as const,
          question: "When should reminders go out?",
          options: [{ label: "Every Friday" }, { label: "Every morning" }],
        },
      ],
    };
    await thread([
      said(1, 0, "Keep track of the month-end close."),
      reply(2, 1, { asked }),
      said(3, 2, answersText(asked, [{ picked: [0] }, { picked: [0] }])),
    ]);

    expect(
      [...document.querySelectorAll("dl > div")].map((pair) => ({
        question: pair.querySelector("dt")?.textContent,
        answer: pair.querySelector("dd")?.textContent,
      }))
    ).toStrictEqual([
      {
        question: "How should the tasks be set up?",
        answer: "Reusable checklist",
      },
      { question: "When should reminders go out?", answer: "Every Friday" },
    ]);
  });

  it("shows questions the tool refused as nothing asked, whenever their refusal comes; those it took, as asked", async () => {
    const question = said(1, 0, "A page where my team tracks open questions.");
    const refused = reply(2, 1, { asked: asks("call-refused") });
    const refusal = result(3, 1, "call-refused", true);
    const goesOn = reply(4, 2, { text: "Going on with what you told me." });
    const { show } = await thread([question, refused]);
    // The reply first, as it came: its refusal not yet.
    const before = await askedLine();
    await show([question, refused, refusal, goesOn]);
    const refusedAfter = await askedLine();
    // A page that opens at the refusal, the reply on the older page loaded after.
    await show([refusal, goesOn]);
    await show([question, refused, refusal, goesOn]);
    const olderPage = await askedLine();
    await show([
      question,
      reply(2, 1, { asked: asks("call-took") }),
      result(3, 1, "call-took", false),
    ]);
    const took = await askedLine();

    expect({ before, refusedAfter, olderPage, took }).toStrictEqual({
      before: true,
      refusedAfter: false,
      olderPage: false,
      took: true,
    });
  });

  it("forwards the selected payer credential when pressing Build it", async () => {
    const { built } = await thread(
      [said(1, 0, "Build a tracker."), reply(2, 1, { planned: appOnly })],
      { credential: "organization" }
    );
    await settle();
    await act(async () => {
      button("Build it")?.click();
      await Promise.resolve();
    });
    expect(built).toStrictEqual([
      {
        plan: "call-plan",
        text: "Build it",
        model: "openai/gpt-5",
        credential: "organization",
      },
    ]);
  });
});
