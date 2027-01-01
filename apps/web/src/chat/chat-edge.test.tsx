// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { AppFrame } from "../frame/app-frame.tsx";
import { useStage } from "../frame/stage.tsx";
import { StudioShell } from "../frame/studio-frame.tsx";
import { HomeCorner } from "../home/home-toolbar.tsx";
import { coreStandIn } from "../testing/test-core.ts";
import {
  closeChat,
  crowdedQuery,
  openChat,
  resetChatLayout,
  useChatLayout,
} from "./chat-layout.ts";
import { useChatPanels } from "./chat-panel.tsx";
import { chatPresence } from "./chat-presence.ts";
import {
  GlobalChatProvider,
  useChatAbout,
  useGlobalChat,
} from "./global-chat.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const matchesQuery = (
  query: string,
  narrow: boolean,
  fineHover: boolean,
  crowded: boolean
): boolean => {
  if (query === crowdedQuery) {
    return crowded || narrow;
  }
  if (query === "(max-width: 767px)") {
    return narrow;
  }
  if (query === "(hover: hover) and (pointer: fine)") {
    return fineHover;
  }
  return false;
};

interface FakeMediaList {
  matches: boolean;
  readonly media: string;
  onchange: MediaQueryList["onchange"];
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
  dispatchEvent: (event: Event) => boolean;
}

const stubMatchMedia = ({
  narrow = false,
  fineHover = true,
  crowded = false,
}: {
  narrow?: boolean;
  fineHover?: boolean;
  /** A window a phone's isn't, with no room for a chat beside a canvas. */
  crowded?: boolean;
} = {}) => {
  const state = { narrow, fineHover };
  const listeners = new Map<string, Set<EventListener>>();
  const lists = new Map<string, FakeMediaList>();

  const listFor = (query: string): FakeMediaList => {
    const existing = lists.get(query);
    if (existing !== undefined) {
      return existing;
    }
    const queryListeners = new Set<EventListener>();
    listeners.set(query, queryListeners);
    const list: FakeMediaList = {
      matches: matchesQuery(query, state.narrow, state.fineHover, crowded),
      media: query,
      onchange: null,
      addEventListener: (type, listener) => {
        if (type === "change") {
          queryListeners.add(listener);
        }
      },
      removeEventListener: (type, listener) => {
        if (type === "change") {
          queryListeners.delete(listener);
        }
      },
      dispatchEvent: (event) => {
        for (const listener of queryListeners) {
          listener(event);
        }
        return true;
      },
    };
    lists.set(query, list);
    return list;
  };

  vi.stubGlobal(
    "matchMedia",
    vi.fn<(query: string) => FakeMediaList>((query) => listFor(query))
  );

  return {
    setViewport: (next: { narrow?: boolean; fineHover?: boolean }) => {
      if (next.narrow !== undefined) {
        state.narrow = next.narrow;
      }
      if (next.fineHover !== undefined) {
        state.fineHover = next.fineHover;
      }
      for (const [query, list] of lists) {
        const updated = matchesQuery(
          query,
          state.narrow,
          state.fineHover,
          crowded
        );
        if (list.matches !== updated) {
          list.matches = updated;
          list.dispatchEvent(new Event("change"));
        }
      }
    },
  };
};

const stubCore = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve(
            new Proxy(
              {},
              {
                get: (_, part) => {
                  if (part === "whoami") {
                    return async () => await Promise.resolve(identity);
                  }
                  if (part === "chats") {
                    return {
                      offered: async () =>
                        await Promise.resolve({ models: [], efforts: {} }),
                      watchList: async () =>
                        await Promise.resolve({
                          release: async () => {
                            await Promise.resolve();
                          },
                          endedBy: async () => await Promise.resolve(null),
                          [Symbol.dispose]: () => {
                            // Nothing to dispose.
                          },
                        }),
                    };
                  }
                  return new Proxy(
                    {},
                    {
                      get: () => async () => {
                        await Promise.resolve();
                        throw new Error("Not in this test");
                      },
                    }
                  );
                },
              }
            )
          ),
      }).api,
    watchPage: () => {
      // No visibility transitions in this test.
    },
  });

const StateProbe = () => {
  const layout = useChatLayout();
  const chat = useGlobalChat();
  return (
    <output
      data-open={String(chat.open)}
      data-placement={layout.placement}
      data-testid="chat-state"
    />
  );
};

