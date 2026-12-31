// @vitest-environment happy-dom
import { internalErrors } from "@grasp-os/shared/errors";
import type { Card } from "@grasp-os/shared/teammates";
import { teammateErrors } from "@grasp-os/shared/teammates";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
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
import { tellDesks, useReadAgain, waitingMs, writingMs } from "./sync.ts";
import { useDraft } from "./use-draft.ts";
import type { DraftRead } from "./use-draft.ts";

// One draft followed while it is open, over the tab's connection to a fake
// core. What could go wrong: an open tab asks core about it for ever,
// though nothing is being written; someone else finishes it and the person
// comes back to it as it was; or a draft that finds itself changed has
// itself read once more.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Longer than any read asked for as the person comes back needs to wait. */
const aWhile = 15_000;

const key = {
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Card["teammateId"],
  generation: 1,
  draftId: "tmdraft_0b5d2bd2-7b07-402d-8000-000000000001",
};

// Core's side, and what was seen of it: each test starts them anew.
let state: Card["state"] = "review";
/** Which its Soul is at: the page goes on saying the first. */
let generation = 1;
let delivery: Card["delivery"];
let failureCode: Card["failureCode"] = null;
let failure: Error | undefined;
let read: DraftRead | undefined;
let reads = 0;
/** How often the page was read. */
let pages = 0;
/** How often what else shows teammates' work was told to read again. */
let told = 0;
const settled: Card["state"][] = [];

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const comeBack = async () => {
  window.dispatchEvent(new Event("focus"));
  await pass(0);
};

/** How many reads `during` brings. */
const readsOver = async (during: () => Promise<void>) => {
  const before = reads;
  await during();
  return reads - before;
};

