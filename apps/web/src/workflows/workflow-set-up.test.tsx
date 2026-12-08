// @vitest-environment happy-dom

import type {
  ChatHistoryPage,
  ChatMessage,
  ChatQuestion,
  ChatSummary,
  ChatUpdate,
  ChatWork,
} from "@grasp-os/shared/chat";
import type { DraftRead } from "@grasp-os/shared/drafts";
import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  WorkflowDraft,
  WorkflowResource,
} from "@grasp-os/shared/workflow-resources";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { forgetActiveChats } from "../chat/active-chat.ts";
import { ChatPanel } from "../chat/chat-panel.tsx";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { Route } from "../routes/_shell.workflows.$workflow.tsx";
import { wordsOf } from "../test-words.ts";

// A new workflow Build it made, on its own page, while Grasp's agent builds
// it in the chat docked beside it, as a new App's workspace shows it
// (frame/setting-up.tsx): being set up while the agent works, and while
// the chat hasn't said yet where it stands, never a failure before; its
// canvas as soon as a draft passes; and once the agent is done without
// one, or the chat stopped short, that it isn't ready yet, with Try again,
// asked in the chat. Read from the chat's own pushed state alone, so a
// reload, or another device, lands where it was. Someone who only uses
// it, and a workflow not built from this chat, never see it set up.
// Core's reads are faked at the page's boundary; the clock is faked, so
// nothing waits on time.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const workflow = "wf-invoices";

const builder: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** The workflow Build it made: no version yet, as `role` reads it. */
const resourceAs = (role: WorkflowResource["role"]): WorkflowResource => ({
  id: workflow,
  namespace: "grasp",
  name: "Invoices",
  title: null,
  owner: "user-1",
  currentVersion: null,
  role,
  process: null,
  paused: false,
  createdAt: "2026-10-20T08:00:00.000Z",
});

/** Its draft as its builders share it, at `revision` (0: nothing written yet). */
const sharedAt = (revision: number): DraftRead => ({
  subject: { kind: "workflow", id: workflow },
  base: null,
  changed: revision === 0 ? [] : ["workflow.json"],
  deleted: [],
  definitionChanged: false,
  revision,
  updatedAt: revision === 0 ? null : "2026-10-20T08:00:30.000Z",
  updatedBy: revision === 0 ? null : "user-1",
  liveOutdated: false,
});

/** Its definition at `revision`: one step that passes, or nothing sound yet. */
const definitionAt = (revision: number, passes: boolean): WorkflowDraft => ({
  revision,
  source: passes
    ? JSON.stringify({ steps: [{ id: "wait", type: "wait", for: "1 minute" }] })
    : "",
  problems: passes
    ? []
    : [
        {
          code: "definition.invalid",
          message: "The workflow has no steps.",
          pointer: "/steps",
          remedy: "Add a step.",
        },
      ],
  diagram: passes
    ? {
        tasks: [
          {
            id: "wait",
            pointer: "/steps/0",
            kind: "wait",
            label: null,
            detail: "1 minute",
            guarded: false,
            app: null,
            next: { kind: "continue" },
            scopes: [],
          },
        ],
      }
    : null,
});

/** The chat Build it was pressed in, as core lists it. */
const buildChat: ChatSummary = {
  id: "chat-build",
  title: "Invoices",
  createdAt: "2026-10-20T08:00:00.000Z",
  lastAt: "2026-10-20T08:00:00.000Z",
  running: false,
  unread: false,
  make: null,
  archived: false,
};

/** Build it, which made the workflow. */
const buildIt: ChatMessage = {
  id: 1,
  role: "user",
  text: "Build it",
  built: { workflow: { id: workflow, name: "Invoices" }, plan: "plan-1" },
  at: "2026-10-20T08:00:00.000Z",
};

/** Grasp's answer, its turn over. */
const answer = (id: number): ChatMessage => ({
  id,
  role: "assistant",
  text: "Invoices is set up.",
  code: [],
  tools: [],
  end: "done",
  at: "2026-10-20T08:01:00.000Z",
});

/** What the agent worked on after its `times`th write of the draft. */
const wrote = (times: number): ChatWork[] => [
  {
    kind: "workflow",
    id: workflow,
    updatedAt: new Date(Date.UTC(2026, 9, 20, 8, 0, times)).toISOString(),
    callId: null,
  },
];

/** The chat as its watch sends it first, `overrides` aside: nothing running. */
const update = (overrides: Partial<ChatUpdate> = {}): ChatUpdate => ({
  messages: [buildIt],
  older: false,
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  worked: [],
  ...overrides,
});

/** A later update of the chat's watch: what came after, `overrides` aside. */
const afterwards = (overrides: Partial<ChatUpdate> = {}): ChatUpdate => ({
  messages: [],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  ...overrides,
});

/** Core's `chats.watch`: what it sends, through `received`. */
type Watch = (
  chatId: string,
  after: number | null,
  received: (sent: ChatUpdate) => void
) => Promise<{ release: () => Promise<void>; [Symbol.dispose]: () => void }>;

