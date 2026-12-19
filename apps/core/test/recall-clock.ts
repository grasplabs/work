import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";

import { attemptSignal } from "./test-attempts.ts";

/**
 * Hold core's clock only inside automatic recall. Connect keeps real
 * time when checking grants, so start at the moment recall begins and
 * release before the reply or any tool call. Use for serial scripted
 * turns only. turn-recall.test.ts exercises the deadlines separately.
 */
export const withRecallClock = async <T>(
  send: () => Promise<T>
): Promise<T> => {
  const signal = attemptSignal();
  if (env.TEST_RECALL_CLOCK || vi.isFakeTimers()) {
    throw new Error("Cannot run overlapping recall clocks");
  }
  let release: (() => void) | undefined;
  const hold = () => {
    signal.throwIfAborted();
    if (env.TEST_RECALL_CLOCK !== hold || release || vi.isFakeTimers()) {
      throw new Error("Cannot run overlapping recall clocks");
    }
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const restore = () => {
      // A stalled turn may finish after a later test took the clock.
      if (release === restore) {
        release = undefined;
        vi.useRealTimers();
      }
    };
    release = restore;
    return { [Symbol.dispose]: restore };
  };
  const finish = () => {
    if (env.TEST_RECALL_CLOCK === hold) {
      delete env.TEST_RECALL_CLOCK;
    }
    release?.();
    signal.removeEventListener("abort", finish);
  };
  signal.addEventListener("abort", finish, { once: true });
  env.TEST_RECALL_CLOCK = hold;
  try {
    const result = await send();
    signal.throwIfAborted();
    return result;
  } finally {
    finish();
  }
};
