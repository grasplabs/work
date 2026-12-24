// @vitest-environment happy-dom
import { teammateIdSchema } from "@grasp-os/shared/teammates";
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

import { tabOn } from "../test-core.ts";
import { useCore } from "../use-core.ts";
import { usePageInStep, useReadAgain, writingMs } from "./sync.ts";

// What is shown of teammates' work, read again. What could go wrong: how
// often it is read changes with what a read answers, and that alone reads
// it once more; or an answer about what was shown before comes in after
// what is shown now, and stands in its place; or a page nothing is being
// written on asks core again and again, or goes on being told; or one that
// is dropped is told nothing more; or each place on a page follows the same
// Soul for itself.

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

const soul = teammateIdSchema.parse("tm_0b5d2bd2-7b07-402d-8000-000000000001");
/** The page's follows of Souls that core holds, by what each is told by. */
const follows: {
  teammateId: string;
  told: (() => void) & { [Symbol.dispose]: () => void };
}[] = [];
const teammates = {
  follow: async (
    { teammateId }: { teammateId: string },
    told: (typeof follows)[number]["told"]
  ) => {
    const held = { teammateId, told };
    follows.push(held);
    return await Promise.resolve({
      endedBy: async () => await Promise.resolve(null),
      release: async () => {
        await Promise.resolve();
      },
      [Symbol.dispose]: () => {
        follows.splice(follows.indexOf(held), 1);
      },
    });
  },
};
const following = () => follows.map(({ teammateId }) => teammateId);
const tell = () => {
  for (const { told } of follows) {
    told();
  }
};

/** How often what stands beside the page was read. */
let beside = 0;

const Page = () => {
  const [writing, setWriting] = useState(true);
  const souls = writing ? [soul] : [];
  usePageInStep(souls);
  useReadAgain(
    async () => {
      beside += 1;
      await Promise.resolve();
    },
    { follows: { core: useCore(), souls } }
  );
  return (
    <button
      onClick={() => {
        setWriting(false);
      }}
      type="button"
    >
      Written
    </button>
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
    follows.length = 0;
    beside = 0;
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

  /** Opens the page, and answers how often it is read over `ms`, and as the person `comesBack` after that. */
  const opened = async () => {
    let loads = 0;
    const router = createRouter({
      routeTree: createRootRoute({
        component: Page,
        loader: () => {
          loads += 1;
          return loads;
        },
      }),
      context: { core: tabOn({ teammates }) },
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await act(async () => {
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    return async (ms: number, comesBack = false) => {
      const before = loads;
      await pass(ms);
      if (comesBack) {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
        await pass(0);
      }
      return loads - before;
    };
  };

  it("reads what shows a Soul at work again each time core tells of it, over one follow, which is made again once it drops", async () => {
    const loadsOver = await opened();
    const quiet = await loadsOver(writingMs - 1);
    const first = following();
    tell();
    const told = [await loadsOver(0), beside];

    const [dropped] = follows.splice(0);
    dropped?.told[Symbol.dispose]();
    await pass(1000);
    const again = following();
    tell();
    expect({
      quiet,
      first,
      told,
      again,
      toldAgain: await loadsOver(0),
    }).toStrictEqual({
      quiet: 0,
      first: [soul],
      told: [1, 1],
      again: [soul],
      toldAgain: 1,
    });
  });

  it("reads a page again now and then while something on it is being written, though nothing is told, else as the person comes back after a while", async () => {
    const loadsOver = await opened();
    await expect(loadsOver(2 * writingMs)).resolves.toBe(2);

    act(() => {
      host.querySelector("button")?.click();
    });
    await expect(loadsOver(10 * 60_000)).resolves.toBe(0);
    expect(following()).toStrictEqual([]);
    const returns = [
      await loadsOver(0, true),
      await loadsOver(14_999, true),
      await loadsOver(1, true),
    ];
    expect(returns).toStrictEqual([1, 0, 1]);
  });
});
