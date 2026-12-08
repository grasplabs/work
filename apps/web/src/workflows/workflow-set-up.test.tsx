// @vitest-environment happy-dom

import type {
  ChatHistoryPage,
  ChatMessage,
  ChatQuestion,
  ChatSummary,
  ChatUpdate,
  ChatWaits,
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

import { forgetActiveChats, setActiveChat } from "../chat/active-chat.ts";
import { ChatPanel } from "../chat/chat-panel.tsx";
import { slotOf } from "../chat/chat-subject.ts";
import { readOlder } from "../chat/chat-watch.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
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

/**
 * What the chat worked on, as core pushes it: the workflow its Build it
 * made, Grasp's answer after it as `built` says.
 */
const made = (built: "unanswered" | "answered"): ChatWork[] => [
  {
    kind: "workflow",
    id: workflow,
    updatedAt: "2026-10-20T08:00:00.000Z",
    callId: "plan-1",
    built,
  },
];

/** What the agent worked on after its `times`th write of the draft Build it made. */
const wrote = (times: number): ChatWork[] => [
  {
    kind: "workflow",
    id: workflow,
    updatedAt: new Date(Date.UTC(2026, 9, 20, 8, 0, times)).toISOString(),
    callId: `call-${times}`,
    built: "unanswered",
  },
];

/** The chat as its watch sends it first, `overrides` aside: Build it sent, nothing running. */
const update = (overrides: Partial<ChatUpdate> = {}): ChatUpdate => ({
  messages: [buildIt],
  older: false,
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  worked: made("unanswered"),
  ...overrides,
});

/** The chat once Grasp answered its Build it, as its watch sends it first. */
const answeredUpdate = (): ChatUpdate =>
  update({ messages: [buildIt, answer(2)], worked: made("answered") });

/** A later update of the chat's watch: what came after, `overrides` aside. */
const afterwards = (overrides: Partial<ChatUpdate> = {}): ChatUpdate => ({
  messages: [],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  ...overrides,
});

/** Grasp's turn after Build it over, as a later update of the watch says it. */
const answeredAfter = (): ChatUpdate =>
  afterwards({ messages: [answer(2)], worked: made("answered") });

/** The step that holds a change, its one call as `state`. */
const stepWith = (state: "waiting" | "sending"): ChatWaits => ({
  at: state === "waiting" ? 1 : 2,
  waiting: [
    {
      kind: "step",
      item: { step: "call-1", calls: [{ id: "held-1", state }] },
    },
  ],
  more: {},
  refused: [],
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
  taken = async () => {
    await Promise.resolve();
  },
}: {
  role?: WorkflowResource["role"];
  forSubject?: () => Promise<ChatSummary | null>;
  watch: Watch;
  shared?: () => DraftRead;
  definition?: () => WorkflowDraft;
  earlier?: (before: number) => Promise<ChatHistoryPage>;
  /** Core's answer to each question asked: taken once it resolves, refused if it throws. */
  taken?: () => Promise<void>;
}): Promise<{ asked: ChatQuestion[] }> => {
  const asked: ChatQuestion[] = [];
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
        asked.push(question);
        await taken();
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
/** Shown as it is: its empty canvas, neither set up nor not ready. */
const drawnNot = { settingUp: false, notReady: false, canvas: false };

/** Takes the page down, and lets the chat's watch go, as it does a moment after. */
const takenDown = async (): Promise<void> => {
  act(() => {
    root?.unmount();
    toast.dismiss();
  });
  root = undefined;
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  document.body.replaceChildren();
};

/** Core's answer to a watch it won't hold now: the chat says so beside the page. */
const tooMany = async (): Promise<never> => {
  await Promise.resolve();
  throw Object.assign(
    new Error("Too much is open on this page at once. Reload the page."),
    { code: "agent.too_many_watches" }
  );
};

/** Core's answer to a watch of a chat that isn't there: deleted, or not the person's. */
const notFound = async (): Promise<never> => {
  await Promise.resolve();
  throw Object.assign(new Error("That chat isn't there."), {
    code: "agent.chat_not_found",
  });
};

/** Core's refusal of a question: not one it takes, sent again or not. */
const refusedQuestion = async (): Promise<never> => {
  await Promise.resolve();
  throw Object.assign(new Error("Grasp couldn't send that."), {
    code: "agent.invalid_request",
  });
};

/** Core's copy of `question`, as the chat's watch sends it once taken. */
const copyOf = (id: number, question: ChatQuestion): ChatMessage => ({
  id,
  role: "user",
  text: question.text,
  key: question.key,
  at: "2026-10-20T09:00:00.000Z",
});

/** The button named `name`, if there is one. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name
  );

/** Try again where the page says it isn't ready, if it offers it: not one of another part's. */
const retryOffered = (): boolean =>
  [...document.querySelectorAll("[data-slot='empty']")].some(
    (place) =>
      wordsOf(place.querySelector("[data-slot='empty-title']") ?? place) ===
        "Invoices isn't ready yet" &&
      [...place.querySelectorAll("button")].some(
        (each) => wordsOf(each) === "Try again"
      )
  );

/** Presses the button named `name`. */
const press = async (name: string): Promise<void> => {
  const found = buttonNamed(name);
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
    await takenDown();
    vi.useRealTimers();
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
    await send(answeredAfter());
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
    ["opened afterwards, its Build it far back in a long chat", "earlier"],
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
      // Build it on the page sent or long before it, as core says.
      const first = {
        here: update({ running: true }),
        page: answeredUpdate(),
        earlier: update({
          messages: later,
          older: true,
          worked: made("answered"),
        }),
      }[how];
      const { watch, send } = watchSending(first);
      const taking = Promise.withResolvers<boolean>();
      const { asked } = await opened({
        watch,
        taken: async () => {
          await taking.promise;
        },
        definition: () => definitionAt(1, false),
        shared: () => sharedAt(how === "here" ? 0 : 1),
      });
      if (how === "here") {
        await send(answeredAfter());
      }
      const shown = shownAs();
      await press("Try again");
      // Pressed again while it is on its way: nothing more is asked.
      const onItsWay = buttonNamed("Try again")?.disabled;
      await press("Try again");
      // Core took it, its chat not told yet: still off.
      await act(async () => {
        taking.resolve(true);
        await Promise.resolve();
      });
      await settled();
      const takenOff = buttonNamed("Try again")?.disabled;
      // Core's copy of the question, and Grasp at work on it.
      const [question] = asked;
      if (question === undefined) {
        throw new Error("Nothing was asked");
      }
      await send(
        afterwards({ messages: [copyOf(43, question)], running: true })
      );

      expect({
        shown,
        onItsWay,
        takenOff,
        asked: asked.map(({ text }) => text),
        after: shownAs(),
      }).toStrictEqual({
        shown: notReady,
        onItsWay: true,
        takenOff: true,
        asked: ["Try again to set up Invoices."],
        after: settingUp,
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

  it("says it isn't ready, with Try again, when its Build it's turn was cut off before Grasp answered, a restart's stop gone", async () => {
    // Over a restart the chat keeps that its last turn was cut off, not why.
    const { watch } = watchSending(update({ cutOff: true }));
    await opened({ watch });

    expect({ ...shownAs(), again: retryOffered() }).toStrictEqual({
      ...notReady,
      again: true,
    });
  });

  it("keeps it being set up while Grasp's answer waits on the person's decision on a change, and says where it stands once Grasp answered", async () => {
    const { watch, send } = watchSending(update({ running: true }));
    await opened({ watch });
    // Grasp's run parks on the change: no longer working, not ended.
    await send(afterwards({ waits: stepWith("waiting") }));
    const waiting = shownAs();
    // Approved: the run goes on.
    await send(afterwards({ running: true, waits: stepWith("sending") }));
    const goingOn = shownAs();
    await send(answeredAfter());

    expect({ waiting, goingOn, answered: shownAs() }).toStrictEqual({
      waiting: settingUp,
      goingOn: settingUp,
      answered: notReady,
    });
  });

  it("offers Try again again once its question couldn't be sent", async () => {
    const { watch } = watchSending(answeredUpdate());
    const { asked } = await opened({ watch, taken: refusedQuestion });
    await press("Try again");
    const refusedOff = buttonNamed("Try again")?.disabled;
    await press("Try again");

    expect({
      ...shownAs(),
      refusedOff,
      asked: asked.map(({ text }) => text),
    }).toStrictEqual({
      ...notReady,
      refusedOff: false,
      asked: ["Try again to set up Invoices.", "Try again to set up Invoices."],
    });
  });

  it("hides Try again once the chat's watch can't be reached after it answered, the chat saying why", async () => {
    let dropped: (() => void) | undefined;
    let watches = 0;
    await opened({
      watch: async (_chat, _after, to) => {
        watches += 1;
        if (watches > 1) {
          return await tooMany();
        }
        // It ends by itself later: followed again, which core refuses.
        dropped = () => {
          const ends: unknown = Reflect.get(to, Symbol.dispose);
          if (typeof ends === "function") {
            ends.call(to);
          }
        };
        to(answeredUpdate());
        return await Promise.resolve(watching());
      },
    });
    const answered = { ...shownAs(), again: retryOffered() };
    await act(async () => {
      dropped?.();
      // Followed again after its pause, at most a second the first time.
      await vi.advanceTimersByTimeAsync(1000);
    });
    await settled();

    expect({
      answered,
      lost: {
        ...shownAs(),
        again: retryOffered(),
        chatSays: says(
          "Too much is open on this page at once. Reload the page."
        ),
      },
    }).toStrictEqual({
      answered: { ...notReady, again: true },
      lost: { ...notReady, again: false, chatSays: true },
    });
  });

  it("never says it isn't ready where its draft couldn't be read: the page says so instead", async () => {
    const { watch } = watchSending(answeredUpdate());
    await opened({
      watch,
      definition: () => {
        throw roleErrors.create("role.forbidden");
      },
    });

    expect({
      ...shownAs(),
      pageSays: says("This page didn't load"),
    }).toStrictEqual({
      settingUp: false,
      notReady: false,
      canvas: false,
      pageSays: true,
    });
  });

  it("shows it as being set up, never as not ready, until the chat's own watch answers, and then where it stands", async () => {
    const answered = Promise.withResolvers<boolean>();
    let received: ((sent: ChatUpdate) => void) | undefined;
    await opened({
      watch: async (_chat, _after, to) => {
        received = to;
        await answered.promise;
        to(answeredUpdate());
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

  it("shows it as it is once its chat's watch can't be reached, never set up for ever, the chat saying why", async () => {
    // Core won't follow the chat: the chat says so beside the page.
    await opened({ watch: tooMany });

    expect({
      ...shownAs(),
      chatSays: says("Too much is open on this page at once. Reload the page."),
    }).toStrictEqual({
      settingUp: false,
      notReady: false,
      canvas: false,
      chatSays: true,
    });
  });

  it("keeps Publish off while the chat last showed Grasp at work, though its watch can't be reached now", async () => {
    // Seen at work, then left: the tab keeps the chat as it was.
    const { watch } = watchSending(update({ running: true }));
    await opened({ watch });
    await takenDown();
    // Back, and core won't follow the chat now.
    await opened({ watch: tooMany });
    const shown = shownAs();
    await press("Publish");
    const dialog = document.querySelector("[role='dialog']");
    const publish = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (each) => wordsOf(each) === "Publish"
    );

    expect({
      shown,
      says: dialog?.textContent.includes("Grasp is still working on it…"),
      publishOff: publish?.disabled,
    }).toStrictEqual({
      shown: { settingUp: false, notReady: false, canvas: false },
      says: true,
      publishOff: true,
    });
  });

  it("never sits on being set up while a chat the person started beside it can't be sent", async () => {
    // No chat worked on it yet; the person asks in a new one, which core
    // won't take.
    const { asked } = await opened({
      forSubject: async () => await Promise.resolve(null),
      watch: notFound,
      taken: refusedQuestion,
    });
    const box = document.querySelector("[role='textbox']");
    if (box === null) {
      throw new Error("No box to ask in");
    }
    await act(async () => {
      typeInPrompt(box, "Make it run every morning");
      await Promise.resolve();
    });
    await act(async () => {
      box.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      ...shownAs(),
      asked: asked.map(({ text }) => text),
    }).toStrictEqual({
      settingUp: false,
      notReady: false,
      canvas: false,
      asked: ["Make it run every morning"],
    });
  });

  it("never shows it ready for a moment while the chat the tab held open for it is gone, and sets it up from the chat that builds it", async () => {
    // The tab held a chat open for it that was deleted since.
    setActiveChat("chat-gone", slotOf({ kind: "workflow", id: workflow }));
    // Publish, the ready bar's, as each change put it on the page.
    const ready: boolean[] = [];
    const seen = new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const added of addedNodes) {
          ready.push(
            added instanceof Element &&
              [added, ...added.querySelectorAll("button")].some(
                (each) =>
                  each.tagName === "BUTTON" && wordsOf(each) === "Publish"
              )
          );
        }
      }
    });
    seen.observe(document.body, { childList: true, subtree: true });
    const { watch } = watchSending(update({ running: true }));
    await opened({
      watch: async (chatId, after, to) =>
        chatId === "chat-gone"
          ? await notFound()
          : await watch(chatId, after, to),
    });
    seen.disconnect();

    expect({ ...shownAs(), everReady: ready.includes(true) }).toStrictEqual({
      ...settingUp,
      everReady: false,
    });
  });

  it("never says it isn't ready when the chat stopped short of a question that isn't its Build it", async () => {
    const { watch } = watchSending(
      update({
        messages: [
          {
            id: 1,
            role: "user",
            text: "What can it do?",
            at: "2026-10-20T08:00:00.000Z",
          },
        ],
        worked: [],
        stopped: {
          code: "model.provider_missing",
          message: "There's no AI provider to answer with.",
        },
      })
    );
    await opened({ watch });

    expect(shownAs()).toStrictEqual({
      settingUp: false,
      notReady: false,
      canvas: false,
    });
  });

  it.each([
    // Made by hand in a long chat: nothing to set up.
    ["a long chat that never built it", [], { ...drawnNot }],
    // Its Build it far back, answered, with nothing to show.
    ["its Build it far back in a long chat", made("answered"), notReady],
  ] as const)(
    "shows a new workflow where its chat leaves it, and scrolling up in the chat changes nothing (%s)",
    async (_name, worked, expected) => {
      const { watch } = watchSending(
        update({
          messages: [
            {
              id: 41,
              role: "user",
              text: "And the totals?",
              at: "2026-10-20T09:00:00.000Z",
            },
            answer(42),
          ],
          older: true,
          worked: [...worked],
        })
      );
      // Its earlier messages, a page at a time, as the person scrolls up.
      const read: number[] = [];
      await opened({
        watch,
        earlier: async (before) => {
          read.push(before);
          return await Promise.resolve({
            messages: [
              {
                id: before - 1,
                role: "user",
                text: "Before that?",
                at: "2026-10-20T08:30:00.000Z",
              },
            ],
            older: true,
          });
        },
      });
      const opening = shownAs();
      // Nothing read of the chat before the person scrolls.
      const readOpening = read.length;
      // Whether the page ever said it was being set up as the chat scrolled.
      const setUpSaid: boolean[] = [];
      const seen = new MutationObserver(() => {
        setUpSaid.push(says("Setting up Invoices…"));
      });
      seen.observe(document.body, { childList: true, subtree: true });
      for (let page = 0; page < 3; page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a page after the other
        await act(async () => {
          await readOlder(buildChat.id);
        });
        // oxlint-disable-next-line no-await-in-loop -- a page after the other
        await settled();
      }
      seen.disconnect();

      expect({
        opening,
        readOpening,
        scrolled: shownAs(),
        read,
        everSetUp: setUpSaid.includes(true),
      }).toStrictEqual({
        opening: expected,
        readOpening: 0,
        scrolled: expected,
        // A page for each scroll, as the thread asks: none for the page.
        read: [41, 40, 39],
        everSetUp: false,
      });
    }
  );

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
        worked: [],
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
