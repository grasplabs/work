// @vitest-environment happy-dom

import type { ChatPlanKind, ChatQuestion } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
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

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import type { Repeat } from "../core-connection.ts";
import { withSessionOn } from "../test-core.ts";
import { MakeStart } from "./make-start.tsx";

// The empty Apps and Workflows pages' start for who builds: a box and a
// few rows under it. Picking a row asks for it at once, in a new chat made
// to make what the page makes; the Brain's largest routine leads the rows
// for an admin, asked for with its brief, and its X puts it aside. Core is
// faked at its session.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
};

/** Lets go of nothing: the fake core holds no connection. */
const noop = (): void => undefined;

/** A team's routine as an admin reads it on Opportunities. */
const routine: Opportunity = {
  routine: "work-1",
  evidence: "drawing-1",
  name: "answering client requests",
  team: "team-1",
  steps: ["Read the request", "Send the quote"],
  casesPerWeek: 50,
  hoursPerWeek: 20.8,
  basis: "both",
  seen: null,
  differs: null,
  form: "app",
  covers: null,
  setup: ["Exact"],
  personApproves: [],
  dismissed: false,
};

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** The page's start for `kind`, with `findings`, against a fake core. */
const shown = async (kind: ChatPlanKind, findings: Opportunity[] = []) => {
  const asked: string[] = [];
  const chats = {
    offered: async () =>
      await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
    list: async () => await Promise.resolve([]),
    send: async (_chatId: string, question: ChatQuestion) => {
      const { start } = question;
      if (start !== undefined) {
        asked.push(`create ${JSON.stringify(start.make ?? null)}`);
      }
      asked.push(`send ${question.text}`);
      await Promise.resolve();
    },
    watch: async () => await Promise.withResolvers<never>().promise,
    summary: async () => await Promise.withResolvers<never>().promise,
  };
  const opportunities = {
    dismiss: async (put: { routine: string; evidence: string }) => {
      asked.push(`dismiss ${put.routine} ${put.evidence}`);
      await Promise.resolve();
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        chats: typeof chats;
        opportunities: typeof opportunities;
      }) => Promise<T>,
      signal?: AbortSignal,
      repeat?: Repeat
    ): Promise<T> =>
      await withSessionOn({ chats, opportunities })(action, signal, repeat),
    reach: "reachable",
    watchReach: () => noop,
    keepAlive: () => noop,
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => <MakeStart findings={findings} kind={kind} />,
  });
  const chatPage = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    component: () => <p>The chat</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page, chatPage])]),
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
  await settled();
  return { asked, path: () => router.state.location.pathname };
};

/** The rows under the box. */
const rows = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Ways to start"] li > button'
  ),
];

/** What each row says, and what a screen reader hears after it. */
const said = (): string[][] =>
  rows().map((row) => {
    const more = row.getAttribute("aria-describedby");
    return more === null
      ? [row.textContent]
      : [
          row.textContent,
          document.querySelector(`[id="${more}"]`)?.textContent ?? "",
        ];
  });

const press = async (element: HTMLElement | undefined): Promise<void> => {
  if (element === undefined) {
    throw new Error("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

describe(MakeStart, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("offers who builds a box to describe an App in and three ideas under it", async () => {
    await shown("app");

    expect({
      line: document.querySelector("section h2")?.textContent,
      box: document
        .querySelector('[role="textbox"]')
        ?.getAttribute("aria-placeholder"),
      rows: said(),
    }).toStrictEqual({
      line: "Build your first App",
      box: "Describe an App",
      rows: [
        ["Track invoice approvals"],
        ["Track open quotes"],
        ["Onboard new hires"],
      ],
    });
  });

  it("asks for an idea at once when it is picked, in a new chat made to make what the page makes", async () => {
    const { asked, path } = await shown("workflow");

    await press(rows().find((row) => row.textContent === "Onboard a new hire"));

    expect({ asked, opened: path().startsWith("/chats/") }).toStrictEqual({
      asked: [
        'create {"kind":"workflow"}',
        "send Onboard a new hire: laptop, accounts and a first-week plan.",
      ],
      opened: true,
    });
  });

  it("leads an admin's rows with the Brain's largest routine and its hours, and asks for it with its brief", async () => {
    const { asked } = await shown("app", [routine]);
    const shownRows = said();

    await press(rows()[0]);

    expect({ first: shownRows[0], count: shownRows.length }).toStrictEqual({
      first: [
        "Answering client requests, about 21 hours a week",
        "Found in how your company works",
      ],
      count: 4,
    });
    expect(asked).toStrictEqual([
      'create {"kind":"app"}',
      expect.stringMatching(
        /^send Draft an App for the opportunity “Answering client requests”\./u
      ),
    ]);
  });

  it("puts the Brain's routine aside with its X, Not now, and asks for nothing", async () => {
    const { asked } = await shown("app", [routine]);

    await press(
      document.querySelector<HTMLElement>('button[aria-label="Not now"]') ??
        undefined
    );

    expect(asked).toStrictEqual(["dismiss work-1 drawing-1"]);
  });
});
