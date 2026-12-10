// @vitest-environment happy-dom
import type {
  ChatQuestion,
  ChatToolEvent,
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
import type { AnyRouter } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { forgetActiveChats } from "../chat/active-chat.ts";
import { ChatPanel } from "../chat/chat-panel.tsx";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { Route as newAgentRoute } from "../routes/_shell.agents.new.tsx";
import { wordsOf } from "../test-words.ts";

// New agent through its own route, in the shell with Grasp's one chat
// docked beside it, against core's chats as the page reaches them over
// RPC, faked. It starts from the ways the page can fail the person: a
// starting point that never reaches the chat's box, colours picked that
// the chat is never asked for, a chat that made the agent and leaves the
// person on New agent, or one made before they came that takes them off
// when they come back to it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const admin: Identity = {
  userId: "user-admin",
  email: "admin@acme.test",
  name: "Ada",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

let root: Root | undefined;

/** Core's `chats.watch`: the chat, the last message seen, and where updates go. */
type Watch = (
  chatId: string,
  after: number | null,
  received: (update: ChatUpdate) => void
) => Promise<unknown>;

/** A watch that is answered: release it, and it is gone. */
const watching = () => ({
  release: async () => {
    await Promise.resolve();
  },
  [Symbol.dispose]: () => {
    // Nothing to let go of.
  },
});

/** A turn of the chat with nothing said yet. */
const turn = {
  messages: [],
  partial: null,
  stopped: null,
  cutOff: false,
};

/** Grasp's chat having made the agent `id`, at `at`, as core logs the call. */
const madeAgent = (id: string, at: string): ChatToolEvent => ({
  id: 1,
  callId: "call-1",
  method: "agentSetup.create",
  target: { type: "agent", id },
  summary: { name: "Invoice chaser" },
  outcome: "ok",
  reason: null,
  at,
});

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

const press = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The button whose words, or label, are `name`. */
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name || each.getAttribute("aria-label") === name
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  return found;
};

/** What the chat's box holds. */
const boxText = (): string =>
  document
    .querySelector<HTMLElement>(
      '[role="textbox"][aria-placeholder="Describe the agent you need"]'
    )
    ?.textContent.trim() ?? "";

/** What the agent's card says, line by line, and the colours of its orb. */
const card = (): { says: string; palette: string | null } => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="new-agent-card"]'
  );
  return {
    says:
      found === null
        ? ""
        : [...found.querySelectorAll<HTMLElement>("p, h2, li")]
            .map((line) => wordsOf(line))
            .join(" "),
    palette:
      found?.querySelector<HTMLElement>('[data-slot="agent-figure"]')?.dataset
        .palette ?? null,
  };
};

/** New agent at `address`, its chat watched as `watch` answers. */
const opened = async (
  address: string,
  /** How core answers watching a chat; by default it sends nothing yet. */
  watch: Watch = async () => await Promise.withResolvers<never>().promise
): Promise<{ router: AnyRouter; sent: ChatQuestion[] }> => {
  const sent: ChatQuestion[] = [];
  const chats = {
    watch,
    offered: async () =>
      await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
    send: async (_chatId: string, question: ChatQuestion) => {
      sent.push(question);
      await Promise.resolve();
    },
    summary: async () => await Promise.withResolvers<never>().promise,
    history: async () => await Promise.withResolvers<never>().promise,
  };
  const core = {
    withSession: async <T,>(
      action: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await action({ chats }),
  };
  const top = createRootRoute({ component: Outlet });
  // The shell, whose context names who is signed in, with Grasp's chat
  // beside the page, as the app's has it.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: admin }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
          <ChatPanel />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const place = {
    id: "/agents/new",
    path: "/agents/new",
    getParentRoute: () => shell,
  } as never;
  const newAgent = newAgentRoute.update(place);
  // The agent's own page, which New agent leads to once it is made.
  const agentPage = createRoute({
    getParentRoute: () => shell,
    path: "/agents/$agent",
    component: () => <h1>The agent&apos;s page</h1>,
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([newAgent, agentPage])]),
    history: createMemoryHistory({ initialEntries: [address] }),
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
  await settled();
  return { router, sent };
};

describe("New agent", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    forgetActiveChats();
    document.body.replaceChildren();
  });

  it("puts a starting point picked on the Agents page in Grasp's box, and previews its agent on the card", async () => {
    await opened("/agents/new?template=invoices");

    expect({ box: boxText(), card: card() }).toStrictEqual({
      box: "Make me an agent that chases unpaid invoices: every weekday it finds invoices more than 14 days overdue and drafts a friendly reminder for each, for a person to check and send. Give its orb the Amber colours.",
      card: {
        says: "New agent Invoice chaser Chases unpaid invoices and drafts the reminders. For the team Accounting and mail Every weekday",
        palette: "amber",
      },
    });
  });

  it("asks Grasp's chat for the colours picked, with the sentence a starting point put in its box", async () => {
    await opened("/agents/new");
    const before = card();
    await press(button("Sort the inbox"));
    await press(button("Moon"));

    expect({
      before,
      box: boxText(),
      palette: card().palette,
      picked: button("Moon").getAttribute("aria-pressed"),
    }).toStrictEqual({
      before: {
        says: "New agent A new teammate Tell Grasp in the chat what it should do. Its name, role and card take shape here. Audience Apps Schedule",
        palette: "ocean",
      },
      box: "Make me an agent that sorts my inbox every morning into urgent, to do and to read, and drafts short replies to what is urgent without sending anything. Give its orb the Moon colours.",
      palette: "moon",
      picked: "true",
    });
  });

  it("says the agent is taking shape while Grasp's chat works, and lands on its page once the chat made it", async () => {
    let send: ((update: ChatUpdate) => void) | undefined;
    const { router } = await opened(
      "/agents/new?chat=chat-1",
      async (_chat, _after, received) => {
        send = received;
        received({ ...turn, running: true });
        return await Promise.resolve(watching());
      }
    );
    const working = card().says;
    await act(async () => {
      send?.({
        ...turn,
        running: false,
        tools: [madeAgent("agent-9", "2999-01-01T00:00:00.000Z")],
      });
      await Promise.resolve();
    });
    await settled();

    expect({
      working,
      at: router.state.location.pathname,
    }).toStrictEqual({
      working:
        "Taking shape A new teammate Tell Grasp in the chat what it should do. Its name, role and card take shape here. Audience Apps Schedule",
      at: "/agents/agent-9",
    });
  });

  it("stays on New agent when the chat it comes back to made an agent before", async () => {
    const { router } = await opened(
      "/agents/new?chat=chat-1",
      async (_chat, _after, received) => {
        received({
          ...turn,
          running: false,
          tools: [madeAgent("agent-1", "2020-01-01T00:00:00.000Z")],
        });
        return await Promise.resolve(watching());
      }
    );

    expect(router.state.location.pathname).toBe("/agents/new");
  });
});
