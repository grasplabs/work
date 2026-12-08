// @vitest-environment happy-dom
import type { ChatQuestion, ChatUpdate } from "@grasp-os/shared/chat";
import type { DraftBuild, DraftRead, DraftTold } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatSubject } from "@grasp-os/shared/subject";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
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

import { setActiveChat } from "../chat/active-chat.ts";
import { slotOf } from "../chat/chat-subject.ts";
import { forgetKeptViews } from "../chat/chat-watch.ts";
import { GlobalChatProvider, useChatAbout } from "../chat/global-chat.tsx";
import { useDraft } from "../drafts/use-draft.ts";
import { SettingUp, SettingUpBar } from "../frame/setting-up.tsx";
import { setUpOf } from "./set-up.ts";

// A new workflow Build it made, on its canvas, while Grasp's agent builds
// it in the chat docked beside it: setting up while that build is open,
// not set up, with Try again, once it ended without a draft that passes,
// as the workflow's draft object keeps the build and tells the page
// (core's draft-store.ts `build`). Against core faked as the page reaches
// it: the draft and its watch, and the chats. Whatever the chat docked
// beside it does says nothing of the set-up: a new chat started there, a
// second chat that only answers a question, the chat deleted, its watch
// dropping, the page opened again. Set-up is its first making alone: once
// a draft of it passed, a later build shows its canvas throughout. The
// page reads the draft as it loads, so it shows its set-up from its first
// render, never its canvas first.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const builder: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** A workflow Build it just made: no version, its draft never written. */
const fresh: WorkflowResource = {
  id: "wf-invoices",
  namespace: "acme",
  name: "invoices",
  title: "Invoices",
  owner: "ada",
  currentVersion: null,
  role: "builder",
  process: null,
  paused: false,
  createdAt: "2026-12-01T09:00:00.000Z",
};

const subject: ChatSubject = { kind: "workflow", id: fresh.id };

/** The chat Build it started, which builds the workflow. */
const building = "chat-build";

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 40; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

/** A watch core answered: release it, and it is gone. */
const watching = () => ({
  release: async () => {
    await Promise.resolve();
  },
  [Symbol.dispose]: () => {},
});

/** A chat's update: its agent at work (`running`) or not, nothing said. */
const updateOf = (running: boolean): ChatUpdate => ({
  messages: [],
  partial: null,
  running,
  stopped: null,
  cutOff: false,
  worked: [],
});

/**
 * Core, faked: the workflow's draft as its object keeps it, with the
 * build (`build`) and whether a draft of it ever passed (`ready`), told
 * to the page's watch as core tells it, which can drop (`drop`) and then
 * reads again; and the person's chats, each sending its updates to the
 * page that follows it (`chatSays`), or gone (`chatGone`). A question
 * about the workflow in the chat that built it opens its build again
 * while it was never ready and its build is over, as core's does
 * (draft-store.ts `startBuild`).
 */
