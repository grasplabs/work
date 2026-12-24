// @vitest-environment happy-dom
import {
  closePage,
  comeIntoView,
  openPage,
  pass,
} from "@grasp-os/souls/testing";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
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

import { HomeDone } from "./home-done.tsx";

// The Souls that lie on Home while nothing waits, on a graphics card that
// takes everything and draws nothing: what they say when they are tickled, and
// that a new card never waits for them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loaded before the first one renders: the test is the clock.
await import("@grasp-os/souls/home");

let root: Root | undefined;
const onGone = vi.fn<() => void>();

const Column = () => {
  const [comes, setComes] = useState(false);
  return (
    <>
      <HomeDone
        arrive={false}
        caller={undefined}
        leaving={comes}
        onGone={onGone}
        shift={0}
      />
      <button
        data-card
        onClick={() => {
          setComes(true);
        }}
        type="button"
      >
        A new card
      </button>
    </>
  );
};

const lies = async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: Column }),
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async () =>
          await Promise.resolve({ items: [], next: null }),
      },
    },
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
};
const says = () => document.querySelector("output")?.textContent;
const goes = async (frames: number, until?: () => boolean) => {
  await act(async () => {
    await pass(frames, until === undefined ? {} : { until });
  });
};
/** Enter on the one in the middle. */
const press = () => {
  act(() => {
    document.querySelector("button")?.click();
  });
};

/** From now on the page is drawn three times a second, as without a graphics card. */
const drawsSlowly = () => {
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) =>
    setTimeout(() => {
      draw(performance.now());
    }, 333)
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
};

describe("the Souls on Home", () => {
  beforeEach(openPage);
  afterEach(() => {
    onGone.mockClear();
    act(() => {
      root?.unmount();
    });
    closePage();
  });

  it("ask to stop when they are tickled, and wait for work again once nobody does", async () => {
    await lies();
    await goes(30, () => says() !== "");
    comeIntoView();
    await goes(300);
    press();
    expect(says()).toBe("I'll wait here for the next task.");
    press();
    press();
    press();
    expect(says()).toBe("Stop tickling me!");
    await goes(4 * 60 + 5);
    expect(says()).toBe("I'll wait here for the next task.");
  });

  it("leave the column to a new card within seconds, however slowly they are drawn", async () => {
    await lies();
    await goes(30, () => says() !== "");
    comeIntoView();
    await goes(300);
    drawsSlowly();
    act(() => {
      document.querySelector<HTMLElement>("[data-card]")?.click();
    });
    await goes(30);
    expect(onGone).not.toHaveBeenCalled();
    await goes(4 * 60, () => onGone.mock.calls.length > 0);
    expect(onGone).toHaveBeenCalledOnce();
  });
});
