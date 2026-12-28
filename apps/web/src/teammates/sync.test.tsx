// @vitest-environment happy-dom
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

import { tabOn } from "../testing/test-core.ts";
import {
  usePageInStep,
  useReadAgain,
  waitingMs,
  writingMs,
  writingPace,
} from "./sync.ts";

// What is shown of teammates' work, read again. What could go wrong: how
// often it is read changes with what a read answers, and that alone reads
// it once more; or an answer about what was shown before comes in after
// what is shown now, and stands in its place; or a page nothing is being
// written on asks core again and again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Each read, in the order asked: of what, how it is told, and its answer. */
const reads: { of: string; signal: AbortSignal; answer: () => void }[] = [];

const Shown = ({ of, everyMs }: { of: string; everyMs: number }) => {
  useReadAgain(
    async (signal) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      reads.push({
        of,
        signal,
        answer: () => {
          resolve(null);
        },
      });
      await promise;
    },
    { everyMs },
    of
  );
  return null;
};

const asked = () => reads.map(({ of }) => of);

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const Page = () => {
  const [pace, setPace] = useState<number | undefined>(writingMs);
  usePageInStep(pace);
  return (
    <>
      <button
        onClick={() => {
          setPace(waitingMs);
        }}
        type="button"
      >
        Waiting
      </button>
      <button
        onClick={() => {
          setPace(undefined);
        }}
        type="button"
      >
        Written
      </button>
    </>
  );
};

describe("reading teammates' work again", () => {
  let host: HTMLElement;
  let root: Root;
  /** Shows `of`, and lets what follows from that begin. */
  const show = async (of: string, everyMs: number) => {
    act(() => {
      root.render(<Shown everyMs={everyMs} of={of} />);
    });
    await pass(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // On the page, as React hears clicks there.
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    reads.length = 0;
    vi.useRealTimers();
  });

  it("reads nothing more because it is read more often, only sooner", async () => {
    await show("draft-1", 15_000);
    reads[0]?.answer();
    await show("draft-1", 2500);
    expect(asked()).toStrictEqual(["draft-1"]);
    await pass(2500);
    expect(asked()).toStrictEqual(["draft-1", "draft-1"]);
  });

  it("tells a read under way that something else is shown, and reads that at once", async () => {
    await show("draft-1", 15_000);
    await show("draft-2", 15_000);
    expect(asked()).toStrictEqual(["draft-1", "draft-2"]);
    expect(reads.map(({ signal }) => signal.aborted)).toStrictEqual([
      true,
      false,
    ]);
    // Its answer, late, brings no other read of what is gone.
    reads[0]?.answer();
    reads[1]?.answer();
    await pass(15_000);
    expect(asked()).toStrictEqual(["draft-1", "draft-2", "draft-2"]);
  });

  it("reads a page again every so often only while something on it is being written, else as the person comes back after a while", async () => {
    let loads = 0;
    const router = createRouter({
      routeTree: createRootRoute({
        component: Page,
        loader: () => {
          loads += 1;
          return loads;
        },
      }),
      context: { core: tabOn({}) },
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await act(async () => {
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    const loadsOver = async (ms: number, comesBack = false) => {
      const before = loads;
      await pass(ms);
      if (comesBack) {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
        await pass(0);
      }
      return loads - before;
    };
    await expect(loadsOver(2 * writingMs)).resolves.toBe(2);

    act(() => {
      host.querySelectorAll("button")[0]?.click();
    });
    await expect(loadsOver(waitingMs - 1)).resolves.toBe(0);
    await expect(loadsOver(1)).resolves.toBe(1);

    act(() => {
      host.querySelectorAll("button")[1]?.click();
    });
    await expect(loadsOver(10 * 60_000)).resolves.toBe(0);
    const returns = [
      await loadsOver(0, true),
      await loadsOver(14_999, true),
      await loadsOver(1, true),
    ];
    expect(returns).toStrictEqual([1, 0, 1]);
  });

  it("paces waiting lists by minute and active writing quickly", () => {
    expect(writingPace([{ state: "review" }])).toBeUndefined();
    expect(writingPace([{ state: "writing", waiting: true }])).toBe(waitingMs);
    expect(
      writingPace([{ state: "writing", waiting: true }, { state: "writing" }])
    ).toBe(writingMs);
  });
});