/** A watch that is answered: release it, and it is gone. */
const watching = () => ({
  release: async () => {
    await Promise.resolve();
  },
  [Symbol.dispose]: () => {
    // Nothing held.
  },
});

/** Lets every update on its way land, on the faked clock alone. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
};

/** A watch that sends `first` at once, as core answers, and later updates through `send`. */
const watchSending = (
  first: ChatUpdate
): { watch: Watch; send: (next: ChatUpdate) => Promise<void> } => {
  let received: ((sent: ChatUpdate) => void) | undefined;
  return {
    watch: async (_chat, _after, to) => {
      received = to;
      to(first);
      return await Promise.resolve(watching());
    },
    send: async (sent) => {
      await act(async () => {
        received?.(sent);
        await Promise.resolve();
      });
      await settled();
    },
  };
};

/** What the test's core refuses: nothing of it is the page's concern here. */
const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw roleErrors.create("role.forbidden");
};

let root: Root | undefined;

/**
 * The workflow's page, opened as `role`, its chat found from core
 * (`forSubject`) and followed (`watch`); its draft as `shared` and
 * `definition` answer, read again as the chat says it wrote. Answers what
 * the chat was asked.
 */
const opened = async ({
  role = "builder",
  forSubject = async () => await Promise.resolve(buildChat),
  watch,
  shared = () => sharedAt(0),
  definition = () => definitionAt(0, false),
  earlier = async () => await Promise.withResolvers<never>().promise,
}: {
  role?: WorkflowResource["role"];
  forSubject?: () => Promise<ChatSummary | null>;
  watch: Watch;
  shared?: () => DraftRead;
  definition?: () => WorkflowDraft;
  earlier?: (before: number) => Promise<ChatHistoryPage>;
}): Promise<{ asked: string[] }> => {
  const asked: string[] = [];
  const known = {
    workflowResources: {
      get: async () => await Promise.resolve(resourceAs(role)),
      draft: async () =>
        role === "builder"
          ? await Promise.resolve(definition())
          : await refused(),
      published: async () => await Promise.resolve(null),
    },
    drafts: {
      get: async () =>
        role === "builder" ? await Promise.resolve(shared()) : await refused(),
    },
    chats: {
      forSubject: async () => await forSubject(),
      watch,
      history: async (_chatId: string, before: number) => await earlier(before),
      offered: async () =>
        await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
      send: async (_chatId: string, question: ChatQuestion) => {
        asked.push(question.text);
        await Promise.resolve();
      },
    },
  };
  // What the test gives, else refused.
  const session = new Proxy(known, {
    get: (target, name) => {
      const part: unknown = Reflect.get(target, name);
      return new Proxy(typeof part === "object" && part !== null ? part : {}, {
        get: (methods, method) => {
          const given: unknown = Reflect.get(methods, method);
          return given ?? refused;
        },
      });
    },
  });
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute({ component: Outlet });
  // The shell: who is signed in, with Grasp's chat beside the page, as
  // the app's has it.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: builder }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
          <ChatPanel />
        </GlobalChatProvider>
        <Toaster />
      </SidebarProvider>
    ),
  });
  const pageAt = {
    id: "/workflows/$workflow",
    path: "/workflows/$workflow",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({
      initialEntries: [`/workflows/${workflow}`],
    }),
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
  return { asked };
};

/** Whether the page says `text`, in an element of its own. */
const says = (text: string): boolean =>
  [...document.querySelectorAll("body *")].some(
    (each) => each.childElementCount === 0 && wordsOf(each) === text
  );

/** Where the page stands, as the person sees it. */
const shownAs = () => ({
  settingUp: says("Setting up Invoices…"),
  notReady: says("Invoices isn't ready yet"),
  canvas: document.querySelector("[data-slot='workflow-canvas']") !== null,
});

const settingUp = { settingUp: true, notReady: false, canvas: false };
const notReady = { settingUp: false, notReady: true, canvas: false };
const drawn = { settingUp: false, notReady: false, canvas: true };

/** Presses the button named `name`. */
const press = async (name: string): Promise<void> => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

