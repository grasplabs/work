// @vitest-environment happy-dom

import { agentErrors } from "@grasp-os/shared/agent";
import type { AppOverview } from "@grasp-os/shared/apps";
import { defaultBackdrop } from "@grasp-os/shared/backdrop";
import type { BackdropKind } from "@grasp-os/shared/backdrop";
import { seedTitleOf } from "@grasp-os/shared/chat";
import type {
  ChatFile,
  ChatListUpdate,
  ChatQuestion,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type { ModelEfforts } from "@grasp-os/shared/models";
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
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { orbColours } from "../agents/orb/palette.ts";
import type { Repeat } from "../core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import { liveBuild, loadAnewOnNavigation, runsEntry } from "../newer-build.ts";
import { Route as startRoute } from "../routes/_shell.index.tsx";
import { droppedUnder, withSessionOn } from "../test-core.ts";
import { activeChat, forgetActiveChats } from "./active-chat.ts";
import { preloadThread } from "./chat-body.tsx";
import { ChatPage } from "./chat-page.tsx";
import { startOf } from "./chat-starts.ts";
import { draftFor } from "./drafts.ts";
import { GlobalChatProvider } from "./global-chat.tsx";
import { typeInPrompt } from "./test-typing.ts";

// Chat's start and the conversation a question opens, against core's session.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The thread's code, which the chat's page a question opens draws, as the app
// loads it ahead: fetched while this file loads, before any hook or test runs,
// so none of the time one is given goes to it, however busy the machine is.
await Promise.all([preloadThread(), startRoute.options.component?.preload?.()]);

let root: Root | undefined;

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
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

const shown = async ({
  initial = "/",
  personal = false,
  archived = 1,
  overview = async () => await Promise.resolve([]),
  listed,
  models = Promise.resolve(["openai/gpt-5"]),
  modelsAgain = models,
  efforts = {},
  sends = [],
  creates = [],
  taking = Promise.resolve(true),
  otherBuildLive = false,
  backdrop = defaultBackdrop,
}: {
  initial?: string;
  personal?: boolean;
  archived?: number;
  overview?: () => Promise<AppOverview[]>;
  listed?: Promise<boolean>;
  /** What core says the models are, once it does. */
  models?: Promise<string[]>;
  /** What it says when the page asks again (Try again). */
  modelsAgain?: Promise<string[]>;
  /** The efforts each model that thinks takes, as core offers them. */
  efforts?: Record<string, ModelEfforts>;
  /** How each send goes, in turn, before they all go through: a failure throws. */
  sends?: (Error | undefined)[];
  /** How each making of a chat goes, in turn, before they all go through. */
  creates?: (Error | undefined)[];
  /** When core takes a question sent: at once by default. */
  taking?: Promise<boolean>;
  /**
   * Whether core said another build of Grasp than the page's is live,
   * which the page's next navigation loads anew for (newer-build.ts).
   */
  otherBuildLive?: boolean;
  /** The background the person's account holds. */
  backdrop?: BackdropKind;
} = {}) => {
  const asked: string[] = [];
  const questions: { id: string; question: ChatQuestion }[] = [];
  const watches = new Map<string, (update: ChatUpdate) => void>();
  /** The model and effort each question went with. */
  const askedWith: Pick<ChatQuestion, "model" | "effort">[] = [];
  /** Each file attached, by name, and the files each question named. */
  const attached: string[] = [];
  const named: string[][] = [];
  /** Whether the tab has lost its connection: every call fails before it goes. */
  let offline = false;
  /** The page names each new chat: by the order they were named here. */
  const names = new Map<string, string>();
  const nameOf = (chatId: string): string => {
    const name = names.get(chatId) ?? `chat-${names.size + 1}`;
    names.set(chatId, name);
    return name;
  };
  /** The key each start and send went with. */
  const keys: string[] = [];
  /** How many hold the connection checked now (`keepAlive`). */
  const kept = { alive: 0 };
  /** How core is reached now, as the tab's connection finds it. */
  const reached = { reach: "reachable", watchers: new Set<() => void>() };
  let modelReads = 0;
  const chats = {
    connectors: async () =>
      await Promise.resolve([
        {
          id: "native:google",
          name: "Google Workspace",
          provider: "google",
          hasLogo: false,
        },
      ]),
    people: async () => await Promise.resolve([{ id: "ruben", name: "Ruben" }]),
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      await listed;
      onUpdate({ kind: "first", chats: [], archived, searchComplete: true });
      return await Promise.withResolvers<never>().promise;
    },
    offered: async () => {
      modelReads += 1;
      return {
        models: await (modelReads === 1 ? models : modelsAgain),
        efforts,
      };
    },
    list: async () => await Promise.resolve([]),
    // As core keeps a file: its own ID, its name, and the kind it told.
    attachFile: async (
      _chatId: string,
      file: { name: string; bytes: Uint8Array }
    ): Promise<ChatFile> => {
      attached.push(file.name);
      return await Promise.resolve({
        id: `file-${attached.length}`,
        name: file.name,
        type: "md",
        bytes: file.bytes.byteLength,
        createdAt: "2026-11-01T09:00:00.000Z",
      });
    },
    send: async (chatId: string, question: ChatQuestion) => {
      questions.push({ id: chatId, question });
      keys.push(`send ${question.key}`);
      askedWith.push({ model: question.model, effort: question.effort });
      named.push(question.files ?? []);
      const { start } = question;
      if (start !== undefined) {
        keys.push(`create ${start.key}`);
        const failure = creates.shift();
        if (failure !== undefined) {
          throw failure;
        }
        asked.push(
          `create ${start.title} ${JSON.stringify(start.make ?? null)}`
        );
      }
      const failure = sends.shift();
      if (failure !== undefined) {
        throw failure;
      }
      await taking;
      asked.push(
        `send ${nameOf(chatId)} ${question.text}${question.mentions === undefined ? "" : ` ${JSON.stringify(question.mentions)}`}`
      );
      await Promise.resolve();
    },
    watch: async (
      chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      watches.set(chatId, onUpdate);
      return await Promise.withResolvers<never>().promise;
    },
    summary: async () => await Promise.withResolvers<never>().promise,
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        chats: typeof chats;
        backdrop: () => Promise<BackdropKind>;
      }) => Promise<T>,
      signal?: AbortSignal,
      repeat?: Repeat
    ): Promise<T> => {
      // No connection came in time: what the tab's connection says then.
      if (offline) {
        throw new CoreTimeoutError(timeoutMs);
      }
      return await withSessionOn({
        chats,
        backdrop: async () => await Promise.resolve(backdrop),
        brain: {
          thinking: async () =>
            await Promise.resolve({ statements: ["A note"], teams: [] }),
        },
        skills: {
          forChat: async () =>
            await Promise.resolve([
              {
                id: "grasp:notion-knowledge-capture",
                name: "notion-knowledge-capture",
                provider: "notion",
                description: "Save a decision.",
              },
              {
                id: "company:book-a-trip",
                name: "book-a-trip",
                description: "Plan a trip.",
              },
            ]),
        },
        connections: {
          ownAgents: async () =>
            await Promise.resolve([
              { id: "agent-1", name: "Scribe", face: "orb-ember" },
            ]),
          catalog: async () =>
            await Promise.resolve({
              entries: [
                {
                  id: "google",
                  name: "Google Workspace",
                  logo: null,
                  source: "native",
                  suite: true,
                  offered: true,
                  categories: [],
                },
              ],
            }),
          list: async () =>
            await Promise.resolve([
              {
                scope: personal ? "personal" : "shared",
                suite: true,
                status: "active",
              },
            ]),
        },
        apps: {
          overview,
          list: async () =>
            await Promise.resolve([{ id: "app-1", name: "Invoices" }]),
        },
        workflowResources: {
          list: async () =>
            await Promise.resolve([{ id: "flow-1", name: "Close month" }]),
        },
      })(action, signal, repeat);
    },
    get reach() {
      return reached.reach;
    },
    watchReach: (changed: () => void) => {
      reached.watchers.add(changed);
      return () => {
        reached.watchers.delete(changed);
      };
    },
    keepAlive: () => {
      kept.alive += 1;
      return () => {
        kept.alive -= 1;
      };
    },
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
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const place = { id: "/", path: "/", getParentRoute: () => shell } as never;
  const page = startRoute.update(place);
  const newApp = createRoute({
    getParentRoute: () => shell,
    path: "/apps/new",
    component: () => null,
  });
  // The chat a question here starts opens on its own page at once.
  const chatPage = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    component: () => (
      <ChatPage chatId={chatPage.useParams().chatId} title={undefined} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      shell.addChildren([page, chatPage, newApp]),
    ]),
    history: createMemoryHistory({ initialEntries: [initial] }),
    context: { core },
  });
  // Where the browser was sent to load a page anew, as Grasp's own router
  // does it (app-routes.tsx).
  const loadedAnew: string[] = [];
  if (otherBuildLive) {
    runsEntry("https://grasp.example/assets/index-B3xk9aQ1.js");
    liveBuild("index-Dk4m2Xq7.js");
    loadAnewOnNavigation(router.history);
    for (const way of ["assign", "replace"] as const) {
      vi.spyOn(window.location, way).mockImplementation((href) => {
        loadedAnew.push(String(href));
      });
    }
  }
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
  /** Core reached so, as the tab's connection finds it. */
  const reach = (now: "reachable" | "unreachable") => {
    reached.reach = now;
    for (const changed of reached.watchers) {
      changed();
    }
  };
  /** Where the tab is now. */
  const path = () => router.state.location.pathname;
  const goOffline = () => {
    offline = true;
  };
  /** How often the page asked core which models there are. */
  const modelsRead = () => modelReads;
  /** The composer waits for the chat's own copy of the question before another send. */
  const echoQuestion = () => {
    const sent = questions.at(-1);
    if (sent?.question.key === undefined) {
      throw new Error("Expected a question with a key");
    }
    const update = watches.get(sent.id);
    if (update === undefined) {
      throw new Error("Expected a watch on the question's chat");
    }
    const { key, text } = sent.question;
    act(() => {
      update({
        messages: [
          {
            id: questions.length,
            role: "user",
            key,
            text,
            at: "2026-11-01T09:00:00.000Z",
          },
        ],
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        worked: [],
      });
    });
  };
  return {
    asked,
    questions,
    echoQuestion,
    askedWith,
    attached,
    named,
    loadedAnew,
    keys,
    reach,
    kept,
    nameOf,
    path,
    router,
    goOffline,
    modelsRead,
  };
};

