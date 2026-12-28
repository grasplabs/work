import { useSyncExternalStore } from "react";

/**
 * Whether the tab is shown now, followed as it changes; never on the
 * server. Read again on `pageshow` too, for a browser that restores a page
 * kept for Back without saying it is shown (`visibilitychange`), as the
 * tab's connection does (core/core-connection.ts).
 */
export const useTabShown = (): boolean =>
  useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      window.addEventListener("pageshow", onChange);
      return () => {
        document.removeEventListener("visibilitychange", onChange);
        window.removeEventListener("pageshow", onChange);
      };
    },
    () => document.visibilityState === "visible",
    () => false
  );