describe(useDraft, () => {
  let root: Root;

  const open = async ({ seen = true }: { seen?: boolean } = {}) => {
    const core = tabOn({
      teammates: {
        draft: async (input: typeof key) => {
          reads += 1;
          if (input.generation !== generation) {
            throw teammateErrors.create("teammate.conflict");
          }
          if (failure !== undefined) {
            throw failure;
          }
          return await Promise.resolve({
            ...key,
            generation,
            state,
            delivery,
            failureCode,
          });
        },
        get: async () => await Promise.resolve({ generation }),
      },
    });
    const Shown = () => {
      const now = useDraft(
        key,
        (card) => {
          settled.push(card.state);
        },
        seen
      );
      useEffect(() => {
        read = now;
      });
      useReadAgain(async () => {
        told += 1;
        await Promise.resolve();
      }, {});
      return null;
    };
    const router = createRouter({
      routeTree: createRootRoute({
        component: Shown,
        loader: () => {
          pages += 1;
        },
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      context: { core },
    });
    await act(async () => {
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    await pass(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    root = createRoot(document.createElement("div"));
    state = "review";
    delivery = undefined;
    failureCode = null;
    failure = undefined;
    read = undefined;
    generation = 1;
    reads = 0;
    pages = 0;
    told = 0;
    settled.length = 0;
  });
  afterEach(() => {
    act(() => {
      root.unmount();
    });
    vi.useRealTimers();
  });

  it("looks at one being written every so often, and no more once it is written", async () => {
    state = "writing";
    await open();
    expect(reads).toBe(1);
    await pass(writingMs);
    await pass(writingMs);
    expect(reads).toBe(3);

    state = "review";
    await pass(writingMs);
    // It says so to the rest of the page, and isn't read once more for it itself.
    expect({ state: read?.card?.state, reads, told }).toStrictEqual({
      state: "review",
      reads: 4,
      told: 1,
    });
    await pass(10 * 60_000);
    expect(reads).toBe(4);
  });

  it("looks at one that says what it waits for every minute instead, and at once when the person comes back or acts", async () => {
    state = "writing";
    failureCode = "model.provider_unavailable";
    await open();
    expect(reads).toBe(1);
    await pass(waitingMs - 1);
    expect(reads).toBe(1);
    await pass(1);
    expect(reads).toBe(2);

    await pass(aWhile);
    await expect(readsOver(comeBack)).resolves.toBe(1);
    await expect(
      readsOver(async () => {
        await act(async () => {
          await tellDesks();
        });
      })
    ).resolves.toBe(1);
  });

  it("follows one on its way out every second, whatever the clock here says, until it is over", async () => {
    // Long past by this clock, which may be wrong: core says when it is over.
    delivery = { state: "queued", sendAt: "2020-01-01T00:00:00.000Z" };
    await open();
    await pass(3000);
    expect({ reads, told }).toStrictEqual({ reads: 4, told: 0 });

    delivery = { state: "sending" };
    await pass(1000);
    expect(told).toBe(1);
    state = "done";
    delivery = { state: "sent" };
    await pass(1000);
    const over = reads;
    await pass(10 * 60_000);
    expect({ settled, told, after: reads - over }).toStrictEqual({
      settled: ["done"],
      told: 2,
      after: 0,
    });
  });

  it("slows a reply that keeps going after Undo's seconds, and still reads on return", async () => {
    delivery = { state: "queued", sendAt: "2020-01-01T00:00:00.000Z" };
    await open();
    const fast = await readsOver(async () => {
      await pass(9000);
    });
    await pass(1000);
    const slow = await readsOver(async () => {
      await pass(60_000);
    });
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    let whileAway = 0;
    let onReturn = 0;
    try {
      whileAway = await readsOver(async () => {
        await pass(aWhile);
      });
      hidden.mockReturnValue("visible");
      onReturn = await readsOver(comeBack);
    } finally {
      hidden.mockRestore();
    }
    state = "done";
    delivery = { state: "sent" };
    await pass(aWhile);
    const after = await readsOver(async () => {
      await pass(10 * aWhile);
    });
    expect({ fast, slow, whileAway, onReturn, after }).toStrictEqual({
      fast: 9,
      slow: 4,
      whileAway: 0,
      onReturn: 1,
      after: 0,
    });
  });

  it("reads one that waits again as the person comes back after a while, and not as they go to and fro", async () => {
    await open();
    await pass(aWhile - 1);
    const toAndFro = await readsOver(comeBack);
    await pass(1);

    // A backup finished it meanwhile, somewhere else.
    state = "done";
    await expect(readsOver(comeBack)).resolves.toBe(1);

    // Settled, it only hears of changes.
    await pass(10 * aWhile);
    await expect(readsOver(comeBack)).resolves.toBe(0);
    state = "review";
    await expect(
      readsOver(async () => {
        await act(async () => {
          await tellDesks();
        });
      })
    ).resolves.toBe(1);
    expect({ settled, toAndFro, state: read?.card?.state }).toStrictEqual({
      settled: ["done"],
      toAndFro: 0,
      state: "review",
    });
  });

  it("asks no more about one that is gone", async () => {
    failure = teammateErrors.create("teammate.not_found");
    await open();
    expect(read?.gone).toBeTruthy();
    await pass(10 * aWhile);
    await comeBack();
    expect(reads).toBe(1);
  });

  it("follows one whose Soul changed under who it is now, and has the page read once, until it isn't the person's to check", async () => {
    await open();
    generation = 2;
    await pass(aWhile);
    // Asked for under the old one, then the new; from then on under the new alone.
    const found = await readsOver(comeBack);
    await pass(aWhile);
    const later = await readsOver(comeBack);
    expect({ found, later, pages, gone: read?.gone }).toStrictEqual({
      found: 2,
      later: 1,
      pages: 2,
      gone: false,
    });

    // It changes again just as it is asked for: that is tried again, what was read staying.
    generation = 3;
    failure = teammateErrors.create("teammate.conflict");
    await pass(aWhile);
    await comeBack();
    expect(read).toMatchObject({ card: { generation: 2 }, gone: false });
    expect(read?.failed).toBeDefined();

    failure = teammateErrors.create("teammate.forbidden");
    await pass(aWhile);
    expect(read?.gone).toBeTruthy();
  });

  it("tries one that couldn't be read again until it is, what was read staying", async () => {
    await open();
    await pass(aWhile);
    failure = internalErrors.create("internal.unexpected");
    await comeBack();
    expect(read).toMatchObject({ card: { state: "review" } });
    expect(read?.failed).toBeDefined();

    failure = undefined;
    await pass(aWhile);
    expect(read?.failed).toBeUndefined();
    await expect(
      readsOver(async () => {
        await pass(10 * aWhile);
      })
    ).resolves.toBe(0);
  });

  it("reads nothing of one that hasn't been seen, whatever is told", async () => {
    await open({ seen: false });
    await pass(10 * aWhile);
    await comeBack();
    await act(async () => {
      await tellDesks();
    });
    expect(reads).toBe(0);
  });
});
