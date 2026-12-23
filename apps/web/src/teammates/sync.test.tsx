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

import { useReadAgain } from "./sync.ts";

// What is shown of teammates' work, read again. What could go wrong: how
// often it is read changes with what a read answers, and that alone reads
// it once more; or an answer about what was shown before comes in after
// what is shown now, and stands in its place.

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
    everyMs,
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

describe("reading teammates' work again", () => {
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
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => {
      root.unmount();
    });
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
});
