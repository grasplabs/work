import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { frameChanged } from "../frame/frame-read.ts";

// How what happens to a teammate's work reaches every place that shows it:
// this page, the sidebar's count, Home, and the same in other windows. A
// change tells them all, and each reads again what it shows; nothing of the
// work itself is in what is told.

const channelName = "grasp-teammates";
const here = new Set<() => void>();

/** Tells every page and window that shows teammates' work to read it again. */
export const tellDesks = (): void => {
  const channel = new BroadcastChannel(channelName);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes none: it reaches this site alone
  channel.postMessage("changed");
  channel.close();
  for (const read of here) {
    read();
  }
};

/**
 * Runs `read` whenever the teammates' work changed, here or in another
 * window, as the person comes back to the window or the line, and every
 * `everyMs`. Given what is read (`of`), it is read at once as well, and
 * as soon as that is something else.
 */
export const useReadAgain = (
  read: () => void,
  everyMs: number,
  of?: string
): void => {
  const again = useEffectEvent(read);
  useEffect(() => {
    const run = () => {
      again();
    };
    const channel = new BroadcastChannel(channelName);
    channel.addEventListener("message", run);
    here.add(run);
    window.addEventListener("focus", run);
    window.addEventListener("online", run);
    const timer = setInterval(run, everyMs);
    const soon = of === undefined ? undefined : setTimeout(run, 0);
    return () => {
      clearTimeout(soon);
      channel.close();
      here.delete(run);
      window.removeEventListener("focus", run);
      window.removeEventListener("online", run);
      clearInterval(timer);
    };
  }, [everyMs, of]);
};

/** How often a page about teammates reads itself again while nothing is told, and while something is being written. */
const quietMs = 60_000;
export const writingMs = 2500;

/** Keeps the page, and the frame's counts, as core has them; more closely while something on it is being written. */
export const usePageInStep = (writing: boolean): void => {
  const router = useRouter();
  useReadAgain(
    () => {
      frameChanged();
      void router.invalidate();
    },
    writing ? writingMs : quietMs
  );
};