const fakeCore = (build?: DraftBuild) => {
  let kept = build;
  const toldTo: ((told: DraftTold) => void)[] = [];
  const dropped: (() => void)[] = [];
  const followers = new Map<
    string,
    { received: (update: ChatUpdate) => void; ended: () => void }
  >();
  const gone = new Set<string>();
  const sent: ChatQuestion[] = [];
  const read = (): DraftRead => ({
    subject,
    base: null,
    changed: [],
    deleted: [],
    definitionChanged: false,
    revision: 0,
    updatedAt: null,
    updatedBy: null,
    liveOutdated: false,
    ...(kept === undefined ? {} : { build: kept }),
  });
  const tell = (): void => {
    for (const each of toldTo) {
      each({ revision: 0, ...(kept === undefined ? {} : { build: kept }) });
    }
  };
  const session = {
    drafts: {
      get: async () => await Promise.resolve(read()),
      watch: async (
        _subject: ChatSubject,
        onTold: ((told: DraftTold) => void) & Disposable
      ) => {
        await Promise.resolve();
        toldTo.push(onTold);
        dropped.push(() => {
          toldTo.splice(toldTo.indexOf(onTold), 1);
          onTold[Symbol.dispose]();
        });
        onTold({ revision: 0, ...(kept === undefined ? {} : { build: kept }) });
        return watching();
      },
    },
    chats: {
      forSubject: async () => await Promise.withResolvers<never>().promise,
      watch: async (
        chatId: string,
        _after: number | null,
        received: ((update: ChatUpdate) => void) & Partial<Disposable>
      ) => {
        await Promise.resolve();
        if (gone.has(chatId)) {
          throw Object.assign(new Error("No such chat."), {
            code: "agent.chat_not_found",
          });
        }
        followers.set(chatId, {
          received,
          ended: () => {
            received[Symbol.dispose]?.();
          },
        });
        return watching();
      },
      offered: async () =>
        await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
      send: async (chatId: string, question: ChatQuestion) => {
        sent.push(question);
        await Promise.resolve();
        if (
          chatId === building &&
          question.subject?.id === subject.id &&
          kept?.ended === true &&
          !kept.ready
        ) {
          kept = { ended: false, ready: false };
          tell();
        }
      },
      summary: async () => await Promise.withResolvers<never>().promise,
      history: async () => await Promise.withResolvers<never>().promise,
    },
  };
  return {
    core: {
      withSession: async <T,>(
        action: (reached: typeof session) => Promise<T>
      ): Promise<T> => await action(session),
    },
    sent,
    /** The build opens (`ended: false`) or ends, as the draft's object keeps it, and tells the page. */
    build: async (ended: boolean, told = true) => {
      kept = { ended, ready: kept?.ready ?? false };
      if (told) {
        await act(async () => {
          tell();
          await Promise.resolve();
        });
      }
      await settled();
    },
    /** The draft's watch drops, as a connection lost does. */
    drop: async () => {
      await act(async () => {
        for (const each of dropped.splice(0)) {
          each();
        }
        await Promise.resolve();
      });
      await settled();
    },
    /** Chat `chatId` sends the page following it that its agent works, or no longer does. */
    chatSays: async (chatId: string, running: boolean) => {
      await act(async () => {
        followers.get(chatId)?.received(updateOf(running));
        await Promise.resolve();
      });
      await settled();
    },
    /** Chat `chatId` is deleted: its follow ends, and it can't be followed again. */
    chatGone: async (chatId: string) => {
      gone.add(chatId);
      await act(async () => {
        followers.get(chatId)?.ended();
        await Promise.resolve();
      });
      await settled();
    },
  };
};

/** What the page showed on each render, its first first. */
let rendered: string[] = [];

/**
 * The workflow's page as its route builds it: the draft as it loaded, the
 * chat about it docked, and its canvas, or its bar and its set-up in its
 * place.
 */
const WorkflowCanvas = ({ loaded }: { loaded: DraftRead }) => {
  const chat = useChatAbout(subject, "Invoices");
  const { draft } = useDraft(subject, chat.worked, {
    building: true,
    seed: loaded,
  });
  const setUp = setUpOf(fresh, undefined, draft, undefined);
  rendered.push(setUp);
  return setUp === "ready" ? (
    <p>The canvas</p>
  ) : (
    <>
      <SettingUpBar
        back={{ label: "Workflows", to: "/" }}
        failed={setUp === "failed"}
        name="Invoices"
      />
      <SettingUp failed={setUp === "failed"} name="Invoices" />
    </>
  );
};

/** Opens the workflow's page over `fake`, its chat slot holding `chat`. */
const opened = async (
  fake: ReturnType<typeof fakeCore>,
  chat = building
): Promise<void> => {
  setActiveChat(chat, slotOf(subject));
  const rootRoute = createRootRoute({ component: Outlet });
  // The shell, whose context names who is signed in, with Grasp's chat.
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity: builder }),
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
    // The draft, read with the page's other reads as it loads.
    loader: async () =>
      await fake.core.withSession(
        async (session) => await session.drafts.get()
      ),
  });
  page.update({
    component: () => <WorkflowCanvas loaded={page.useLoaderData()} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core: fake.core },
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
};

/** Closes the page, as a reload does before it opens again. */
const closed = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** Reloads the page: it closes, and the tab keeps nothing it had of the chat. */
const reloaded = async (fake: ReturnType<typeof fakeCore>): Promise<void> => {
  closed();
  // Its chat's watch stops a task after the page lets go of it.
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<null>();
    setTimeout(() => {
      resolve(null);
    }, 0);
    await promise;
  });
  forgetKeptViews();
  await opened(fake);
};

/** Whether the page's bar says it is setting up. */
const badged = (): boolean =>
  [...document.querySelectorAll("[data-slot='badge']")].some(
    (each) => each.textContent.trim() === "Setting up"
  );

/** What the page shows in place of the canvas: being set up, not set up with Try again, or the canvas. */
const shows = (): string => {
  const text = document.body.textContent;
  if (text.includes("Setting up Invoices…")) {
    return "setting up";
  }
  if (text.includes("Invoices isn't ready yet")) {
    const again = [...document.querySelectorAll("button")].some(
      (each) => each.textContent.trim() === "Try again"
    );
    return again ? "not set up, Try again" : "not set up";
  }
  return text.includes("The canvas") ? "the canvas" : "nothing";
};

