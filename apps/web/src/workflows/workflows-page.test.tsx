// @vitest-environment happy-dom
import type { ChatQuestion } from "@grasp-os/shared/chat";
import { roleErrors } from "@grasp-os/shared/roles";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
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

import { forgetActiveChats } from "../chat/active-chat.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import { Route } from "../routes/_shell.workflows.index.tsx";
import { untilShown } from "../test-dom.ts";
import { wordsOf } from "../test-words.ts";

// The Workflows page's Make something action: starts a workflow chat when
// models are ready, stays on the person's current page if they leave before
// core answers, and renders as a focusable disabled button with a tooltip
// while loading or when no AI provider is connected.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await Route.options.component?.preload?.();

let root: Root | undefined;

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

const shown = ({
  overview = Promise.resolve<WorkflowSummary[]>([]),
  models = Promise.resolve(["openai/gpt-5"]),
  taking = Promise.resolve(true),
}: {
  overview?: Promise<WorkflowSummary[]>;
  models?: Promise<string[]>;
  taking?: Promise<boolean>;
} = {}) => {
  const sent: { id: string; question: ChatQuestion }[] = [];
  const session = {
    workflows: {
      overview: async () => await overview,
    },
    workflowResources: {
      list: async () => await Promise.resolve([]),
    },
    chats: {
      offered: async () => ({ models: await models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        await taking;
      },
      watch: async () => await Promise.withResolvers<never>().promise,
      summary: async () => await Promise.withResolvers<never>().promise,
    },
  };
  const core = {
    withSession: async <T,>(
      action: (current: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "builder" } }),
    component: () => (
      <GlobalChatProvider>
        <Outlet />
      </GlobalChatProvider>
    ),
  });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = { path: "/workflows/", getParentRoute: () => shell } as never;
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        Route.update(placed),
        createRoute({
          getParentRoute: () => shell,
          path: "/apps",
          component: () => <p>Apps</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/chats/$chatId",
          component: () => <p>Chat</p>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/workflows"] }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    loaded = router.load();
  });
  return { sent, router, loaded };
};

const makeButton = (): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === "Make something"
  );
  if (found === undefined) {
    throw new Error("Missing Make something button");
  }
  return found;
};

const openTooltip = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].find(
    (each) => !each.hasAttribute("hidden") && each.dataset.open !== undefined
  );

const descriptionOf = (element: HTMLElement): string =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

const tryActivate = async (button: HTMLButtonElement): Promise<void> => {
  await act(async () => {
    button.click();
    for (const key of ["Enter", " "]) {
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      );
      button.dispatchEvent(
        new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true })
      );
    }
    await Promise.resolve();
  });
};

const blockedState = async (
  button: HTMLButtonElement,
  sent: readonly unknown[]
) => {
  const attrs = {
    ariaDisabled: button.getAttribute("aria-disabled"),
    dataDisabled: button.dataset.disabled !== undefined,
    ariaDescription: button.getAttribute("aria-description"),
    nativeDisabled: button.disabled,
    tabIndex: button.tabIndex,
  };

  await tryActivate(button);
  const sentAfterActivate = sent.length;

  // Keyboard focus opens the tooltip immediately and describes the button.
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    button.focus();
    await Promise.resolve();
  });
  const onFocus = {
    focused: document.activeElement === button,
    tooltip: openTooltip()?.textContent,
    description: descriptionOf(button),
  };

  // Leaving focus closes it; hovering opens it after the tooltip delay.
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await act(async () => {
    button.blur();
    vi.advanceTimersByTime(durations.tooltipLeave + 50);
    await Promise.resolve();
  });
  const afterBlur = openTooltip();

  await act(async () => {
    button.dispatchEvent(
      new PointerEvent("pointerenter", { pointerType: "mouse" })
    );
    vi.advanceTimersByTime(durations.tooltipDelay + 50);
    await Promise.resolve();
  });
  const onHover = {
    tooltip: openTooltip()?.textContent,
    description: descriptionOf(button),
  };
  vi.useRealTimers();

  return { attrs, sentAfterActivate, onFocus, afterBlur, onHover };
};

