import type {
  BrainEntityListed,
  BrainMemoryShown,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import type { ChatListUpdate } from "@grasp-os/shared/chat";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { vi } from "vite-plus/test";

import { PageWithPanel } from "../frame/page-panel.tsx";
import { MemoriesPage } from "./memories-page.tsx";
import {
  memoriesSearch,
  memoriesSearchOf,
  memoriesViewOf,
} from "./memories-view.ts";

// The Memories page as its tests show it: on a faked core's
// `brainMemories`, at an address of its own route as the app's is
// (`_shell.brain.memories.tsx`: an entity in the address opens its
// document), with what a person does to it. Not shipped: only tests
// import it.

const ChatLocation = () => <div>{useLocation().href}</div>;

let pushList: ((update: ChatListUpdate) => void) | undefined;

let root: Root | undefined;
// The page's router, for going back through its addresses.
let shown: { history: { back: () => void } } | undefined;

/** An entity of the shared store, named `name`. */
export const sharedEntity = (
  id: string,
  name: string | null,
  more: Partial<BrainEntityListed> = {}
): BrainEntityListed => ({
  entity: { store: "shared", id },
  kind: "customer",
  name,
  unreadable: false,
  borrowed: false,
  ...more,
});

/** An entity's card on the shelf. */
export const cardOf = (
  entity: BrainEntityListed,
  more: Partial<BrainShelfEntity> = {}
): BrainShelfEntity => ({
  ...entity,
  you: false,
  count: 1,
  preview: [],
  contested: false,
  more: false,
  ...more,
});

/** A memory about `about`, as core shows it. */
export const memoryOf = (
  id: string,
  about: string,
  value: string,
  more: Partial<BrainMemoryShown> = {}
): BrainMemoryShown => ({
  store: "shared",
  id,
  about,
  attribute: "status",
  object: null,
  value,
  type: "fact",
  statement: `${about} is ${value}`,
  quote: value,
  source: { source: { producer: "upload", id: `u-${id}` }, version: 1 },
  yours: false,
  learnedAt: "2026-11-10T09:00:00.000Z",
  endedAt: null,
  confirmed: null,
  contested: false,
  validFrom: null,
  validUntil: null,
  ...more,
});

/** An answer held back until the test lets it go. */
export interface Held<T> {
  promise: Promise<T>;
  release: (value: T) => void;
}

export const held = <T,>(): Held<T> => {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, release: resolve };
};

/** Lets every pending read settle. */
export const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

export const pushChats = async (removed?: string[]): Promise<void> => {
  act(() => {
    const list = { chats: [], archived: 0, searchComplete: true };
    pushList?.(
      removed === undefined
        ? { ...list, kind: "first" }
        : { ...list, kind: "changed", removed }
    );
  });
  await settle();
};

/**
 * Shows the page at `at` on a faked core answering with `api`, for a
 * person in `teams`: by default an empty shelf, nothing disputed, nothing
 * shared, whom they may share with the teams named, and themselves
 * `e-me`.
 */