describe("a new workflow's set-up on its canvas", () => {
  afterEach(() => {
    closed();
    setActiveChat(undefined, slotOf(subject));
    rendered = [];
  });

  it("stays setting up while a new chat is started beside it mid-build, and says it isn't ready once the build ends", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake);
    await fake.chatSays(building, true);
    const working = shows();
    // New chat, in the chat docked beside the canvas.
    await act(async () => {
      setActiveChat("chat-new", slotOf(subject));
      await Promise.resolve();
    });
    await settled();
    await fake.chatSays("chat-new", false);
    const newChat = shows();
    await fake.build(true);

    expect([working, newChat, shows()]).toStrictEqual([
      "setting up",
      "setting up",
      "not set up, Try again",
    ]);
  });

  it("says it isn't ready once the chat building it is deleted mid-build", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake);
    await fake.chatSays(building, true);
    const working = shows();
    // Deleted: its object ends the build it opened as it goes.
    await fake.chatGone(building);
    await fake.build(true);

    expect([working, shows()]).toStrictEqual([
      "setting up",
      "not set up, Try again",
    ]);
  });

  it("finds the build ended once the draft's watch dropped as it ended, its telling lost", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake);
    const working = shows();
    // Ended as the connection went: the telling never came.
    await fake.build(true, false);
    const unheard = shows();
    await fake.drop();

    expect([working, unheard, shows()]).toStrictEqual([
      "setting up",
      "setting up",
      "not set up, Try again",
    ]);
  });

  it("stays setting up while a second chat only answers a question", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake, "chat-question");
    await fake.chatSays("chat-question", true);
    const asking = shows();
    await fake.chatSays("chat-question", false);

    expect([asking, shows()]).toStrictEqual(["setting up", "setting up"]);
  });

  it("says it isn't ready, with Try again, once the build ended without a draft that passes, its chat not beside it", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake, "chat-other");
    const workingBadge = badged();
    await fake.build(true);
    const ended = shows();
    const endedBadge = badged();
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent.trim() === "Try again")
        ?.click();
      await Promise.resolve();
    });
    await settled();

    // Its bar says it sets up while it does, and nothing of it once that failed.
    expect({
      ended,
      badges: [workingBadge, endedBadge],
      asked: fake.sent.map(({ text }) => text),
    }).toStrictEqual({
      ended: "not set up, Try again",
      badges: [true, false],
      asked: ["Try again to set up Invoices."],
    });
  });

  it("shows it isn't ready, with Try again, once its first build ended without a draft that passes, and setting up again once Try again asks the chat that built it", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake);
    await fake.build(true);
    const ended = shows();
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent.trim() === "Try again")
        ?.click();
      await Promise.resolve();
    });
    await settled();

    expect({
      ended,
      asked: fake.sent.map(({ text, subject: about }) => ({ text, about })),
      again: shows(),
    }).toStrictEqual({
      ended: "not set up, Try again",
      asked: [{ text: "Try again to set up Invoices.", about: subject }],
      again: "setting up",
    });
  });

  it("keeps its canvas once a draft of it passed, while a later build leaves it not passing and after it ends", async () => {
    // Never published; a draft of it passed once, and the one now doesn't.
    const fake = fakeCore({ ended: true, ready: true });
    await opened(fake);
    const before = shows();
    await fake.build(false);
    await fake.chatSays(building, true);
    const changing = shows();
    await fake.build(true);
    await fake.chatSays(building, false);

    expect([before, changing, shows()]).toStrictEqual([
      "the canvas",
      "the canvas",
      "the canvas",
    ]);
  });

  it("still shows it setting up once the page is reloaded while it builds, from its first render", async () => {
    const fake = fakeCore({ ended: false, ready: false });
    await opened(fake);
    await fake.chatSays(building, true);
    const before = shows();
    // The chat beside it not heard from yet since.
    rendered = [];
    await reloaded(fake);

    expect({ before, after: shows(), first: rendered[0] }).toStrictEqual({
      before: "setting up",
      after: "setting up",
      first: "setting-up",
    });
  });

  it("shows it set up or not from its first render as the page opens", async () => {
    const firsts: (string | undefined)[] = [];
    for (const build of [
      { ended: false, ready: false },
      { ended: true, ready: false },
      { ended: true, ready: true },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await opened(fakeCore(build));
      firsts.push(rendered[0]);
      rendered = [];
      closed();
    }

    expect(firsts).toStrictEqual(["setting-up", "failed", "ready"]);
  });
});