describe("a new workflow's page while Grasp builds it", () => {
  beforeAll(async () => {
    await import("../chat/thread.tsx");
  });

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
  });

  afterEach(async () => {
    act(() => {
      root?.unmount();
      toast.dismiss();
    });
    root = undefined;
    // The chat's watch lets go a moment after its page.
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    vi.useRealTimers();
    document.body.replaceChildren();
    forgetActiveChats();
  });

  it("sets it up calmly while Grasp builds it: its name, Setting up, Share off, and nothing of the canvas", async () => {
    const { watch } = watchSending(update({ running: true }));
    await opened({ watch });
    const share = [...document.querySelectorAll("button")].find(
      (each) => wordsOf(each) === "Share with your team"
    );

    expect({
      ...shownAs(),
      badge: says("Setting up"),
      shareOff: share?.getAttribute("aria-disabled") === "true",
    }).toStrictEqual({ ...settingUp, badge: true, shareOff: true });
  });

  it("shows its canvas as soon as Grasp's draft passes, while Grasp still works, and keeps it once Grasp is done", async () => {
    let revision = 0;
    const { watch, send } = watchSending(update({ running: true }));
    await opened({
      watch,
      shared: () => sharedAt(revision),
      definition: () => definitionAt(revision, revision > 0),
    });
    const building = shownAs();
    // The agent writes a draft that passes, and works on.
    revision = 1;
    await send(afterwards({ running: true, worked: wrote(1) }));
    const written = shownAs();
    // Its turn over.
    await send(afterwards({ messages: [answer(2)] }));
    const done = shownAs();

    expect({ building, written, done }).toStrictEqual({
      building: settingUp,
      written: drawn,
      done: drawn,
    });
  });

  it.each([
    ["seen ending here", "here"],
    ["opened afterwards, its Build it on this page", "page"],
    ["opened afterwards, its Build it on an earlier page", "earlier"],
  ] as const)(
    "says it isn't ready once Grasp answered without a draft that passes, and asks again in the chat (%s)",
    async (_name, how) => {
      const later: ChatMessage[] = [
        {
          id: 41,
          role: "user",
          text: "And the totals?",
          at: "2026-10-20T09:00:00.000Z",
        },
        answer(42),
      ];
      // What its watch sends first: Grasp at work, or its turn over, its
      // Build it on the page sent or on an earlier one.
      const first = {
        here: update({ running: true }),
        page: update({ messages: [buildIt, answer(2)] }),
        earlier: update({ messages: later, older: true }),
      }[how];
      const { watch, send } = watchSending(first);
      const { asked } = await opened({
        watch,
        definition: () => definitionAt(1, false),
        shared: () => sharedAt(how === "here" ? 0 : 1),
        // The chat's start, Build it and its answer, read back to.
        earlier: async () =>
          await Promise.resolve({
            messages: [buildIt, answer(2)],
            older: false,
          }),
      });
      if (how === "here") {
        await send(afterwards({ messages: [answer(2)] }));
      }
      const shown = shownAs();
      await press("Try again");

      expect({ shown, asked }).toStrictEqual({
        shown: notReady,
        asked: ["Try again to set up Invoices."],
      });
    }
  );

  it("says it isn't ready when the chat stopped short of Grasp's answer, its Build it never under way", async () => {
    const { watch } = watchSending(
      update({
        stopped: {
          code: "model.provider_missing",
          message: "There's no AI provider to answer with.",
        },
      })
    );
    await opened({ watch });

    expect(shownAs()).toStrictEqual(notReady);
  });

  it("shows it as being set up, never as not ready, until the chat's own watch answers, and then where it stands", async () => {
    const answered = Promise.withResolvers<boolean>();
    let received: ((sent: ChatUpdate) => void) | undefined;
    await opened({
      watch: async (_chat, _after, to) => {
        received = to;
        await answered.promise;
        to(update({ messages: [buildIt, answer(2)] }));
        return await Promise.resolve(watching());
      },
    });
    const waiting = shownAs();
    await act(async () => {
      answered.resolve(true);
      await Promise.resolve();
    });
    await settled();
    const known = shownAs();

    expect({ waiting, known, watched: received !== undefined }).toStrictEqual({
      waiting: settingUp,
      known: notReady,
      watched: true,
    });
  });

  it("follows what the chat shows once its watch can't be reached, never set up for ever", async () => {
    await opened({
      watch: async () => {
        await Promise.resolve();
        // Core won't follow it: the chat says so beside the page.
        throw Object.assign(
          new Error("Too much is open on this page at once. Reload the page."),
          { code: "agent.too_many_watches" }
        );
      },
    });

    expect({
      ...shownAs(),
      chatSays: says("Too much is open on this page at once. Reload the page."),
    }).toStrictEqual({ ...notReady, chatSays: true });
  });

  it.each<[string, ChatSummary | null, ChatUpdate]>([
    [
      "a chat that never built it",
      buildChat,
      update({
        messages: [
          {
            id: 1,
            role: "user",
            text: "Make me one.",
            at: "2026-10-20T08:00:00.000Z",
          },
          answer(2),
        ],
      }),
    ],
    ["no chat that worked on it", null, update()],
  ])(
    "shows a new workflow not built from its chat as it is, never set up or not ready (%s)",
    async (_name, found, first) => {
      const { watch } = watchSending(first);
      await opened({
        forSubject: async () => await Promise.resolve(found),
        watch,
      });

      expect(shownAs()).toStrictEqual({
        settingUp: false,
        notReady: false,
        canvas: false,
      });
    }
  );

  it("never sets it up for someone who only uses it", async () => {
    const { watch } = watchSending(update({ running: true }));
    await opened({ role: "user", watch });

    expect({ ...shownAs(), badge: says("Setting up") }).toStrictEqual({
      settingUp: false,
      notReady: false,
      canvas: false,
      badge: false,
    });
  });
});