/** The page of a workflow or an App, for who builds it. */
const Building = ({ kind }: { kind: "workflow" | "app" }) => {
  useChatAbout({ kind, id: `${kind}-1` }, "Invoices", {
    at: "building",
    handedOver: undefined,
  });
  return <h1>Invoices</h1>;
};

/** The frame with its real panels, and so with the room that a document fills. */
const PanelledFrame = ({ core }: { core: CoreConnection }) => {
  const panels = useChatPanels();
  return (
    <AppFrame core={core} identity={identity} panels={panels}>
      <StateProbe />
      <Outlet />
    </AppFrame>
  );
};

/** A page whose button opens a document over it, and closes it. */
const Reading = () => {
  const stage = useStage();
  const [open, setOpen] = useState<{ close: () => void }>();
  return (
    <button
      data-reading=""
      onClick={() => {
        open?.close();
        const close =
          open === undefined
            ? stage?.cover(() => {
                setOpen(undefined);
              })
            : undefined;
        setOpen(close && { close });
      }}
      type="button"
    >
      Read
    </button>
  );
};

const edgeIsInert = () =>
  Boolean(document.querySelector("[data-chat-edge]")?.closest("[inert]"));

const pressRead = () => {
  act(() => {
    document.querySelector<HTMLElement>("[data-reading]")?.click();
  });
};

/** Presses the chat's key, and says whether the page kept it from the browser. */
const pressChatKey = async (): Promise<boolean> => {
  const event = new KeyboardEvent("keydown", {
    key: "j",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    window.dispatchEvent(event);
    await Promise.resolve();
  });
  return event.defaultPrevented;
};

const renderFrame = async ({
  entry = "/apps",
  narrow = false,
  fineHover = true,
  crowded = false,
  withTune = false,
  panelled = false,
}: {
  crowded?: boolean;
  entry?: string;
  narrow?: boolean;
  fineHover?: boolean;
  withTune?: boolean;
  panelled?: boolean;
} = {}) => {
  const media = stubMatchMedia({ narrow, fineHover, crowded });
  const core = stubCore();
  const rootRoute = createRootRouteWithContext<{ core: CoreConnection }>()({
    component: Outlet,
  });
  const shellRoute = createRoute({
    id: "_shell",
    getParentRoute: () => rootRoute,
    beforeLoad: () => ({ identity }),
    component: () => (
      <I18nProvider i18n={i18n}>
        <GlobalChatProvider>
          {panelled ? (
            <PanelledFrame core={core} />
          ) : (
            <AppFrame core={core} identity={identity}>
              <StateProbe />
              {withTune ? (
                <HomeCorner
                  canLook={undefined}
                  looking={false}
                  onLookAgain={() => {
                    // No-op in test.
                  }}
                  onTune={() => {
                    // No-op in test.
                  }}
                />
              ) : null}
              <Outlet />
            </AppFrame>
          )}
        </GlobalChatProvider>
      </I18nProvider>
    ),
  });
  const appsRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/apps",
    component: () => <h1>Apps</h1>,
  });
  const readingRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/reading",
    component: Reading,
  });
  const builtRoutes = (["workflow", "app"] as const).map((kind) =>
    createRoute({
      getParentRoute: () => shellRoute,
      path: `/${kind}`,
      component: () => <Building kind={kind} />,
    })
  );
  const studioRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/studio",
    component: () => <StudioShell bar="Views">Stage</StudioShell>,
  });
  const fullChatRoute = createRoute({
    getParentRoute: () => shellRoute,
    path: "/",
    staticData: { chat: chatPresence.hidden },
    component: () => <h1>Full-page chat</h1>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      shellRoute.addChildren([
        appsRoute,
        readingRoute,
        studioRoute,
        fullChatRoute,
        ...builtRoutes,
      ]),
    ]),
    context: { core },
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { ...media, router };
};

/** Where the frame says a studio's stage starts, which the chat's edge and the panels' handle read. */
const stageTop = (): string | undefined =>
  document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')
    ?.parentElement?.style.cssText;

const viewportSnapshot = () => ({
  hasEdge: document.querySelector("[data-chat-edge]") !== null,
  hasCorner:
    document.querySelector(
      '[data-slot="sidebar-inset"] [data-slot="chat-toggle"]'
    ) !== null,
  tuneClass: document.querySelector<HTMLButtonElement>(
    '[aria-label="Tune Home"]'
  )?.parentElement?.className,
});

const chatState = () => {
  const probe = document.querySelector<HTMLElement>(
    '[data-testid="chat-state"]'
  );
  return {
    open: probe?.dataset.open,
    placement: probe?.dataset.placement,
  };
};

