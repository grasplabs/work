import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";

// How what happens to a teammate's work reaches every place that shows it:
// this page, the sidebar's count, Home, and the same in other windows. A
// change tells them all, and each reads again what it shows; nothing of the
// work itself is in what is told.

const channelName = "grasp-teammates";
const here = new Set<() => Promise<void>>();
/** This window among those told: a channel reaches the window that speaks as well, which reads by itself. */
const thisWindow = crypto.randomUUID();

/**
 * Tells every page and window that shows teammates' work to read it again;
 * over once what is shown here has been.
 */
export const tellDesks = async (): Promise<void> => {
  const channel = new BroadcastChannel(channelName);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes none: it reaches this site alone
  channel.postMessage(thisWindow);
  channel.close();
  await Promise.allSettled(
    [...here].map(async (read) => {
      await read();
    })
  );
};

/**
 * `read`, one at a time: asked for while one is under way, it runs once
 * more after that one, which may have begun before what it is asked for.
 */
const inTurn = (read: () => Promise<void>) => {
  let under: Promise<void> | undefined;
  let after: Promise<void> | undefined;
  const run = async (): Promise<void> => {
    if (under === undefined) {
      under = (async () => {
        try {
          await read();
        } finally {
          under = undefined;
        }
      })();
      await under;
      return;
    }
    after ??= (async () => {
      await Promise.allSettled([under]);
      after = undefined;
      await run();
    })();
    await after;
  };
  return { run, busy: () => under !== undefined };
};

/**
 * Runs `read` whenever the teammates' work changed, here or in another
 * window, and unless `everyMs` is none, every so often while the window
 * is seen, and as the person comes back to it or to the line. Given what
 * is read (`of`), it is read at once as well, and as soon as that is
 * something else: the read under way then is `aborted`, and what it
 * answers is of something no longer shown.
 */
export const useReadAgain = (
  read: (signal: AbortSignal) => Promise<void>,
  everyMs: number | undefined,
  of?: string
): void => {
  const again = useEffectEvent(read);
  const current = useRef<ReturnType<typeof inTurn>>(undefined);
  useEffect(() => {
    const over = new AbortController();
    const turns = inTurn(async () => {
      if (!over.signal.aborted) {
        await again(over.signal);
      }
    });
    current.current = turns;
    const run = () => {
      void turns.run();
    };
    const channel = new BroadcastChannel(channelName);
    channel.addEventListener("message", ({ data }) => {
      if (data !== thisWindow) {
        run();
      }
    });
    here.add(turns.run);
    const soon = of === undefined ? undefined : setTimeout(run, 0);
    return () => {
      over.abort();
      clearTimeout(soon);
      channel.close();
      here.delete(turns.run);
    };
  }, [of]);
  // How often it is read changes with what was read: that alone reads nothing.
  useEffect(() => {
    const run = () => {
      void current.current?.run();
    };
    const look = () => {
      if (
        current.current?.busy() !== true &&
        document.visibilityState === "visible"
      ) {
        run();
      }
    };
    const timer =
      everyMs === undefined ? undefined : setInterval(look, everyMs);
    if (everyMs !== undefined) {
      window.addEventListener("focus", run);
      window.addEventListener("online", run);
    }
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", run);
      window.removeEventListener("online", run);
    };
  }, [everyMs]);
};

/** How often a page about teammates reads itself again while nothing is told, and while something is being written. */
const quietMs = 60_000;
export const writingMs = 2500;

/**
 * Keeps the page as core has it, and with it the frame's counts, which are
 * read again as a page is: more closely while something on it is being
 * written. A page with nothing of teammates on it (`shows` false) only
 * hears of changes.
 */
export const usePageInStep = (writing: boolean, shows = true): void => {
  const router = useRouter();
  const everyMs = writing ? writingMs : quietMs;
  useReadAgain(
    async () => {
      // Over only once what was read is on the page.
      await router.invalidate({ sync: true });
    },
    shows ? everyMs : undefined
  );
};