export const showPage = async (
  api: Readonly<Record<string, unknown>>,
  {
    at = "/brain/memories",
    teams = [],
    decides = false,
    card,
  }: {
    at?: string;
    teams?: { id: string; name: string }[];
    /** Whether the person settles what the company's sources disagree on. */
    decides?: boolean;
    /** The frame's card's width, for a test of what is laid out by it. */
    card?: number;
  } = {}
): Promise<void> => {
  const brainMemories = {
    shelf: async () => await Promise.resolve({ entities: [], next: null }),
    contested: async () => await Promise.resolve({ facts: [], next: null }),
    shared: async () => await Promise.resolve({ memories: [], next: null }),
    shareAudiences: async () => await Promise.resolve({ company: true, teams }),
    repeatedRequest: async () => await Promise.resolve(null),
    ownEntity: async () => await Promise.resolve("e-me"),
    ...api,
  };
  const chats = {
    watchList: async (update: (list: ChatListUpdate) => void) => {
      pushList = update;
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {
          if (pushList === update) {
            pushList = undefined;
          }
        },
      });
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        brainMemories: typeof brainMemories;
        chats: typeof chats;
      }) => Promise<T>
    ): Promise<T> => await action({ brainMemories, chats }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const Shown = () => {
    // The address's pill and entity, as the app's route reads them.
    const search = useSearch({ strict: false });
    const navigate = useNavigate();
    return (
      <MemoriesPage
        onView={(view) => {
          void navigate({
            to: "/brain/memories",
            search: memoriesSearch(view),
          });
        }}
        teams={teams}
        view={memoriesViewOf(memoriesSearchOf(search))}
        viewer={{ role: decides ? "admin" : "user" }}
      />
    );
  };
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/memories",
    validateSearch: memoriesSearchOf,
    component: Shown,
  });
  const chat = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chats/$chatId",
    component: ChatLocation,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, chat]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  if (card !== undefined) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: card, height: 800 })
    );
  }
  shown = router;
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        {/* The frame's card and the page's panel's seat: beside the page
            only as wide as `card` says, else a sheet over it. */}
        <SidebarProvider>
          <PageWithPanel>
            <RouterProvider router={router} />
          </PageWithPanel>
        </SidebarProvider>
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  await settle();
};

/** Goes back to the address before, as the browser's Back does. */
export const goBack = async (): Promise<void> => {
  act(() => {
    shown?.history.back();
  });
  await settle();
};

/** Takes the page down, as each test's end does. */
export const closePage = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  pushList = undefined;
  shown = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
};

/** The buttons whose text starts with `label`. */
export const buttons = (label: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter((each) =>
    each.textContent.startsWith(label)
  );

/** The buttons in the open memory's panel whose text starts with `label`. */
export const panelButtons = (label: string): HTMLButtonElement[] =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="side-panel"] button'
    ),
  ].filter((each) => each.textContent.startsWith(label));

/** Presses `element`, which takes focus as a press gives it. */
export const press = async (
  element: HTMLElement | undefined
): Promise<void> => {
  if (!element) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.focus();
    element.click();
    await Promise.resolve();
  });
  await settle();
};

/** The link whose text starts with `label`: a card, or a link to a document. */
export const link = (label: string): HTMLAnchorElement | undefined =>
  [...document.querySelectorAll("a")].find((each) =>
    each.textContent.startsWith(label)
  );

/** The panel's Close, back to the shelf. */
export const backButton = (): HTMLButtonElement | undefined =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Close"]') ??
  undefined;

/** The open entity's name, as the panel's head says it. */
export const panelTitle = (): HTMLElement | null =>
  document.querySelector('[data-slot="side-panel-header"] h2');

/** The sentence of the memory saying `statement`, which opens its footnote. */
export const sentence = (statement: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>("li > div > button")].find(
    (each) => each.textContent.startsWith(statement)
  );

/** The line of the memory saying `statement`, its footnote with it. */
export const lineOf = (statement: string): HTMLElement | null =>
  sentence(statement)?.closest("li") ?? null;

/** Types `text` into `field`, as typing does. */
export const typeInto = async (
  field: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  text: string
): Promise<void> => {
  if (!field) {
    throw new TypeError("No field to type in");
  }
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Sends the form `field` is in. */
export const submit = async (
  field: Element | null | undefined
): Promise<void> => {
  const form = field?.closest("form");
  if (!form) {
    throw new TypeError("No form");
  }
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

/** The field named `label`. */
export const field = (
  label: string
): HTMLInputElement | HTMLTextAreaElement | null =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`
  );

/** Types `text` into the field named `label` and sends its form. */
export const sendIn = async (label: string, text: string): Promise<void> => {
  await typeInto(field(label), text);
  await submit(field(label));
};