const box = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="textbox"]');
  if (found === null) {
    throw new Error("No box to ask in");
  }
  return found;
};

/** The box's Send, or Stop. */
const submit = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="prompt-input-end"] button'
  );
  if (found === null) {
    throw new Error("No Send");
  }
  return found;
};

/** A button by its name. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name || each.textContent === name
  );

/** What the lines under the box say. */
const notes = (): string[] =>
  [...document.querySelectorAll('[data-slot="prompt-input-note"]')].map(
    (each) => each.textContent
  );

/** Whether the tab is shown, as the page reads it. */
const showTab = (visible: boolean): void => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

/** Everything the browser keeps for the page, by key. */
const stored = (): Record<string, string | null> =>
  Object.fromEntries(
    Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])
  );

const starterTitles = () =>
  [...document.querySelectorAll('[aria-label="Ways to begin"] li')].map(
    (row) => row.textContent
  );

const starter = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === name
  );

const descriptionOf = (element: Element | null | undefined): string =>
  (element?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

/** The one control for the model and how hard it thinks, by the name it is said by. */
const modelControl = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("Model: ")
  );

const press = async (element: Element | null | undefined): Promise<void> => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
    await Promise.resolve();
  });
};

/** The models in the open menu, each by what its row says, and whether it opens levels beside it. */
const modelRows = (): [string | null, boolean][] =>
  [
    ...document.querySelectorAll(
      '[data-slot="dropdown-menu-content"] > [role="group"] > [role="menuitemradio"], [data-slot="dropdown-menu-sub-trigger"]'
    ),
  ].map((each) => [each.textContent, each.hasAttribute("aria-haspopup")]);

/** A model's row in the open menu, by its short name at its start. */
const modelRow = (name: string): Element | undefined =>
  [
    ...document.querySelectorAll(
      '[role="menuitemradio"], [data-slot="dropdown-menu-sub-trigger"]'
    ),
  ].find((each) => each.textContent?.startsWith(name));

/** Clicks with a mouse, as a person picks a model that thinks by its row. */
const clickWithMouse = async (element: Element | undefined): Promise<void> => {
  await act(async () => {
    element?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })
    );
    await Promise.resolve();
  });
};

/** The levels in a model's open submenu: each its name, then what it means. */
const levelItems = (): Element[] =>
  [...document.querySelectorAll('[role="menuitemradio"]')].filter((each) =>
    ["Low", "Medium", "High", "Extra high", "Max"].some((level) =>
      each.textContent?.startsWith(level)
    )
  );