/** Takes the page down, for another to be opened after it. */
const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
};

describe("ChatEdge", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    resetChatLayout();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the right-edge trigger instead of the top-right corner icon on desktop when chat is closed", async () => {
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    const toggles = document.querySelectorAll('[data-slot="chat-toggle"]');
    const edge = document.querySelector<HTMLButtonElement>("[data-chat-edge]");
    const pill = document.querySelector('[data-slot="chat-edge-pill"]');
    const insideCard = document.querySelector(
      '[data-slot="sidebar-inset"] [data-slot="chat-toggle"]'
    );
    expect({
      toggleCount: toggles.length,
      isEdgeButton: edge?.tagName === "BUTTON",
      inShell: edge?.closest('[data-slot="sidebar-wrapper"]') !== null,
      outsideCardClip: insideCard === null,
      hasPill: pill !== null,
      ariaLabel: edge?.getAttribute("aria-label"),
      ariaExpanded: edge?.getAttribute("aria-expanded"),
      ariaKeyshortcuts: edge?.getAttribute("aria-keyshortcuts"),
    }).toStrictEqual({
      toggleCount: 1,
      isEdgeButton: true,
      inShell: true,
      outsideCardClip: true,
      hasPill: true,
      ariaLabel: "Show or hide the chat",
      ariaExpanded: "false",
      ariaKeyshortcuts: "Control+J Meta+J",
    });
  });

  it("opens the docked chat panel when clicking the right-edge trigger strip itself", async () => {
    openChat("floating");
    closeChat();
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    const edge = document.querySelector<HTMLButtonElement>("[data-chat-edge]");
    expect(edge).not.toBeNull();
    expect(chatState()).toStrictEqual({ open: "false", placement: "floating" });

    await act(async () => {
      edge?.click();
      await Promise.resolve();
    });

    expect(chatState()).toStrictEqual({ open: "true", placement: "docked" });
    expect(document.querySelectorAll('[data-slot="chat-toggle"]')).toHaveLength(
      0
    );
  });

  it("opens the docked chat panel when clicking the revealed Chat pill", async () => {
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    const pill = document.querySelector<HTMLElement>(
      '[data-slot="chat-edge-pill"]'
    );
    expect(pill).not.toBeNull();

    await act(async () => {
      pill?.click();
      await Promise.resolve();
    });

    expect(chatState()).toStrictEqual({ open: "true", placement: "docked" });
    expect(document.querySelector("[data-chat-edge]")).toBeNull();
  });

  it("hides cleanly while chat is open and reappears when chat closes", async () => {
    openChat("docked");
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    expect(document.querySelector("[data-chat-edge]")).toBeNull();
    expect(document.querySelectorAll('[data-slot="chat-toggle"]')).toHaveLength(
      0
    );

    await act(async () => {
      closeChat();
      await Promise.resolve();
    });
    expect(document.querySelector("[data-chat-edge]")).not.toBeNull();
  });

  it("starts where the studio's stage does as the bar over it wraps, and lets go of that as the studio goes", async () => {
    const bar = { height: 48 };
    const resized = new Set<() => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        readonly #told: () => void;
        constructor(told: () => void) {
          this.#told = told;
        }
        observe() {
          resized.add(this.#told);
        }
        disconnect() {
          resized.delete(this.#told);
        }
      }
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function rect(this: HTMLElement) {
        return DOMRect.fromRect({
          height: this.dataset.slot === "studio-bar" ? bar.height : 0,
        });
      }
    );
    const { router } = await renderFrame({ entry: "/apps" });
    const before = stageTop();
    const watchedBefore = resized.size;
    const go = async (to: "/apps" | "/studio") => {
      await act(async () => {
        await router.navigate({ href: to });
      });
    };
    await go("/studio");
    const oneRow = stageTop();
    bar.height = 89;
    act(() => {
      for (const told of resized) {
        told();
      }
    });
    const twoRows = stageTop();
    await go("/apps");

    expect(oneRow).toContain("48px");
    expect(twoRows).toContain("89px");
    expect({ stage: stageTop(), watched: resized.size }).toStrictEqual({
      stage: before,
      watched: watchedBefore,
    });
    expect(before).not.toContain("89px");
  });

  it("does not render on full-page chat routes where docked chat is unavailable", async () => {
    await renderFrame({ entry: "/", narrow: false, fineHover: true });
    expect(document.querySelector("[data-chat-edge]")).toBeNull();
    expect(document.querySelectorAll('[data-slot="chat-toggle"]')).toHaveLength(
      0
    );
  });

  it("falls back to the corner ChatToggle on narrow or non-hover viewports", async () => {
    await renderFrame({ entry: "/apps", narrow: true, fineHover: true });
    expect(document.querySelector("[data-chat-edge]")).toBeNull();
    expect(
      document.querySelector(
        '[data-slot="sidebar-inset"] [data-slot="chat-toggle"]'
      )
    ).not.toBeNull();

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    await renderFrame({ entry: "/apps", narrow: false, fineHover: false });
    expect(document.querySelector("[data-chat-edge]")).toBeNull();
    expect(
      document.querySelector(
        '[data-slot="sidebar-inset"] [data-slot="chat-toggle"]'
      )
    ).not.toBeNull();
  });

  it("keeps the button in sight on a workflow whose window has no room for its chat, and the edge on an App's, which never clears it", async () => {
    const seen: Record<string, ReturnType<typeof viewportSnapshot>> = {};
    for (const entry of ["/workflow", "/app"]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await renderFrame({ entry, crowded: true });
      seen[entry] = viewportSnapshot();
      leave();
    }

    expect(seen).toMatchObject({
      "/workflow": { hasEdge: false, hasCorner: true },
      "/app": { hasEdge: true, hasCorner: false },
    });
  });

  it("supports keyboard focus, shortcut toggling, and Apple shortcut label", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
    );
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    const edge = document.querySelector<HTMLButtonElement>("[data-chat-edge]");
    edge?.focus();
    const initial = {
      shortcut: edge?.querySelector("kbd")?.textContent,
      focused: document.activeElement === edge,
    };

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "j",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    const afterOpen = {
      open: chatState().open,
      hasEdge: document.querySelector("[data-chat-edge]") !== null,
    };

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "j",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    const afterClose = {
      open: chatState().open,
      hasEdge: document.querySelector("[data-chat-edge]") !== null,
    };

    expect({ initial, afterOpen, afterClose }).toStrictEqual({
      initial: { shortcut: "⌘J", focused: true },
      afterOpen: { open: "true", hasEdge: false },
      afterClose: { open: "false", hasEdge: true },
    });
  });

  it("leaves the chat under an open document alone, by its edge and its key, until the document closes", async () => {
    await renderFrame({ entry: "/reading", panelled: true });
    pressRead();
    const covered = edgeIsInert();
    const kept = await pressChatKey();
    const under = chatState().open;
    pressRead();
    const closed = edgeIsInert();
    await pressChatKey();

    expect({
      covered,
      kept,
      under,
      closed,
      after: chatState().open,
    }).toStrictEqual({
      covered: true,
      kept: true,
      under: "false",
      closed: false,
      after: "true",
    });
  });

  it("switches between ChatEdge, ChatToggle, and Home's corner offset on live MediaQueryList changes", async () => {
    const media = await renderFrame({
      entry: "/apps",
      narrow: false,
      fineHover: true,
      withTune: true,
    });

    const desktop = viewportSnapshot();
    await act(async () => {
      media.setViewport({ narrow: true });
      await Promise.resolve();
    });
    const narrow = viewportSnapshot();
    await act(async () => {
      media.setViewport({ narrow: false });
      await Promise.resolve();
    });
    const backToDesktop = viewportSnapshot();

    expect({
      desktopEdge: desktop.hasEdge,
      desktopCorner: desktop.hasCorner,
      narrowEdge: narrow.hasEdge,
      narrowCorner: narrow.hasCorner,
      tuneChangedOnNarrow: narrow.tuneClass !== desktop.tuneClass,
      backToDesktopMatches: backToDesktop.tuneClass === desktop.tuneClass,
      backToDesktopEdge: backToDesktop.hasEdge,
      backToDesktopCorner: backToDesktop.hasCorner,
    }).toStrictEqual({
      desktopEdge: true,
      desktopCorner: false,
      narrowEdge: false,
      narrowCorner: true,
      tuneChangedOnNarrow: true,
      backToDesktopMatches: true,
      backToDesktopEdge: true,
      backToDesktopCorner: false,
    });
  });

  it("shows Ctrl J on non-Apple platforms", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    );
    await renderFrame({ entry: "/apps", narrow: false, fineHover: true });
    const kbd = document.querySelector("[data-chat-edge] kbd");
    expect(kbd?.textContent).toBe("Ctrl J");
  });
});
