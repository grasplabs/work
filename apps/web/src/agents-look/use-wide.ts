import { useSyncExternalStore } from "react";

// Whether the window has room for a teammate's details beside its thread
// and the list, with the sidebar open: only then do they stand there unasked
// (pane-styles.ts gives them their own column from that width on).

const wide = "(width >= 84rem)";

const onWidth = (changed: () => void): (() => void) => {
  const query = matchMedia(wide);
  query.addEventListener("change", changed);
  return () => {
    query.removeEventListener("change", changed);
  };
};

export const useWide = (): boolean =>
  useSyncExternalStore(
    onWidth,
    () => matchMedia(wide).matches,
    () => false
  );
