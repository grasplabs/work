import { act } from "react";
import { vi } from "vite-plus/test";

/**
 * Has the page scroll only when told: `reachEnd` brings the end of what a
 * long list has drawn (hooks/use-drawn.tsx) near the view. Undone with
 * `vi.unstubAllGlobals`.
 */
export const scrolledByHand = (): { reachEnd: () => Promise<void> } => {
  const watching = new Set<() => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly #near: () => void;
      constructor(heard: (entries: { isIntersecting: boolean }[]) => void) {
        this.#near = () => {
          // Away and then near in one go, as a busy page hears of them.
          heard([{ isIntersecting: false }, { isIntersecting: true }]);
        };
      }
      observe(): void {
        watching.add(this.#near);
      }
      disconnect(): void {
        watching.delete(this.#near);
      }
    }
  );
  return {
    reachEnd: async () => {
      await act(async () => {
        for (const near of watching) {
          near();
        }
        await Promise.resolve();
      });
    },
  };
};
