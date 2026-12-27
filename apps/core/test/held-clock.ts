import { vi } from "vite-plus/test";

/**
 * Holds the date still until disposed, so no reading of a session ages
 * (rpc/session-check.ts `sessionRecheckMs`): whatever a test then sees change
 * was told, never found by a reading running out.
 */
export const heldClock = (): Disposable => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  return {
    [Symbol.dispose]: () => {
      vi.useRealTimers();
    },
  };
};
