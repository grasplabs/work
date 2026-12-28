// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { frameReadMs } from "../core/core-connection.ts";
import {
  frameChanged,
  readNow,
  readUnlessFresh,
  useFrameRead,
} from "./frame-read.ts";
import type { FrameRead } from "./frame-read.ts";

// What the frame reads beside every page (the sidebar's counts, the chat
// dock's models), in a router as the shell's: read once, not on every
// click, but again after a change on a page and once it is old. How it
// could go wrong, each tried below: a read on every click; a change on a
// page left out of the count; a count that never catches up with what
// others changed; a filter typed into reading it on every key; a loader
// let through with an old answer while a newer read is on its way, or
// with an answer a newer read replaced; a read that failed never asked
// again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/**
 * The frame at `/a`, with pages `/a` and `/b`, showing what it read: each
 * read answers its number, at once or, `held`, once let through.
 */
const opened = async ({
  held = false,
  twice = false,
}: {
  held?: boolean;
  /** Whether the page shows it as well, beside the frame. */
  twice?: boolean;
} = {}) => {
  let reads = 0;
  const holding: (() => void)[] = [];
  const read = async (): Promise<number> => {
    reads += 1;
    const mine = reads;
    if (held) {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      holding.push(() => {
        resolve(true);
      });
      await promise;
    }
    return mine;
  };
  const counted: FrameRead<number> = { name: "count", read };
  // SAFETY: the read stands in for core and never touches it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const core = {} as never;
  const Frame = () => {
    const { value, readAgain } = useFrameRead(counted);
    return (
      <>
        <output>{value}</output>
        <button onClick={readAgain} type="button">
          Read again
        </button>
        <Outlet />
      </>
    );
  };
  const Beside = () => <p>{useFrameRead(counted).value}</p>;
  const rootRoute = createRootRoute({ component: Frame });
  const routeTree = rootRoute.addChildren(
    ["/a", "/b"].map((path) =>
      createRoute({
        getParentRoute: () => rootRoute,
        path,
        validateSearch: (search: Record<string, unknown>) => ({
          q: typeof search.q === "string" ? search.q : undefined,
        }),
        component: twice ? Beside : () => <p>{path}</p>,
      })
    )
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/a"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  return {
    router,
    /** As the shell's loader waits for it: what the frame shows once it is let through. */
    loaded: async (): Promise<string | null | undefined> => {
      await readUnlessFresh(core, counted);
      return document.querySelector("output")?.textContent;
    },
    /** Goes to `href`, as a click on a link to it does. */
    go: async (href: string): Promise<void> => {
      act(() => {
        router.history.push(href);
      });
      await settled();
    },
    /** Lets read number `number` answer. */
    answer: async (number: number): Promise<void> => {
      holding[number - 1]?.();
      await settled();
    },
    readAgain: async (): Promise<void> => {
      act(() => {
        document.querySelector("button")?.click();
      });
      await settled();
    },
    reads: () => reads,
    shown: () => document.querySelector("output")?.textContent,
  };
};

