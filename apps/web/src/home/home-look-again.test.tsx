// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import type { CoreConnection, CoreReach } from "../core/core-connection.ts";
import { useLookAgain } from "./home-look-again.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const Look = () => {
  useLookAgain(true);
  return null;
};

/** Home while a brief is being made; each question to core waits for `answer`. */
const watching = async () => {
  vi.useFakeTimers();
  let reach: CoreReach = "reachable";
  let shown: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => shown);
  const asked: PromiseWithResolvers<{ making: boolean }>[] = [];
  // SAFETY: the hook reads `reach` and runs its question, nothing more.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  const core = {
    get reach() {
      return reach;
    },
    withSession: async () => {
      const question = Promise.withResolvers<{ making: boolean }>();
      asked.push(question);
      return await question.promise;
    },
  } as unknown as CoreConnection;
  const router = createRouter({
    routeTree: createRootRoute(),
    context: { core },
    history: createMemoryHistory(),
  });
  const reads = vi.spyOn(router, "invalidate").mockResolvedValue();
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  await act(async () => {
    root.render(
      <RouterContextProvider router={router}>
        <Look />
      </RouterContextProvider>
    );
    await Promise.resolve();
  });
  return {
    asked,
    reads,
    wait: async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
    },
    set: (next: { reach?: CoreReach; shown?: DocumentVisibilityState }) => {
      reach = next.reach ?? reach;
      shown = next.shown ?? shown;
    },
  };
};

describe(useLookAgain, () => {
  it("asks once at a time whether the brief is made, and reads Home when it is", async () => {
    const { asked, reads, wait } = await watching();
    await wait();
    const unanswered = asked.length;
    asked[0]?.resolve({ making: true });
    await wait();
    const stillMaking = { asked: asked.length, reads: reads.mock.calls.length };
    asked[1]?.resolve({ making: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect({
      unanswered,
      stillMaking,
      reads: reads.mock.calls.length,
    }).toStrictEqual({
      unanswered: 1,
      stillMaking: { asked: 2, reads: 0 },
      reads: 1,
    });
  });

  it("leaves core alone while it can't be reached or the tab is hidden, and goes on after", async () => {
    const { asked, set, wait } = await watching();
    set({ reach: "unreachable" });
    await wait();
    const away = asked.length;
    set({ reach: "reachable", shown: "hidden" });
    await wait();
    const hidden = asked.length;
    set({ shown: "visible" });
    await wait();

    expect({ away, hidden, back: asked.length }).toStrictEqual({
      away: 0,
      hidden: 0,
      back: 1,
    });
  });
});
