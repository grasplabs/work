// @vitest-environment happy-dom

import type {
  ChatMessage,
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
import { wordsOf } from "../testing/test-words.ts";
import { loadExpressionParser } from "./expression-reads.ts";

// A new workflow Build it made, on its own page, while Grasp's agent builds
// it in the chat docked beside it, as a new App's workspace shows it
// (frame/setting-up.tsx): two states only. Being set up while the agent
// works on it; else the page as it is, its canvas as soon as a draft
// passes, an empty one when nothing came of it, never a failure screen of
// its own: the chat beside it says what happened. Core's reads are faked
// at the page's boundary; the clock is faked, so nothing waits on time.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, split from its route (the router's autoCodeSplitting),
// some 230 modules, and the chat's thread, which loads on its own: fetched
// while this file loads, before any hook or test runs, so none of the time one
// is given goes to it, however busy the machine.
await Promise.all([
  Route.options.component?.preload?.(),
  import("../chat/thread/thread.tsx"),
]);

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
  liveLabel: null,
  role,
  process: null,
  paused: false,
  createdAt: "2026-10-20T08:00:00.000Z",
});

/** Its draft as its builders share it, at `revision` (0: nothing written yet). */
const sharedAt = (revision: number): DraftRead => ({
  subject: { kind: "workflow", id: workflow },
  base: null,
  changed: [],
  deleted: [],
  definitionChanged: revision !== 0,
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
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
};

/** Build it, which made the workflow. */
const buildIt: ChatMessage = {
  id: 1,
  role: "user",
  text: "Build it",
  built: { workflow: { id: workflow, name: "Invoices" }, plan: "plan-1" },
  at: "2026-10-20T08:00:00.000Z",
};

/** Grasp's last words in its turn, which ended as `end` says. */
const answer = (end: "done" | "cancelled" | "failed"): ChatMessage => ({
  id: 2,
  role: "assistant",
  text: end === "done" ? "Which mailbox should it read?" : "",
  code: [],
  tools: [],
  end,
  at: "2026-10-20T08:01:00.000Z",
});

/** What the agent worked on after its `times`th write of the draft Build it made. */
const wrote = (times: number): ChatWork[] => [
  {
    kind: "workflow",
    id: workflow,
    updatedAt: new Date(Date.UTC(2026, 9, 20, 8, 0, times)).toISOString(),
    callId: `call-${times}`,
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
  checking: false,
  waiting: null,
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
  checking: false,
  waiting: null,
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

/** The test's latest act, once it has settled: what cleanup waits for. */
let acting: Promise<unknown> = Promise.resolve();
/** Whether the test is over, past its timeout too, and starts no act. */
let ended = false;

/**
 * Runs `work` in React's act, as the test's one act at a time. A test past
 * its timeout is not stopped: its act runs on, and React counts act scopes
 * across the file, so an act begun meanwhile (cleanup's, the next test's)
 * would overlap it and leave every later render held in React's queue,
 * failing each test after. Cleanup waits for this act; a test that is over
 * begins none.
 */
const acted = async (work: () => Promise<void>): Promise<void> => {
  if (ended) {
    throw new Error("The test is over: it begins no act.");
  }
  const running = (async () => {
    // React's act answers one `then`: awaited here alone.
    await act(work);
  })();
  acting = Promise.allSettled([running]);
  await running;
};

/** Lets every update on its way land, on the faked clock alone. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await acted(async () => {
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
      await acted(async () => {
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
 * (`listForSubject`) and followed (`watch`); its draft as `shared` and
 * `definition` answer, read again as the chat says it wrote.
 */
const opened = async ({
  role = "builder",
  watch,
  shared = () => sharedAt(0),
  definition = () => definitionAt(0, false),
  live = null,
  edit,
}: {
  role?: WorkflowResource["role"];
  watch: Watch;
  shared?: () => DraftRead;
  definition?: () => WorkflowDraft;
  /** Its live version, shared with a team; null before the first. */
  live?: number | null;
  /** Core's save of its draft; refused unless given. */
  edit?: (id: string, input: { source: string }) => Promise<WorkflowDraft>;
}): Promise<void> => {
  let title: string | null = null;
  const known = {
    workflowResources: {
      get: async () =>
        await Promise.resolve({
          ...resourceAs(role),
          currentVersion: live,
          title,
        }),
      setTitle: async (_id: string, next: string) => {
        title = next;
        return await Promise.resolve({
          ...resourceAs(role),
          currentVersion: live,
          title,
        });
      },
      draft: async () =>
        role === "builder"
          ? await Promise.resolve(definition())
          : await refused(),
      published: async () => await Promise.resolve(null),
      edit,
      members: {
        list: async () =>
          await Promise.resolve(
            live === null
              ? []
              : [
                  {
                    type: "team",
                    id: "finance",
                    name: "Finance",
                    role: "user",
                    addedBy: "user-1",
                    addedAt: "2026-10-20T08:00:00.000Z",
                  },
                ]
          ),
      },
    },
    drafts: {
      get: async () =>
        role === "builder" ? await Promise.resolve(shared()) : await refused(),
    },
    chats: {
      listForSubject: async () => await Promise.resolve([buildChat]),
      watch,
      offered: async () =>
        await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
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
  await acted(async () => {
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

/** Whether the page says `text`, in an element of its own. */
const says = (text: string): boolean =>
  [...document.querySelectorAll("body *")].some(
    (each) => each.childElementCount === 0 && wordsOf(each) === text
  );

/** Presses the button or menu item called `name`. */
const press = async (name: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, [role='menuitem']"),
  ].find(
    (each) => each.getAttribute("aria-label") === name || wordsOf(each) === name
  );
  if (found === undefined) {
    throw new Error(`Nothing called ${name}`);
  }
  await acted(async () => {
    found.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    found.click();
    await Promise.resolve();
  });
  await settled();
};

/** What its empty canvas says to one who builds it. */
const nothingDrawn =
  "Nothing is drawn yet. Tell Grasp in the chat how this work runs and its steps come here.";

/** Where the page stands, as the person sees it. */
const shownAs = () => ({
  settingUp: says("Setting up Invoices…"),
  badge: says("Setting up"),
  canvas: document.querySelector("[data-slot='workflow-canvas']") !== null,
  empty: says(nothingDrawn),
});

/** The sidebar's own button that a person can reach. */
const sidebarButton = (): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-slot="sidebar-trigger"]'),
  ].find((each) => each.closest("[inert]") === null);

/** What floats over the canvas: where its way back leads, the name after it, and its buttons. */
const overCanvas = () => {
  const bar = document.querySelector('[data-slot="app-shell-header"]');
  return {
    back: [...(bar?.querySelectorAll("a") ?? [])].map(
      (each) =>
        `${each.getAttribute("aria-label") ?? ""} ${each.getAttribute("href") ?? ""}`
    ),
    named:
      bar?.querySelector('a[aria-label^="Back to"] + [title]')?.textContent ??
      null,
    menu: bar?.querySelector('[aria-label="Workflow menu"]') !== null,
  };
};

const views = () =>
  [...document.querySelectorAll('[data-slot="app-shell-header"] [aria-label]')]
    .map((button) => button.getAttribute("aria-label"))
    .filter((label) => ["Flow", "Runs", "Settings"].includes(label ?? ""));

/** The workflow's name in the bar over the page, and whether it says Draft. */
const inBar = () => ({
  name: document.querySelector('[data-slot="title-edit"]')?.textContent,
  draft: says("Draft"),
});

/** Whether the page says it has changes only its builders see. */
const saysChanges = () =>
  document.querySelector('section[aria-label="Unpublished changes"]') !== null;

const settingUp = { settingUp: true, badge: true, canvas: false, empty: false };
const drawn = { settingUp: false, badge: false, canvas: true, empty: false };
/** Shown as it is: its empty canvas, which asks for the steps in the chat. */
const empty = { settingUp: false, badge: false, canvas: false, empty: true };

describe("a new workflow's page while Grasp builds it", () => {
  beforeEach(() => {
    ended = false;
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
  });

  afterEach(async () => {
    ended = true;
    const last = acting;
    acting = Promise.resolve();
    // An act that never settles keeps React's act scope open for good, so
    // no later test in the file could render whatever this did: it waits,
    // and fails at the hook's timeout, naming the stuck test.
    await last;
    // Takes the page down, and lets the chat's watch go, as it does a
    // moment after: each step runs, whatever the one before it threw.
    try {
      act(() => {
        root?.unmount();
        toast.dismiss();
      });
    } finally {
      root = undefined;
      try {
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
      } finally {
        document.body.replaceChildren();
        vi.useRealTimers();
        forgetActiveChats();
      }
    }
  });

  it("sets it up calmly while Grasp builds it: its name, Setting up, Share off, and nothing of the canvas", async () => {
    const { watch } = watchSending(update({ running: true }));
    await opened({ watch });
    const share = [...document.querySelectorAll("button")].find(
      (each) => wordsOf(each) === "Share with your team"
    );

    expect({
      ...shownAs(),
      shareOff: share?.getAttribute("aria-disabled") === "true",
    }).toStrictEqual({ ...settingUp, shareOff: true });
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
    await send(afterwards({ messages: [answer("done")] }));
    const done = shownAs();

    expect({ building, written, done }).toStrictEqual({
      building: settingUp,
      written: drawn,
      done: drawn,
    });
  });

  it("draws no step again while an answer beside it is written, and asks about a step in the chat as it is by then", async () => {
    await loadExpressionParser();
    const { watch, send } = watchSending(update({ running: true }));
    const drawnAgain = { count: 0 };
    const task = {
      id: "wait",
      pointer: "/steps/0/then/0",
      kind: "wait",
      label: "Wait a minute",
      detail: "1 minute",
      app: null,
      scopes: [],
      // Read as its card is drawn.
      get guarded() {
        drawnAgain.count += 1;
        return false;
      },
    };
    const definition: WorkflowDraft = {
      ...definitionAt(1, true),
      source: JSON.stringify({
        steps: [
          {
            id: "large",
            type: "if",
            condition: { $expr: "args.total > 5" },
            // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
            then: [{ id: "wait", type: "wait", for: "1 minute" }],
          },
        ],
      }),
      diagram: {
        tasks: [
          {
            ...task,
            id: "large",
            pointer: "/steps/0",
            kind: "if",
            label: "Is it large?",
            detail: null,
            guarded: false,
            scopes: [
              { kind: "then", name: null, guarded: false, tasks: [task] },
            ],
          },
        ],
      },
    };
    await opened({
      watch,
      shared: () => sharedAt(1),
      definition: () => definition,
    });
    /** How often the step is drawn for Grasp having written `text`. */
    const drawnFor = async (text: string): Promise<number> => {
      const before = drawnAgain.count;
      await send(
        afterwards({
          running: true,
          partial: {
            from: 0,
            text,
            code: [],
            tools: [],
            reasoning: { from: 0, text: "" },
          },
        })
      );
      return drawnAgain.count - before;
    };
    // The page may still settle with the first word: its controls are locked.
    await drawnFor("It");
    const words = [
      await drawnFor("It reads"),
      await drawnFor("It reads your"),
      await drawnFor("It reads your invoices"),
    ];
    // Its turn over: until then a step's menu stays shut.
    await send(afterwards({ messages: [answer("done")] }));
    await press("More for Wait a minute");
    await press("Ask Grasp");

    expect({
      words,
      asks: document.querySelector("form [contenteditable='true']")
        ?.textContent,
    }).toStrictEqual({
      words: [0, 0, 0],
      asks: "Change the step “Wait a minute” (wait) so that ",
    });
  });

  it.each([
    ["answered with a question", afterwards({ messages: [answer("done")] })],
    ["stopped", afterwards({ messages: [answer("cancelled")] })],
    ["cut off", afterwards({ messages: [answer("failed")], cutOff: true })],
  ] as const)(
    "shows it as it is once Grasp's turn is over with no draft that passes, never a failure screen of its own (%s)",
    async (_name, over) => {
      const { watch, send } = watchSending(update({ running: true }));
      await opened({ watch });
      const building = shownAs();
      await send(over);

      expect({ building, over: shownAs() }).toStrictEqual({
        building: settingUp,
        over: empty,
      });
    }
  );

  it("keeps the workflow views in the studio bar when a builder folds the navigation", async () => {
    const { watch } = watchSending(
      afterwards({ messages: [answer("done")], worked: wrote(1) })
    );
    await opened({
      watch,
      shared: () => sharedAt(1),
      definition: () => definitionAt(1, true),
    });
    const beside = views();
    await acted(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      beside,
      folded: views(),
      sidebar: sidebarButton() !== undefined,
    }).toStrictEqual({
      beside: ["Flow", "Runs", "Settings"],
      folded: ["Flow", "Runs", "Settings"],
      sidebar: true,
    });
  });

  it("is a draft in its bar until it is published, and is renamed there", async () => {
    const { watch } = watchSending(
      afterwards({ messages: [answer("done")], worked: wrote(1) })
    );
    await opened({
      watch,
      shared: () => sharedAt(1),
      definition: () => definitionAt(1, true),
    });
    const before = inBar();
    await acted(async () => {
      document
        .querySelector('[data-slot="title-edit"]')
        ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await Promise.resolve();
    });
    const field = document.querySelector<HTMLInputElement>(
      '[data-slot="title-field"]'
    );
    await acted(async () => {
      if (field !== null) {
        Reflect.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(field, "Supplier invoices");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await acted(async () => {
      field?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({ before, after: inBar() }).toStrictEqual({
      before: { name: "Invoices", draft: true },
      after: { name: "Supplier invoices", draft: true },
    });
  });

  it("says a live workflow has changes from the first one saved on its canvas, though the watch tells of none, reading each draft no more than once for it", async () => {
    await loadExpressionParser();
    const { watch } = watchSending(update());
    let revision = 0;
    let { source } = definitionAt(1, true);
    // How often core was asked for each: the draft shared, and its steps.
    const reads = { shared: 0, steps: 0 };
    await opened({
      watch,
      live: 1,
      shared: () => {
        reads.shared += 1;
        return { ...sharedAt(revision), base: 1 };
      },
      definition: () => {
        reads.steps += 1;
        return { ...definitionAt(revision, true), source };
      },
      // Core tells the page's watch of nothing: `drafts.watch` is refused.
      edit: async (_id, input) => {
        revision += 1;
        ({ source } = input);
        return await Promise.resolve({
          ...definitionAt(revision, true),
          source,
        });
      },
    });
    const before = { changes: saysChanges(), ...reads };
    await acted(async () => {
      document
        .querySelector<HTMLButtonElement>(
          "li [data-slot='workflow-canvas-step']"
        )
        ?.click();
      await Promise.resolve();
    });
    await settled();
    await acted(async () => {
      document
        .querySelector<HTMLElement>("[aria-label='Step'] h2 button")
        ?.click();
      await Promise.resolve();
    });
    const title = document.querySelector<HTMLInputElement>(
      "input[aria-label='Title']"
    );
    await acted(async () => {
      if (title !== null) {
        Reflect.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(title, "Wait a minute");
        title.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await acted(async () => {
      title?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      before: before.changes,
      saved: revision,
      after: saysChanges(),
      sharedReads: reads.shared - before.shared,
      stepReads: reads.steps - before.steps,
    }).toStrictEqual({
      before: false,
      saved: 1,
      after: true,
      sharedReads: 1,
      stepReads: 0,
    });
  });

  it("never sets it up for someone who only uses it", async () => {
    const { watch } = watchSending(update({ running: true }));
    await opened({ role: "user", watch });

    expect({
      ...shownAs(),
      notLive: says(
        "This workflow isn't live yet. Its steps show here once it's published."
      ),
      // The sidebar keeps its main list for them, so the page has the way back.
      over: overCanvas(),
    }).toStrictEqual({
      over: {
        back: ["Back to Workflows /workflows"],
        named: "Invoices",
        menu: true,
      },
      settingUp: false,
      badge: false,
      canvas: false,
      empty: false,
      notLive: true,
    });
  });
});