describe("what the frame reads beside every page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("reads once, not again on the way between pages", async () => {
    const frame = await opened();
    await settled();

    for (const href of ["/b", "/a", "/b"]) {
      // oxlint-disable-next-line no-await-in-loop -- one click after the other
      await frame.go(href);
    }
    await settled();

    expect({ reads: frame.reads(), shown: frame.shown() }).toStrictEqual({
      reads: 1,
      shown: "1",
    });
  });

  it("reads again after a change on a page, and shows the new answer", async () => {
    const frame = await opened();
    await settled();

    await act(async () => {
      await frame.router.invalidate();
    });
    await settled();

    expect({ reads: frame.reads(), shown: frame.shown() }).toStrictEqual({
      reads: 2,
      shown: "2",
    });
  });

  it("reads once after a change, however many parts show it", async () => {
    const frame = await opened({ twice: true });
    await settled();
    const change = async () => {
      await act(async () => {
        await frame.router.invalidate();
      });
      await settled();
    };

    await change();
    const first = frame.reads();
    await change();

    expect({
      first,
      reads: frame.reads(),
      shown: frame.shown(),
      beside: document.querySelector("p")?.textContent,
    }).toStrictEqual({ first: 2, reads: 3, shown: "3", beside: "3" });
  });

  it("reads again on the way to another page once what it read is old, not when only the search changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const frame = await opened();
    await settled();
    vi.setSystemTime(Date.now() + frameReadMs);

    await frame.go("/a?q=typed");
    await settled();
    const afterSearch = frame.reads();
    await frame.go("/b");
    await settled();

    expect({ afterSearch, reads: frame.reads() }).toStrictEqual({
      afterSearch: 1,
      reads: 2,
    });
  });

  it("keeps only the newest answer when read again before an older one came back", async () => {
    const frame = await opened({ held: true });
    await frame.readAgain();

    await frame.answer(2);
    await frame.answer(1);

    expect({ reads: frame.reads(), shown: frame.shown() }).toStrictEqual({
      reads: 2,
      shown: "2",
    });
  });

  it("reads again when a page's own read changed what it shows", async () => {
    const frame = await opened();
    await settled();

    act(() => {
      frameChanged();
    });
    await settled();

    expect({ reads: frame.reads(), shown: frame.shown() }).toStrictEqual({
      reads: 2,
      shown: "2",
    });
  });

  it("lets a loader through only with the answer of a read again under way, once what it holds is old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const frame = await opened({ held: true });
    await frame.answer(1);
    vi.setSystemTime(Date.now() + frameReadMs);
    // On the way to another page the frame reads again; it is still out.
    await frame.go("/b");

    const loading = frame.loaded();
    await frame.answer(2);

    expect({ shown: await loading, reads: frame.reads() }).toStrictEqual({
      shown: "2",
      reads: 2,
    });
  });

  it("lets a loader through only once the newest read answered, not the one it first waited for", async () => {
    const frame = await opened({ held: true });
    const loading = frame.loaded();
    // A page's own read changed what the frame shows: read again.
    act(() => {
      frameChanged();
    });

    await frame.answer(1);
    await frame.answer(2);

    expect({ shown: await loading, reads: frame.reads() }).toStrictEqual({
      shown: "2",
      reads: 2,
    });
  });
});

describe("a frame read that fails outright", () => {
  it("is read again on the next ask, not held failed for good", async () => {
    let reads = 0;
    const flaky: FrameRead<string> = {
      name: "flaky",
      read: async () => {
        reads += 1;
        await Promise.resolve();
        if (reads === 1) {
          throw new Error("Core went away mid-read.");
        }
        return "answered";
      },
    };
    // SAFETY: the read stands in for core and never touches it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const core = {} as never;
    let first = "settled";
    try {
      await readNow(core, flaky);
    } catch {
      first = "rejected";
    }

    let next = "settled";
    try {
      await readUnlessFresh(core, flaky);
    } catch {
      next = "rejected";
    }

    expect({ first, next, reads }).toStrictEqual({
      first: "settled",
      next: "settled",
      reads: 2,
    });
  });
});

/** What a part shows of `read`: its answer, and whether it failed. */
const Part = ({
  read,
  onDrawn,
}: {
  read: FrameRead<string>;
  onDrawn: () => void;
}) => {
  const { value, failed, readAgain } = useFrameRead(read);
  // Each time it is drawn, told once drawn.
  useEffect(() => {
    onDrawn();
  });
  return (
    <>
      <output>{`${value ?? "nothing"} ${failed ? "failed" : "fine"}`}</output>
      <button onClick={readAgain} type="button">
        Read again
      </button>
    </>
  );
};

/**
 * A part showing what `read` answers and whether it failed, in a router as
 * the shell's; `renders` counts how often it was drawn.
 */
