// @vitest-environment happy-dom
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

import { usePoll } from "./poll.ts";

// How a page follows what moves on by itself (`usePoll`), on a fake clock:
// one read at a time, never while the tab is hidden, and none once
// nothing moves.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What the tab says of itself: seen or hidden. */
let visibility: DocumentVisibilityState = "visible";

/** The tab hidden or seen again, as the browser says it. */
const show = async (state: DocumentVisibilityState) => {
  visibility = state;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Time going by on the fake clock, and what it set off. */
const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

let root: Root | undefined;

/** A component that polls with `read` at `everyMs`. */
const Polling = ({
  read,
  everyMs,
}: {
  read: () => Promise<void>;
  everyMs: number | null;
}) => {
  usePoll(read, everyMs);
  return null;
};

/** Mounts a component polling with `read` at `everyMs`; `pace` changes its pace. */
const poll = async (read: () => Promise<void>, everyMs: number | null) => {
  const mounted = createRoot(document.createElement("div"));
  root = mounted;
  await act(async () => {
    mounted.render(<Polling everyMs={everyMs} read={read} />);
    await vi.advanceTimersByTimeAsync(0);
  });
  return {
    pace: async (next: number | null) => {
      await act(async () => {
        mounted.render(<Polling everyMs={next} read={read} />);
        await vi.advanceTimersByTimeAsync(0);
      });
    },
  };
};

/** Reads a test began and hasn't ended: each ends with its test. */
const unended = new Set<PromiseWithResolvers<null>>();

/** A read that ends only when the test ends it, counting each one. */
const heldReads = () => {
  const held: PromiseWithResolvers<null>[] = [];
  return {
    read: async () => {
      const each = Promise.withResolvers<null>();
      held.push(each);
      unended.add(each);
      await each.promise;
    },
    count: () => held.length,
    end: async (failed = false) => {
      await act(async () => {
        const last = held.at(-1);
        if (last !== undefined) {
          unended.delete(last);
        }
        if (failed) {
          last?.reject(new Error("Failed, as the test asked"));
        } else {
          last?.resolve(null);
        }
        await vi.advanceTimersByTimeAsync(0);
      });
    },
  };
};

describe("a page following what moves", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    for (const read of unended) {
      read.resolve(null);
    }
    unended.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reads once a turn, and begins no read while the last one is under way", async () => {
    const reads = heldReads();
    await poll(reads.read, 5000);

    await pass(5000);
    const first = reads.count();
    await pass(60_000);
    const whileUnderWay = reads.count();
    await reads.end();
    await pass(4999);
    const justBefore = reads.count();
    await pass(1);

    expect({
      first,
      whileUnderWay,
      justBefore,
      next: reads.count(),
    }).toStrictEqual({ first: 1, whileUnderWay: 1, justBefore: 1, next: 2 });
  });

  it("tries a read that failed again once, at the next turn, never at once", async () => {
    const reads = heldReads();
    await poll(reads.read, 5000);
    await pass(5000);

    await reads.end(true);
    await pass(4999);
    const justBefore = reads.count();
    await pass(1);

    expect({ justBefore, next: reads.count() }).toStrictEqual({
      justBefore: 1,
      next: 2,
    });
  });

  it("reads nothing while the tab is hidden, and at once when it is seen again", async () => {
    const reads = heldReads();
    await poll(reads.read, 5000);

    await show("hidden");
    await pass(60_000);
    const hidden = reads.count();
    await show("visible");

    expect({ hidden, seen: reads.count() }).toStrictEqual({
      hidden: 0,
      seen: 1,
    });
  });

  it("reads nothing once nothing moves, and nothing anew while a read from before is under way", async () => {
    const reads = heldReads();
    const { pace } = await poll(reads.read, 5000);
    await pass(5000);

    // The pace changes while the read is under way.
    await pace(1000);
    await pass(5000);
    const whileUnderWay = reads.count();
    await reads.end();
    await pace(null);
    await pass(60_000);

    expect({ whileUnderWay, stopped: reads.count() }).toStrictEqual({
      whileUnderWay: 1,
      stopped: 1,
    });
  });
});