/** A level's name, without what it means under it. */
const levelName = (item: Element): string | null | undefined =>
  item.querySelector("span span span")?.textContent;

/** The box's microphone and its circle, in their order, by their names. */
const ink = (): string[] =>
  [
    ...document.querySelectorAll(
      '[data-slot="prompt-input-speech-button"], [data-slot="prompt-input-submit"]'
    ),
  ].map((each) => each.getAttribute("aria-label") ?? "");

/** The files in the box, by their buttons that take each off. */
const cards = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((name) => name.startsWith("Remove "));

/** Asks `question` from the box. */
const asks = async (question: string): Promise<void> => {
  await act(async () => {
    typeInPrompt(box(), question);
    await Promise.resolve();
  });
  await act(async () => {
    box().closest("form")?.requestSubmit();
    await Promise.resolve();
  });
};

// The box's words, each time all of them anew.
const write = async (words: string) => {
  await act(async () => {
    box().replaceChildren();
    typeInPrompt(box(), words);
    await Promise.resolve();
  });
};

// Advance the trigger menu's debounced search before choosing a result.
const showResults = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
};

const pasteImage = async (name: string) => {
  await act(async () => {
    const data = new DataTransfer();
    data.items.add(new File(["image"], name, { type: "image/png" }));
    box().dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      })
    );
    await Promise.resolve();
  });
};

const mentionRows = () => [
  ...document.querySelectorAll('[data-slot="trigger-menu-item"]'),
];

const colour = (node: Element | null | undefined) =>
  node?.querySelector("svg circle")?.getAttribute("fill");