const shown = async (read: FrameRead<string>) => {
  const drawn = { times: 0 };
  // SAFETY: the read stands in for core and never touches it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const core = {} as never;
  const mount = async (): Promise<void> => {
    const rootRoute = createRootRoute({
      component: () => (
        <Part
          onDrawn={() => {
            drawn.times += 1;
          }}
          read={read}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/",
          component: () => null,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { core },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    await settled();
  };
  await mount();
  return {
    core,
    mount,
    unmount: () => {
      act(() => {
        root?.unmount();
      });
      root = undefined;
      document.body.replaceChildren();
    },
    text: () => document.querySelector("output")?.textContent,
    renders: () => drawn.times,
    readAgain: async (): Promise<void> => {
      act(() => {
        document.querySelector("button")?.click();
      });
      await settled();
    },
  };
};

describe("a frame read that failed, as the parts that show it see it", () => {
  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says a read that throws failed, once, until one answers or it is read again", async () => {
    let failing = true;
    let reads = 0;
    const read: FrameRead<string> = {
      name: "failing-then-fine",
      read: async () => {
        reads += 1;
        await Promise.resolve();
        if (failing) {
          throw new Error("Not now.");
        }
        return "answered";
      },
    };
    const part = await shown(read);
    const failed = { text: part.text(), renders: part.renders() };
    // Failing again tells nobody: nothing it shows changed.
    await act(async () => {
      await readNow(part.core, read);
    });
    await settled();
    const again = { text: part.text(), renders: part.renders() };
    failing = false;
    await part.readAgain();

    expect({ failed, again, cleared: part.text(), reads }).toStrictEqual({
      failed: { text: "nothing failed", renders: 2 },
      again: { text: "nothing failed", renders: 2 },
      cleared: "answered fine",
      reads: 3,
    });
  });

  it("tries a read that failed again by itself, and stops once it answers", async () => {
    let reads = 0;
    const read: FrameRead<string> = {
      name: "gone-for-a-while",
      read: async () => {
        reads += 1;
        await Promise.resolve();
        if (reads === 2 || reads === 3) {
          throw new Error("Not now.");
        }
        return "answered";
      },
    };
    const part = await shown(read);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      await readNow(part.core, read);
    });
    const after = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      return { text: part.text(), reads };
    };

    await expect(after(4900)).resolves.toStrictEqual({
      text: "answered failed",
      reads: 2,
    });
    await expect(after(100)).resolves.toStrictEqual({
      text: "answered failed",
      reads: 3,
    });
    await expect(after(10_000)).resolves.toStrictEqual({
      text: "answered fine",
      reads: 4,
    });
    await expect(after(300_000)).resolves.toStrictEqual({
      text: "answered fine",
      reads: 4,
    });
  });

  it("keeps what loaded shown through a throw after it, failed, and reads again inside the fresh window", async () => {
    let reads = 0;
    const read: FrameRead<string> = {
      name: "fine-then-failing",
      read: async () => {
        reads += 1;
        await Promise.resolve();
        if (reads === 2) {
          throw new Error("Not now.");
        }
        return `answered ${reads}`;
      },
    };
    const part = await shown(read);
    const first = part.text();
    await act(async () => {
      await readNow(part.core, read);
    });
    await settled();
    const failed = part.text();
    // Well inside frameReadMs of the first answer.
    await act(async () => {
      await readUnlessFresh(part.core, read);
    });
    await settled();

    expect({ first, failed, after: part.text(), reads }).toStrictEqual({
      first: "answered 1 fine",
      failed: "answered 1 failed",
      after: "answered 3 fine",
      reads: 3,
    });
  });

  it("asks a read that failed again when a part showing it mounts", async () => {
    let reads = 0;
    const read: FrameRead<string> = {
      name: "failed-then-mounted",
      read: async () => {
        reads += 1;
        await Promise.resolve();
        if (reads === 1) {
          throw new Error("Not now.");
        }
        return "answered";
      },
    };
    const part = await shown(read);
    const first = part.text();
    part.unmount();
    await part.mount();

    expect({ first, after: part.text(), reads }).toStrictEqual({
      first: "nothing failed",
      after: "answered fine",
      reads: 2,
    });
  });
});