describe("Workflows page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("disables Make something visually while keeping it focusable with a tooltip when no AI provider is connected", async () => {
    const { sent, loaded } = shown({ models: Promise.resolve([]) });
    await act(async () => {
      await loaded;
    });
    await settle();
    const reason = "No AI provider connected.";

    await expect(blockedState(makeButton(), sent)).resolves.toStrictEqual({
      attrs: {
        ariaDisabled: "true",
        dataDisabled: true,
        ariaDescription: null,
        nativeDisabled: false,
        tabIndex: 0,
      },
      sentAfterActivate: 0,
      onFocus: { focused: true, tooltip: reason, description: reason },
      afterBlur: undefined,
      onHover: { tooltip: reason, description: reason },
    });
  });

  it("disables Make something visually while Workflows is still loading", async () => {
    const overview = Promise.withResolvers<WorkflowSummary[]>();
    const { sent, loaded } = shown({ overview: overview.promise });
    await untilShown('[aria-busy="true"]');
    const reason = "Loading…";

    await expect(blockedState(makeButton(), sent)).resolves.toStrictEqual({
      attrs: {
        ariaDisabled: "true",
        dataDisabled: true,
        ariaDescription: null,
        nativeDisabled: false,
        tabIndex: 0,
      },
      sentAfterActivate: 0,
      onFocus: { focused: true, tooltip: reason, description: reason },
      afterBlur: undefined,
      onHover: { tooltip: reason, description: reason },
    });

    await act(async () => {
      overview.resolve([]);
      await loaded;
    });
  });

  it("tells an unreachable core apart from a refused models read on Make something", async () => {
    const offline = Promise.withResolvers<string[]>();
    const first = shown({ models: offline.promise });
    await act(async () => {
      await first.loaded;
    });
    await act(async () => {
      offline.reject(new CoreTimeoutError(timeoutMs));
      await offline.promise.catch(() => {});
    });
    await settle();
    const offlineState = await blockedState(makeButton(), first.sent);

    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();

    const refused = Promise.withResolvers<string[]>();
    const second = shown({ models: refused.promise });
    await act(async () => {
      await second.loaded;
    });
    await act(async () => {
      refused.reject(roleErrors.create("role.forbidden"));
      await refused.promise.catch(() => {});
    });
    await settle();
    const refusedState = await blockedState(makeButton(), second.sent);

    expect({
      offline: offlineState.onFocus,
      refused: refusedState.onFocus,
    }).toStrictEqual({
      offline: {
        focused: true,
        tooltip: "Grasp can't be reached.",
        description: "Grasp can't be reached.",
      },
      refused: {
        focused: true,
        tooltip: "Models didn't load.",
        description: "Models didn't load.",
      },
    });
  });

  it("switches Make something from disabled to enabled styling when models finish loading", async () => {
    const models = Promise.withResolvers<string[]>();
    const { loaded } = shown({ models: models.promise });
    await act(async () => {
      await loaded;
    });
    await settle();
    const button = makeButton();
    const blockedClass = button.className;
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settle();
    const after = makeButton();

    expect({
      stylingChanged: after.className !== blockedClass,
      dataDisabled: after.dataset.disabled !== undefined,
      ariaDisabled: after.getAttribute("aria-disabled"),
      ariaDescribedBy: after.getAttribute("aria-describedby"),
    }).toStrictEqual({
      stylingChanged: true,
      dataDisabled: false,
      ariaDisabled: null,
      ariaDescribedBy: null,
    });
  });

  it("opens the new workflow chat when staying on Workflows, and stays put if the person leaves before core answers", async () => {
    const first = shown();
    await act(async () => {
      await first.loaded;
    });
    await settle();
    await act(async () => {
      makeButton().click();
      await Promise.resolve();
    });
    await settle();
    expect({
      sent: first.sent.length,
      kind: first.sent[0]?.question.start?.make?.kind,
      where: first.router.state.location.pathname,
    }).toStrictEqual({
      sent: 1,
      kind: "workflow",
      where: `/chats/${first.sent[0]?.id}`,
    });

    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();

    const taking = Promise.withResolvers<boolean>();
    const second = shown({ taking: taking.promise });
    await act(async () => {
      await second.loaded;
    });
    await settle();
    await act(async () => {
      makeButton().click();
      await Promise.resolve();
    });
    await act(async () => {
      await second.router.navigate({ to: "/apps" });
    });
    await act(async () => {
      taking.resolve(true);
      await taking.promise;
    });
    await settle();

    expect({
      sent: second.sent.length,
      where: second.router.state.location.pathname,
    }).toStrictEqual({
      sent: 1,
      where: "/apps",
    });
  });
});
