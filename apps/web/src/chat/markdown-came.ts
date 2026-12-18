import { useSyncExternalStore } from "react";

// Damsko fetches what draws Markdown once the first answer is drawn, and
// until then shows that answer's source as it stands, addresses and all.

let came = false;

const nothing = () => {
  // Nothing was started, so nothing stops.
};

const never = () => nothing;

/** Calls `changed` once Damsko can draw Markdown: after its own import, begun as the answer was drawn, has settled. */
const whenItComes = (changed: () => void) => {
  if (came) {
    return nothing;
  }
  let listens = true;
  const wait = async () => {
    await import("@grasp-os/ui/components/markdown");
    setTimeout(() => {
      came = true;
      if (listens) {
        changed();
      }
    }, 0);
  };
  void wait();
  return () => {
    listens = false;
  };
};

/**
 * Whether an answer's Markdown can be drawn, so its source never shows. Use
 * it beside the answer, with `asks` where what it draws depends on it.
 */
export const useMarkdownCame = (asks: boolean): boolean =>
  useSyncExternalStore(asks ? whenItComes : never, () => came);