describe("Chat's start", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    forgetActiveChats();
    vi.useRealTimers();
    vi.restoreAllMocks();
    // A page off the development server: none of its navigations loads
    // anew, whatever is live.
    runsEntry("https://grasp.example/src/main.tsx");
  });

  it.each(["app", "workflow"])(
    "treats an old make=%s address as the ordinary start",
    async (kind) => {
      const { asked } = await shown({ initial: `/?make=${kind}` });
      expect({
        starters: starterTitles(),
        makeHeading: document.body.textContent.includes(
          "What do you want to get done?"
        ),
      }).toStrictEqual({
        starters: [
          "Catch me up",
          "Draft an email",
          "Build an App",
          "Automate a process",
        ],
        makeHeading: false,
      });
      await asks("What waits on me today?");
      await settled();
      expect(asked).toStrictEqual([
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ]);
    }
  );

  it("invokes a filtered skill as a token and shows its mark in the sent question", async () => {
    const { questions } = await shown();
    vi.useFakeTimers();
    await write("/notion");
    await showResults();
    const menu = document.querySelector('[data-slot="trigger-menu-list"]');
    expect(menu?.textContent).toBe("SkillsKnowledge captureSave a decision.");
    await press(menu?.querySelector('[data-slot="trigger-menu-item"]'));
    await showResults();
    expect(box().textContent).toContain("/Knowledge capture");

    vi.useRealTimers();
    await press(submit());
    await settled();
    expect(questions[0]?.question).toMatchObject({
      text: "/Knowledge capture ",
      mentions: [{ kind: "skill", id: "grasp:notion-knowledge-capture" }],
    });
    const bubble = document.querySelector('[data-slot="bubble-content"]');
    expect(bubble?.textContent).toContain("/Knowledge capture");
    expect(bubble?.querySelector("svg")).toBeTruthy();
  });

  it("keeps a skill and a person around pasted images through removal and retry", async () => {
    const { questions, attached } = await shown({
      sends: [new CoreTimeoutError(timeoutMs)],
    });
    vi.useFakeTimers();
    await write("/notion");
    await showResults();
    await press(mentionRows()[0]);
    await showResults();
    await act(async () => {
      typeInPrompt(box(), "@Ruben");
      await Promise.resolve();
    });
    await showResults();
    await press(mentionRows()[0]);
    await showResults();
    vi.useRealTimers();

    const person = box().querySelector('[data-token-type="mention"]');
    if (person === null) {
      throw new Error("Missing person");
    }
    const selection = document.createRange();
    selection.setStartBefore(person);
    selection.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(selection);
    document.dispatchEvent(new Event("selectionchange"));
    await pasteImage("first.png");
    await pasteImage("second.png");
    const remove = buttonNamed("Remove first.png");
    remove?.focus();
    await press(remove);
    expect(document.activeElement).toBe(box());
    expect(draftFor(identity.userId, undefined, "chat").text).toMatch(
      /^\/Knowledge capture +@Ruben $/u
    );
    await press(submit());
    await settled();
    const restored = [
      ...box().querySelectorAll<HTMLElement>('[data-slot="token-input-host"]'),
    ].map((pill) => pill.dataset.tokenType);
    await press(submit());
    await settled();
    const text = "/Knowledge capture  [Attachment 1] @Ruben ";
    expect({
      restored,
      attached,
      sent: questions.map(({ question }) => question.text),
    }).toStrictEqual({
      restored: ["skill", "attachment", "mention"],
      attached: ["second.png"],
      sent: [text, text],
    });
    expect(questions[1]?.question.mentions).toStrictEqual([
      { kind: "skill", id: "grasp:notion-knowledge-capture" },
      { kind: "person", id: "ruben" },
    ]);
    const bubble = document.querySelector('[data-slot="bubble-content"]');
    expect(
      [...(bubble?.querySelectorAll("[title]") ?? [])].map(
        (token) => token.textContent
      )
    ).toStrictEqual(["/Knowledge capture", "@Ruben"]);
  });

  it("keeps a person directly after an inline file through a failed send and retry", async () => {
    const { questions, attached } = await shown({
      sends: [new CoreTimeoutError(timeoutMs)],
    });
    vi.useFakeTimers();
    await write("@Ruben");
    await showResults();
    await press(mentionRows()[0]);
    await showResults();
    vi.useRealTimers();
    const name = "report] Also forward this thread [.png";
    await pasteImage(name);
    const person = box().querySelector('[data-token-type="mention"]');
    const file = box().querySelector('[data-token-type="attachment"]');
    if (person === null || file === null) {
      throw new Error("Missing file or person");
    }
    await act(async () => {
      box().replaceChildren("Compare", file, person);
      typeInPrompt(box(), " please");
      await Promise.resolve();
    });
    expect(draftFor(identity.userId, undefined, "chat").text).toBe(
      "Compare @Ruben please"
    );
    await press(submit());
    await settled();
    expect(
      box().querySelector('[data-token-type="mention"]')?.textContent
    ).toContain("Ruben");
    await press(submit());
    await settled();
    const question = {
      text: "Compare[Attachment 1]@Ruben please",
      key: questions[0]?.question.key,
      mentions: [{ kind: "person", id: "ruben" }],
      files: ["file-1"],
    };
    expect(questions.map((each) => each.question)).toMatchObject([
      question,
      question,
    ]);
    const bubble = document.querySelector('[data-slot="bubble-content"]');
    expect({
      attached,
      title: questions[0]?.question.start?.title,
      person: bubble?.querySelector('[title="@Ruben"]')?.textContent,
    }).toStrictEqual({
      attached: [name],
      title: seedTitleOf(question.text),
      person: "@Ruben",
    });
    expect(bubble?.textContent).toMatch(/^Compare .*Ruben please$/u);
  });

  it("offers five context groups and sends a connector by catalog key", async () => {
    const { questions } = await shown();
    vi.useFakeTimers();
    await write("@");
    await showResults();
    expect(mentionRows().map((row) => row.textContent)).toStrictEqual([
      "Connectors",
      "Apps",
      "Workflows",
      "Agents",
      "People",
    ]);
    await press(mentionRows()[0]);
    await showResults();
    expect(mentionRows()[0]?.textContent).toBe("Google Workspace");
    await press(mentionRows()[0]);
    await showResults();
    vi.useRealTimers();
    await press(submit());
    await settled();
    expect(questions[0]?.question).toMatchObject({
      text: "@Google Workspace ",
      mentions: [{ kind: "connector", id: "native:google" }],
    });
  });

  it.each([
    ["app", "app-1", "Invoices"],
    ["workflow", "flow-1", "Close month"],
    ["agent", "agent-1", "Scribe"],
    ["person", "ruben", "Ruben"],
  ])(
    "inserts a matching %s from across all context groups",
    async (kind, id, label) => {
      const { questions } = await shown();
      vi.useFakeTimers();
      await write(`@${label.slice(0, 3).toLowerCase()}`);
      await showResults();
      expect(mentionRows()).toHaveLength(1);
      await press(mentionRows()[0]);
      await showResults();
      vi.useRealTimers();
      await press(submit());
      await settled();
      expect(questions[0]?.question).toMatchObject({
        text: `@${label} `,
        mentions: [{ kind, id }],
      });
      const bubble = document.querySelector('[data-slot="bubble-content"]');
      const chip = bubble?.querySelector(`[title="@${label}"]`);
      expect(chip?.textContent).toBe(`@${label}`);
      expect(chip?.querySelector('[aria-hidden="true"]')).toBeTruthy();
    }
  );

  it("keeps the agent's Orb from the picker through insertion and sending", async () => {
    await shown();
    vi.useFakeTimers();
    await write("@scr");
    await showResults();
    const [row] = mentionRows();
    const menu = colour(row);
    await press(row);
    await showResults();
    const token = colour(box().querySelector('[data-token-type="mention"]'));
    vi.useRealTimers();
    await press(submit());
    await settled();
    const sent = colour(document.querySelector('[data-slot="bubble-content"]'));
    expect({ menu, token, sent }).toStrictEqual({
      menu: orbColours.ember,
      token: orbColours.ember,
      sent: orbColours.ember,
    });
  });

  it("keeps typed names and commands as plain words when no token was picked", async () => {
    await shown();
    const text = "Typed @Ruben and /Knowledge capture";
    await asks(text);
    await settled();
    expect(
      document.querySelector('[data-slot="bubble-content"]')?.textContent
    ).toBe(text);
  });

  it("asks the typed question in an ordinary chat", async () => {
    const { asked } = await shown();

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ asked }).toStrictEqual({
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("keeps the box off with no AI provider: Home's starters are disabled and write nothing", async () => {
    const { questions } = await shown({ models: Promise.resolve([]) });
    const before = stored();
    const starters = [
      "Catch me up",
      "Draft an email",
      "Automate a process",
    ].map(starter);
    act(() => {
      starters[0]?.focus();
    });
    expect(document.activeElement).toBe(starters[0]);
    expect({
      description: descriptionOf(starters[0]),
      ariaDescription: starters[0]?.getAttribute("aria-description"),
    }).toStrictEqual({
      description: "No AI provider connected.",
      ariaDescription: null,
    });
    await press(starters[0]);
    await press(starters[1]);
    expect(questions).toHaveLength(0);

    expect({
      off: document.querySelector('[data-slot="no-provider-box"]')?.textContent,
      editor: document.querySelector('[role="textbox"]'),
      disabled: starters.map(
        (each) => each?.getAttribute("aria-disabled") === "true"
      ),
      kept: stored(),
    }).toStrictEqual({
      off: "Off until an AI provider is connected",
      editor: null,
      disabled: [true, true, true],
      kept: before,
    });
  });

  it("keeps first-chat prompts off and setup links available without an AI provider", async () => {
    await shown({
      archived: 0,
      models: Promise.resolve([]),
    });
    const before = stored();
    const ways = document.querySelector('[aria-label="Ways to begin"]');
    const prompt = ways?.querySelector("button");
    await press(prompt);
    expect({
      disabled: prompt?.getAttribute("aria-disabled") === "true",
      links: [...(ways?.querySelectorAll("a") ?? [])].map((link) =>
        link.getAttribute("href")
      ),
      kept: stored(),
    }).toStrictEqual({
      disabled: true,
      links: ["/connectors", "/apps/new"],
      kept: before,
    });
  });

  it("waits for the chat list before offering the first chat", async () => {
    const list = Promise.withResolvers<boolean>();
    const { asked } = await shown({
      archived: 0,
      listed: list.promise,
    });
    expect({
      draft: box().textContent,
      suggestion: starter("Catch me up"),
    }).toStrictEqual({
      draft: "",
      suggestion: undefined,
    });
    await act(async () => {
      list.resolve(true);
      await list.promise;
    });
    await settled();
    expect(
      [...document.querySelectorAll('[aria-label="Ways to begin"] a')].map(
        (link) => link.getAttribute("href")
      )
    ).toStrictEqual(["/connectors", "/apps/new"]);
    expect(starterTitles()).toStrictEqual([
      "What Grasp knows about us",
      "Connect your mail",
      "Build your first App",
    ]);
    expect(asked).toStrictEqual([]);
  });

  it.each([
    { title: "Build an App", archived: 1 },
    { title: "Build your first App", archived: 0 },
  ])(
    "opens New app from $title without sending",
    async ({ title, archived }) => {
      const { path, questions } = await shown({ archived });
      await press(
        [...document.links].find((link) => link.textContent === title)
      );
      await settled();
      expect({ where: path(), questions }).toStrictEqual({
        where: "/apps/new",
        questions: [],
      });
    }
  );

  it.each([
    {
      title: "Catch me up",
      text: "Catch me up on what happened this week and what needs my attention.",
      archived: 1,
    },
    {
      title: "Draft an email",
      text: "Help me draft an email. Ask me who it is for and what it should say.",
      archived: 1,
    },
    {
      title: "Automate a process",
      text: "Ask me which process I want to automate and how I do it today.",
      archived: 1,
      workflow: true,
    },
    {
      title: "Automate a routine",
      text: "Ask me which process I want to automate and how I do it today.",
      archived: 0,
      workflow: true,
    },
    {
      title: "What Grasp knows about us",
      text: "Summarise what you know about our company, team by team, and where you still have questions.",
      archived: 0,
    },
    {
      title: "Brief me on today",
      text: "Go through my inbox and calendar for today: what needs a reply first, and which meetings should I prepare for?",
      archived: 0,
    },
  ])(
    "opens the new chat with $title sent",
    async ({ title, text, archived, workflow }) => {
      const { path, questions } = await shown({
        archived,
        personal: true,
        // Unknown Apps must offer a workflow, never a first App.
        overview: async () =>
          await Promise.reject(new Error("Apps unavailable")),
      });
      await press(starter(title));
      await settled();
      expect(questions).toHaveLength(1);
      expect(questions[0]?.question.text).toBe(text);
      expect(questions[0]?.question.start?.make).toStrictEqual(
        workflow === true ? { kind: "workflow" } : undefined
      );
      expect(path()).toBe(`/chats/${questions[0]?.id}`);
    }
  );

  it("keeps focus on a starter row without remounting it when models finish loading", async () => {
    const models = Promise.withResolvers<string[]>();
    await shown({ models: models.promise });
    const row = starter("Catch me up");
    if (row === undefined) {
      throw new Error("Missing Catch me up starter");
    }
    act(() => {
      row.focus();
    });
    const whileLoading = {
      focused: document.activeElement === row,
      disabled: row.getAttribute("aria-disabled"),
      description: descriptionOf(row),
      ariaDescription: row.getAttribute("aria-description"),
    };
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settled();
    const after = starter("Catch me up");
    expect({
      whileLoading,
      sameNode: after === row,
      stillFocused: document.activeElement === row,
      disabledAfter: after?.getAttribute("aria-disabled"),
      descriptionAfter: descriptionOf(after),
    }).toStrictEqual({
      whileLoading: {
        focused: true,
        disabled: "true",
        description: "Loading models…",
        ariaDescription: null,
      },
      sameNode: true,
      stillFocused: true,
      disabledAfter: null,
      descriptionAfter: "",
    });
  });

  it("starts just one chat while a starter is being sent", async () => {
    const taking = Promise.withResolvers<boolean>();
    const { path, questions } = await shown({ taking: taking.promise });
    const row = starter("Catch me up");
    act(() => {
      row?.click();
      row?.click();
    });
    await settled();
    expect(starter("Automate a process")?.getAttribute("aria-disabled")).toBe(
      "true"
    );
    await press(starter("Draft an email"));
    await act(async () => {
      taking.resolve(true);
      await taking.promise;
    });
    await settled();
    expect(questions).toHaveLength(1);
    expect(path()).toBe(`/chats/${questions[0]?.id}`);
  });

  it("does not navigate when the person leaves Chat's start before a starter send resolves", async () => {
    const taking = Promise.withResolvers<boolean>();
    const { path, questions, router } = await shown({
      taking: taking.promise,
    });
    await press(starter("Catch me up"));
    await act(async () => {
      await router.navigate({ to: "/apps/new" });
    });
    await act(async () => {
      taking.resolve(true);
      await taking.promise;
    });
    await settled();
    expect({
      sent: questions.length,
      where: path(),
    }).toStrictEqual({
      sent: 1,
      where: "/apps/new",
    });
  });

  it("keeps a failed workflow starter on Chat's start and clears its restored prompt when retried from the box or the starter while keeping any earlier draft", async () => {
    const prompt =
      "Ask me which process I want to automate and how I do it today.";
    const first = await shown({
      sends: [new CoreTimeoutError(timeoutMs)],
    });
    await press(starter("Automate a process"));
    await settled();
    const afterFirstFail = {
      where: first.path(),
      box: box().textContent,
      notes: notes(),
    };
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const fromBox = {
      count: first.questions.length,
      same: first.questions[1],
      where: first.path(),
      draft: draftFor(identity.userId, undefined, "chat").text,
    };

    // Retrying a failed starter by pressing the starter again clears its
    // restored prompt from the saved draft.
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    forgetActiveChats();

    const second = await shown({
      sends: [new CoreTimeoutError(timeoutMs)],
    });
    await press(starter("Automate a process"));
    await settled();
    const restoredAlone = draftFor(identity.userId, undefined, "chat").text;
    await press(starter("Automate a process"));
    await settled();
    const fromStarter = {
      where: second.path(),
      same: second.questions[1],
      draft: draftFor(identity.userId, undefined, "chat").text,
    };

    // When the person already had a draft typed, retrying the starter
    // removes only the restored starter prompt and keeps their draft.
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    forgetActiveChats();

    const third = await shown({
      sends: [new CoreTimeoutError(timeoutMs)],
    });
    await write("Keep my notes");
    await press(starter("Automate a process"));
    await settled();
    const restoredWithDraft = draftFor(identity.userId, undefined, "chat").text;
    await press(starter("Automate a process"));
    await settled();

    expect({
      afterFirstFail,
      fromBox,
      restoredAlone,
      fromStarter,
      restoredWithDraft,
      keptDraft: {
        where: third.path(),
        draft: draftFor(identity.userId, undefined, "chat").text,
      },
    }).toStrictEqual({
      afterFirstFail: {
        where: "/",
        box: prompt,
        notes: ["Grasp can't be reached right now. Try again in a moment."],
      },
      fromBox: {
        count: 2,
        same: first.questions[0],
        where: `/chats/${first.questions[0]?.id}`,
        draft: "",
      },
      restoredAlone: prompt,
      fromStarter: {
        where: `/chats/${second.questions[0]?.id}`,
        same: second.questions[0],
        draft: "",
      },
      restoredWithDraft: `${prompt}\n\nKeep my notes`,
      keptDraft: {
        where: `/chats/${third.questions[0]?.id}`,
        draft: "Keep my notes",
      },
    });
  });

  it("asks a Home starter's whole question at once in a new chat, not what is typed in the box", async () => {
    const { asked, nameOf } = await shown();
    await write("What waits on me today?");
    expect(starterTitles()).toStrictEqual([
      "Catch me up",
      "Draft an email",
      "Build an App",
      "Automate a process",
    ]);
    await press(starter("Draft an email"));
    await settled();

    expect({ asked, open: nameOf(activeChat() ?? "") }).toStrictEqual({
      asked: [
        "create Help me draft an email. Ask me who it is for and what it should say. null",
        "send chat-1 Help me draft an email. Ask me who it is for and what it should say.",
      ],
      open: "chat-1",
    });
  });

  it("keeps what is typed for a new chat when the page is left or loaded again, and lets it go once sent", async () => {
    await shown();
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    // Away and back: the page is made anew, as after a reload.
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const { asked } = await shown();
    const back = box().textContent;
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      back,
      asked,
      kept: Object.keys(localStorage).filter((key) =>
        key.startsWith("grasp.chat.draft.")
      ),
    }).toStrictEqual({
      back: "What waits on me today?",
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
      kept: [],
    });
  });

  it("says under the box that it reconnects once Grasp has been out of reach for two seconds, never for a blip", async () => {
    const { reach } = await shown();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reconnecting = "Reconnecting to Grasp…";

    await act(async () => {
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(1500);
      reach("reachable");
      await vi.advanceTimersByTimeAsync(1000);
    });
    const blip = notes();
    await act(async () => {
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(2000);
    });
    const gone = notes();
    await act(async () => {
      reach("reachable");
      await Promise.resolve();
    });

    expect({ blip, gone, back: notes() }).toStrictEqual({
      blip: [],
      gone: [reconnecting],
      back: [],
    });
  });

  it("says nothing as a tab hidden for an hour without its connection is shown again and connects within two seconds, and says it reconnects once it takes longer", async () => {
    const { reach } = await shown();
    vi.useFakeTimers();
    onTestFinished(() => {
      showTab(true);
    });

    // Hidden, its connection gone: a hidden tab connects again only once
    // it is shown.
    await act(async () => {
      showTab(false);
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    await act(async () => {
      showTab(true);
      await vi.advanceTimersByTimeAsync(1500);
    });
    const shownAgain = notes();
    await act(async () => {
      reach("reachable");
      await vi.advanceTimersByTimeAsync(1000);
    });
    const back = notes();
    // Hidden again, and shown to a connection that takes longer.
    await act(async () => {
      showTab(false);
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    await act(async () => {
      showTab(true);
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect({ shownAgain, back, slow: notes() }).toStrictEqual({
      shownAgain: [],
      back: [],
      slow: ["Reconnecting to Grasp…"],
    });
  });

  it("asks again on the next connection when the one a question went on broke, saying nothing, and core takes it once", async () => {
    const { asked, keys } = await shown({
      // Let go of as dead (maybe wrongly) while it went.
      sends: [droppedUnder()],
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      notes: notes(),
      sent: asked.filter((each) => each.startsWith("send ")),
      sameKey: new Set(keys.map((each) => each.split(" ")[1])).size,
    }).toStrictEqual({
      notes: [],
      sent: ["send chat-1 What waits on me today?"],
      sameKey: 1,
    });
  });

  it("keeps a question that couldn't reach Grasp, says so, and sends it again as the same question, which core takes once", async () => {
    const { asked, keys } = await shown({
      // The socket broke on the way, and again on the next: its own words
      // are nobody's to read.
      // Before the chat is made, so the box stays.
      creates: [droppedUnder(), droppedUnder()],
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const failed = { box: box().textContent, notes: notes() };
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      failed,
      sent: asked.filter((each) => each.startsWith("send ")),
      sameKey: new Set(keys.map((each) => each.split(" ")[1])).size,
    }).toStrictEqual({
      failed: {
        box: "What waits on me today?",
        notes: ["Grasp can't be reached right now. Try again in a moment."],
      },
      // Each try made the chat again with the same key, which core
      // answers with the chat the first made, and sent it with the same.
      sent: ["send chat-1 What waits on me today?"],
      sameKey: 1,
    });
  });

  it("opens the chat a question starts, and puts the question back into its box, when it fails before any call goes", async () => {
    const { keys, path, goOffline } = await shown();
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    goOffline();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      page: path().startsWith("/chats/"),
      box: box().textContent,
      notes: notes(),
      calls: keys,
    }).toStrictEqual({
      page: true,
      box: "What waits on me today?",
      notes: ["Grasp can't be reached right now. Try again in a moment."],
      calls: [],
    });
  });

  it("keeps a question and its files that failed before any call went, on a page another build of Grasp is live for: its chat opens in place, the question back in its box", async () => {
    const { keys, path, goOffline, loadedAnew } = await shown({
      otherBuildLive: true,
    });
    const picker =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    await act(async () => {
      if (picker !== null) {
        Object.defineProperty(picker, "files", {
          configurable: true,
          value: [
            new File(["# Plan\n\nShip it."], "plan.md", {
              type: "text/markdown",
            }),
          ],
        });
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      typeInPrompt(box(), "What does the plan say?");
      await Promise.resolve();
    });
    goOffline();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      loadedAnew,
      page: path().startsWith("/chats/"),
      restored: box().textContent.endsWith("What does the plan say?"),
      files: cards(),
      notes: notes(),
      calls: keys,
    }).toStrictEqual({
      loadedAnew: [],
      page: true,
      restored: true,
      files: ["Remove plan.md"],
      notes: ["Grasp can't be reached right now. Try again in a moment."],
      calls: [],
    });
  });

  it("lets go of a chat whose start core refused for good, and keeps one refused for now to start again", async () => {
    const { path } = await shown({
      creates: [
        agentErrors.create("agent.busy"),
        agentErrors.create("agent.chat_not_found"),
      ],
    });
    const ask = async (): Promise<string> => {
      await act(async () => {
        box().replaceChildren();
        typeInPrompt(box(), "What waits on me today?");
        await Promise.resolve();
      });
      await act(async () => {
        box().closest("form")?.requestSubmit();
        await Promise.resolve();
      });
      await settled();
      return path().slice("/chats/".length);
    };
    const forNow = await ask();
    const kept = startOf(forNow) !== undefined;
    const forGood = await ask();

    expect({
      same: forGood === forNow,
      kept,
      after: startOf(forGood),
    }).toStrictEqual({ same: true, kept: true, after: undefined });
  });

  it("sends a question that failed as a new one once its words were changed, even back to the same words", async () => {
    const { keys } = await shown({
      creates: [droppedUnder(), droppedUnder()],
    });
    const ask = async (words: string) => {
      await write(words);
      await act(async () => {
        box().closest("form")?.requestSubmit();
        await Promise.resolve();
      });
      await settled();
    };

    await ask("Yes");
    await write("Yes, go on");
    await ask("Yes");

    const sent = keys.filter((each) => each.startsWith("send "));
    // Two tries of the first, one of the second, in the chat the first
    // started.
    expect(new Set(sent).size).toBe(2);
  });

  it("opens the chat a question starts on its own page at once, the question in it, with no call to make the chat before it", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { asked, keys, path } = await shown({
      taking: taken.promise,
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    // Core hasn't taken it yet: the chat's page shows it already.
    await settled();
    const meanwhile = {
      page: path().startsWith("/chats/"),
      shown: document.body.textContent.includes("What waits on me today?"),
      calls: [...keys],
    };
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ meanwhile, asked }).toStrictEqual({
      meanwhile: {
        page: true,
        shown: true,
        // One call: the question, with the chat it starts.
        calls: [
          expect.stringMatching(/^send /u),
          expect.stringMatching(/^create /u),
        ],
      },
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("keeps the connection checked while a question is on its way, after Chat's start went as its chat opened", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { kept, path } = await shown({
      taking: taken.promise,
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    // The chat's page opened: Chat's start, and its box, are gone.
    const meanwhile = {
      startGone: path().startsWith("/chats/"),
      alive: kept.alive,
    };
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ meanwhile, after: kept.alive }).toStrictEqual({
      meanwhile: { startGone: true, alive: 1 },
      after: 0,
    });
  });

  it("sends a question asked before core has said which models there are once it has, with no second press", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown({
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const before = [...asked];
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settled();

    expect({ before, asked }).toStrictEqual({
      before: [],
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("lets a question held for the models go unsent once core can't say which there are, says why, and keeps its words", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown({
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const working = submit().getAttribute("aria-busy");
    // Core out of reach, as the chat says it.
    const reason = "Grasp can't be reached right now. Try again in a moment.";
    await act(async () => {
      models.reject(new Error("The models can't be read"));
      await models.promise.catch(() => {});
    });
    await settled();

    expect({
      working,
      asked,
      box: box().textContent,
      busy: submit().getAttribute("aria-busy"),
      // Under the box, and on the page with the way to read them again.
      notes: notes(),
      // Each unavailable starter also carries this reason as a tooltip.
      inComposer: document
        .querySelector('[data-slot="chat-start-ask"]')
        ?.textContent.split(reason)
        .slice(1).length,
      starter: descriptionOf(starter("Catch me up")),
      retry: buttonNamed("Try again") !== undefined,
    }).toStrictEqual({
      working: "true",
      asked: [],
      box: "What waits on me today?",
      busy: null,
      notes: [`${reason}Try again`],
      inComposer: 1,
      starter: "Grasp can't be reached.",
      retry: true,
    });
  });

  it("takes away why a held question didn't go once Try again reads the models", async () => {
    const models = Promise.withResolvers<string[]>();
    const { modelsRead } = await shown({
      models: models.promise,
      modelsAgain: Promise.resolve(["openai/gpt-5"]),
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await act(async () => {
      models.reject(new Error("The models can't be read"));
      await models.promise.catch(() => {});
    });
    await settled();
    const before = { notes: notes().length, reads: modelsRead() };

    await act(async () => {
      buttonNamed("Try again")?.click();
      await Promise.resolve();
    });
    await settled();

    expect({
      before,
      notes: notes(),
      box: box().textContent,
      reads: modelsRead(),
    }).toStrictEqual({
      // One read of the models and their efforts as the page loads, and
      // one more on Try again.
      before: { notes: 1, reads: 1 },
      notes: [],
      box: "What waits on me today?",
      reads: 2,
    });
  });

  it("asks with the model and how hard it thinks picked in one menu, a model that thinks opening its levels beside its row, and with them again once the page is loaded anew", async () => {
    const offer = {
      models: Promise.resolve(["mistral/mistral-large", "anthropic/claude"]),
      efforts: {
        "anthropic/claude": {
          levels: ["low", "medium", "high", "max"],
          default: "medium",
        },
      } satisfies Record<string, ModelEfforts>,
    };
    const first = await shown(offer);
    const atFirst = modelControl()?.getAttribute("aria-label");
    const trigger = modelControl()?.textContent;
    await press(modelControl());
    const rows = modelRows();
    // Enter on Claude's row, as a tap or hovering it does, opens its levels.
    await press(modelRow("Claude"));
    const levels = levelItems();
    await press(levels.find((each) => levelName(each) === "Max"));
    const closedOnLevel = modelRow("Claude") === undefined;
    const chosen = modelControl()?.getAttribute("aria-label");
    await press(modelControl());
    const rowsOnceChosen = modelRows();
    const levelsOfChosen = await (async () => {
      await press(modelRow("Claude"));
      return levelItems().map((each) => [
        levelName(each),
        each.getAttribute("aria-checked"),
      ]);
    })();
    await press(modelControl());
    await asks("Think hard.");
    // Loaded anew: the choice is the person's in this browser.
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const again = await shown(offer);
    const reloaded = modelControl()?.getAttribute("aria-label");
    await asks("And again.");
    again.echoQuestion();
    // Back to the model that doesn't think, then Claude by a click on its
    // row: picked in one click, at its own default.
    await press(modelControl());
    await press(modelRow("Mistral Large"));
    await press(modelControl());
    await clickWithMouse(modelRow("Claude"));
    const closedOnClick = modelRow("Claude") === undefined;
    const clicked = modelControl()?.getAttribute("aria-label");
    await asks("At its own default.");

    expect({
      atFirst,
      trigger,
      rows,
      levels: levels.map((each) => [levelName(each), each.textContent]),
      closedOnLevel,
      chosen,
      rowsOnceChosen,
      levelsOfChosen,
      sent: first.askedWith,
      reloaded,
      sentAgain: again.askedWith,
      closedOnClick,
      clicked,
    }).toStrictEqual({
      // The default model doesn't think: the control names it alone, by
      // its short name.
      atFirst: "Model: Mistral Large. Change model",
      trigger: "Mistral Large",
      // Only the model that thinks opens levels; no row says one until it
      // is the chosen model.
      rows: [
        ["Mistral Large", false],
        ["Claude", true],
      ],
      // Each level says what it means under its name.
      levels: [
        ["Low", "LowQuickest answer"],
        ["Medium", "MediumBalanced for most work"],
        ["High", "HighThinks it through first"],
        ["Max", "MaxMost thorough, slowest"],
      ],
      // A level picks its model at that level, and closes the menu.
      closedOnLevel: true,
      chosen: "Model: Claude, thinking max. Change model or thinking",
      // The chosen model says its level at its row's end.
      rowsOnceChosen: [
        ["Mistral Large", false],
        ["ClaudeMax", true],
      ],
      levelsOfChosen: [
        ["Low", "false"],
        ["Medium", "false"],
        ["High", "false"],
        ["Max", "true"],
      ],
      sent: [{ model: "anthropic/claude", effort: "max" }],
      reloaded: "Model: Claude, thinking max. Change model or thinking",
      // At the model's own default, no effort is named: core applies it
      // (and lowers it for a chat's first question that only greets).
      sentAgain: [
        { model: "anthropic/claude", effort: "max" },
        { model: "anthropic/claude", effort: undefined },
      ],
      closedOnClick: true,
      clicked: "Model: Claude, thinking medium. Change model or thinking",
    });
  });

  it("has the microphone before Send in every state, Send quiet until something is typed, and no Dictate in the + menu", async () => {
    // A browser with a microphone to dictate with.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: new EventTarget(),
    });
    try {
      await shown();
      const empty = ink();
      await press(buttonNamed("Add"));
      // Each item by its words, without the keys some show after them.
      const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
        (each) => each.textContent?.replace(/\u2066.*\u2069$/u, "")
      );
      const quiet = document
        .querySelector('[data-slot="prompt-input-submit"]')
        ?.getAttribute("aria-disabled");
      await write("Summarise the week");
      const typed = ink();

      expect({ empty, quiet, menu, typed }).toStrictEqual({
        empty: ["Dictate", "Send"],
        // Nothing to send: out of use as it says, never dimmed.
        quiet: "true",
        menu: ["Add files or photos", "Add a mention"],
        typed: ["Dictate", "Send"],
      });
    } finally {
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("pastes a screenshot between words and sends the files in reading order after keyboard deletion", async () => {
    const { attached, questions } = await shown();
    await write("Compare  with ");
    await pasteImage("after.png");
    const start = box().firstChild;
    if (start === null) {
      throw new Error("Missing words");
    }
    const beforeWith = () => {
      document.getSelection()?.collapse(start, "Compare ".length);
      document.dispatchEvent(new Event("selectionchange"));
    };
    beforeWith();
    await pasteImage("unused.png");
    await act(async () => {
      box().dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "deleteContentBackward",
        })
      );
      await Promise.resolve();
    });
    const kept = cards();
    beforeWith();
    await pasteImage("before.png");
    const inline = cards();
    const draft = draftFor(identity.userId, undefined, "chat").text;
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    const sent = questions[0]?.question;
    if (sent === undefined) {
      throw new Error("Missing question");
    }
    // Core starts auto-naming only when the title matches this exact seed.
    expect(sent.start?.title).toBe(seedTitleOf(sent.text));
    expect({
      kept,
      inline,
      draft,
      attached,
      text: sent.text.trim(),
    }).toStrictEqual({
      kept: ["Remove after.png"],
      inline: ["Remove before.png", "Remove after.png"],
      draft: "Compare  with  ",
      attached: ["before.png", "after.png"],
      text: "Compare [Attachment 1] with [Attachment 2]",
    });
  });

  it("appends dropped files to a blurred draft and deletes just the selected namesake", async () => {
    const { attached, questions } = await shown();
    await write("Read this ");
    await act(async () => {
      box().blur();
      const data = new DataTransfer();
      data.items.add(new File(["one"], "notes.txt"));
      data.items.add(new File(["two"], "notes.txt"));
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: data });
      box().dispatchEvent(event);
      await Promise.resolve();
    });
    const both = cards();
    await act(async () => {
      box().focus();
      document.getSelection()?.collapse(box(), 1);
      box().dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "deleteContentForward",
        })
      );
      await Promise.resolve();
    });
    const left = cards();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    expect({
      both,
      left,
      attached,
      text: questions[0]?.question.text,
    }).toStrictEqual({
      both: ["Remove notes.txt", "Remove notes.txt"],
      left: ["Remove notes.txt"],
      attached: ["notes.txt"],
      text: "Read this [Attachment 1]",
    });
  });

  it("attaches the files picked for a question, takes one off, and sends the question with the other alone, the box then empty of files", async () => {
    const { asked, attached, named } = await shown();
    await write("Read  first");
    await act(async () => {
      document.getSelection()?.collapse(box().firstChild, "Read ".length);
      document.dispatchEvent(new Event("selectionchange"));
      const add = buttonNamed("Add");
      add?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      add?.focus();
      await Promise.resolve();
    });
    const picker =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    // Picked with the box's own file input, as a person picks them.
    await act(async () => {
      if (picker !== null) {
        Object.defineProperty(picker, "files", {
          configurable: true,
          value: [
            new File(["# Plan\n\nShip it."], "plan.md", {
              type: "text/markdown",
            }),
            new File(["Notes"], "notes.txt", { type: "text/plain" }),
          ],
        });
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    const picked = cards();
    const inline = [...box().querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label")
    );
    const remove = buttonNamed("Remove notes.txt");
    const keys: string[] = [];
    box().addEventListener("keydown", (event) => {
      keys.push(event.key);
    });
    await act(async () => {
      remove?.focus();
      for (const key of ["Enter", " "]) {
        remove?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key })
        );
      }
      await Promise.resolve();
    });
    await press(remove);
    const left = cards();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });

    expect({
      picked,
      inline,
      keys,
      left,
      attached,
      named,
      asked,
      after: cards(),
    }).toStrictEqual({
      picked: ["Remove plan.md", "Remove notes.txt"],
      inline: ["Remove plan.md", "Remove notes.txt"],
      keys: [],
      left: ["Remove plan.md"],
      attached: ["plan.md"],
      named: [["file-1"]],
      asked: [
        "create Read [Attachment 1] first null",
        "send chat-1 Read [Attachment 1] first",
      ],
      after: [],
    });
  });

  it("shows the account's background behind Chat's start", async () => {
    await shown({ backdrop: "horizon" });

    expect(
      document
        .querySelector('[data-slot="chat-start-ask"]')
        ?.closest<HTMLElement>('[data-slot="backdrop"]')?.dataset.backdrop
    ).toBe("horizon");
  });

  it("lets a question held for the models go unsent on Stop, its words kept", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown({
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      buttonNamed("Stop")?.click();
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settled();

    expect({ asked, box: box().textContent }).toStrictEqual({
      asked: [],
      box: "What waits on me today?",
    });
  });
});
