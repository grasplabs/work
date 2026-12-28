import { useRouter } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";

import { frameReadMs } from "../core/core-connection.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { hasNotLoaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { tellEach } from "../listeners.ts";

// What the frame shows of core's (the sidebar's counts, the organization's
// name, the AI providers' banner, the chat dock's models): one answer per
// read on each of the tab's connections, kept here as the chat list keeps
// its own (chat/list/chat-list.ts). Whatever reads it writes it, and every part
// that shows it sees it at once: a loader before the frame first shows
// (frame/frame-entered.ts), a part's own rules after that, a rename.
// Stale while it fails: a read that fails after one that loaded leaves
// what loaded shown, beside the failure, until a read loads again; only a
// read that never loaded shows as failed.

/**
 * A read of something the frame shows, kept on each connection under its
 * `name`: one name, one read, defined once (not per person or render),
 * as what differs per person is the connection.
 */
export interface FrameRead<T> {
  name: string;
  read: (core: CoreConnection) => Promise<T>;
}

/** What one read last answered on one connection. */
interface Kept {
  /** Whether it answered since it was last forgotten. */
  answered: boolean;
  /** What is shown: the last answer that loaded, else the last answer. */
  value: unknown;
  /** Whether the last answer didn't load (shown or not). */
  failed: boolean;
  /** When the read whose answer is held began. */
  at: number;
  /** Reads begun, and what was written: only the newest one's answer is kept. */
  begun: number;
  /** The newest read, while it is under way. */
  reading?: Promise<void>;
  /** Whether the change being told now has it read already, for another part that shows it. */
  told: boolean;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
}

const kept = new WeakMap<CoreConnection, Map<string, Kept>>();

const keptOf = (core: CoreConnection, name: string): Kept => {
  let reads = kept.get(core);
  if (reads === undefined) {
    reads = new Map();
    kept.set(core, reads);
  }
  let one = reads.get(name);
  if (one === undefined) {
    const listeners = new Set<() => void>();
    one = {
      answered: false,
      value: undefined,
      failed: false,
      at: Number.NEGATIVE_INFINITY,
      begun: 0,
      told: false,
      listeners,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    reads.set(name, one);
  }
  return one;
};

/** Holds `value` as answered (or forgets what was answered), unshown yet. */
const hold = (one: Kept, answered: boolean, value?: unknown): void => {
  const failed = answered && hasNotLoaded(value);
  // What loaded stays shown through a failure after it.
  const loaded = one.answered && !hasNotLoaded(one.value);
  if (!(failed && loaded)) {
    one.value = value;
  }
  one.answered = answered;
  one.failed = failed;
};

/** Waits for the newest read under way, following each begun while it waits. */
const newest = async (one: Kept): Promise<void> => {
  let waited: Promise<void> | undefined;
  while (one.reading !== undefined && one.reading !== waited) {
    waited = one.reading;
    // oxlint-disable-next-line no-await-in-loop -- each newer read in turn
    await waited;
  }
};

/**
 * Keeps `value` as what `frameRead` answers on `core`, as a rename saved
 * on the page says it: a read begun before it doesn't undo it.
 */
export const keepRead = <T>(
  core: CoreConnection,
  { name }: FrameRead<T>,
  value: T
): void => {
  const one = keptOf(core, name);
  one.begun += 1;
  delete one.reading;
  hold(one, true, value);
  one.at = Date.now();
  tellEach(one.listeners);
};

/**
 * Reads `frameRead` on `core` now, keeping its answer unless a newer read
 * was begun; resolves once the newest read answered.
 */
export const readNow = async <T>(
  core: CoreConnection,
  { name, read }: FrameRead<T>
): Promise<void> => {
  const one = keptOf(core, name);
  one.begun += 1;
  const mine = one.begun;
  const began = Date.now();
  one.reading = (async () => {
    let answered = false;
    try {
      const answer = await read(core);
      if (mine === one.begun) {
        hold(one, true, answer);
        one.at = began;
        answered = true;
      }
    } catch {
      // Nothing answered: what was shown stays, and the next read asks
      // again; the read stands as failed until one answers.
      if (mine === one.begun && !one.failed) {
        one.failed = true;
        answered = true;
      }
    } finally {
      if (mine === one.begun) {
        delete one.reading;
      }
    }
    if (answered) {
      tellEach(one.listeners);
    }
  })();
  await newest(one);
};

/**
 * Reads `frameRead` on `core` unless its last answer loaded, from a read
 * begun less than `ms` ago; else waits for the newest read under way:
 * what a loader awaits, and a part as it mounts. A read whose last answer
 * didn't load is read again.
 */
export const readUnlessFresh = async <T>(
  core: CoreConnection,
  frameRead: FrameRead<T>,
  ms = frameReadMs
): Promise<void> => {
  const one = keptOf(core, frameRead.name);
  const fresh = one.answered && !one.failed && Date.now() - one.at < ms;
  if (!fresh) {
    await (one.reading === undefined ? readNow(core, frameRead) : newest(one));
  }
};

/** What `frameRead` last answered on `core`, as it changes; nothing before. */
export const useKept = <T>(
  core: CoreConnection,
  { name }: FrameRead<T>
): T | undefined => {
  const one = keptOf(core, name);
  const value = useSyncExternalStore(one.subscribe, () => one.value);
  // SAFETY: kept under its read's name, so what that read answered, or nothing yet.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return value as T | undefined;
};

/**
 * Reads `frameRead` on `core` again after a change: once, however many
 * parts that show it are told of that change together.
 */
const readAfterChange = <T>(
  core: CoreConnection,
  frameRead: FrameRead<T>
): void => {
  const one = keptOf(core, frameRead.name);
  if (one.told) {
    return;
  }
  one.told = true;
  queueMicrotask(() => {
    one.told = false;
  });
  void readNow(core, frameRead);
};

/** How long after a read that failed it is tried again by itself, in ms, and how long after each time that failed too. */
const triesAfter = [5000, 10_000, 20_000, 40_000, 80_000];

const nothing = (): void => {
  // It loaded: there is nothing to stop.
};

/** Reads `frameRead` again after each of the pauses, until one answers or `left`. */
const tryAgain = async <T>(
  core: CoreConnection,
  frameRead: FrameRead<T>,
  left: AbortSignal
): Promise<void> => {
  for (const pause of triesAfter) {
    const { promise: paused, resolve } = Promise.withResolvers<true>();
    setTimeout(() => {
      resolve(true);
    }, pause);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await paused;
    if (left.aborted) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await readUnlessFresh(core, frameRead);
  }
};

/**
 * Reads `frameRead` again by itself while its last read failed, with a
 * longer pause each time: a slow start isn't left to the person to press
 * away. After the last pause it waits for them, or for the next page.
 */
const useTriedAgain = (
  core: CoreConnection,
  frameRead: FrameRead<unknown>,
  failed: boolean
): void => {
  useEffect(() => {
    if (!failed) {
      return nothing;
    }
    const left = new AbortController();
    void tryAgain(core, frameRead, left.signal);
    return () => {
      left.abort();
    };
  }, [core, frameRead, failed]);
};

/** Every frame read shown now, each told to read again. */
const readers = new Set<() => void>();

/**
 * Has every frame read read again now: for a page whose own read changed
 * what the frame shows, with no change for the router to read again after
 * (the inbox marks the notifications it shows read, and the nav's count
 * goes with them).
 */
export const frameChanged = (): void => {
  for (const reader of readers) {
    reader();
  }
};

/**
 * What the frame reads for itself beside every page (the sidebar's counts,
 * the chat dock's models): read as it is shown unless read less than
 * {@link frameReadMs} ago; again after a change on a page (the router
 * reads that page again, its address unchanged), unless that page read or
 * kept it meanwhile ({@link keepRead}), or when a page's own
 * read changed it ({@link frameChanged}); and on the way to another page
 * once what was read is older than that, or didn't load. Not on every
 * click: a page of its own reads what it shows. `readAgain` forgets what
 * was read and reads it now, as after core was out of reach. One that
 * failed is tried again by itself for a while ({@link useTriedAgain}).
 * `failed` while its last read didn't load or answer at all.
 */
export const useFrameRead = <T>(
  frameRead: FrameRead<T>
): { value: T | undefined; failed: boolean; readAgain: () => void } => {
  const router = useRouter();
  const core = useCore();
  const value = useKept(core, frameRead);
  const one = keptOf(core, frameRead.name);
  const failed = useSyncExternalStore(one.subscribe, () => one.failed);
  useEffect(() => {
    void readUnlessFresh(core, frameRead);
    const told = (): void => {
      readAfterChange(core, frameRead);
    };
    readers.add(told);
    // Where its reads stood as the page began to load.
    let { begun } = one;
    const unsubscribeLoad = router.subscribe("onBeforeLoad", () => {
      ({ begun } = one);
    });
    // Not when only the search changes, as a filter typed into does.
    const unsubscribe = router.subscribe(
      "onResolved",
      ({ pathChanged, hrefChanged }) => {
        if (!hrefChanged) {
          if (one.begun === begun || one.failed) {
            told();
          }
        } else if (pathChanged) {
          void readUnlessFresh(core, frameRead);
        }
      }
    );
    return () => {
      unsubscribeLoad();
      unsubscribe();
      readers.delete(told);
    };
  }, [router, core, frameRead, one]);
  useTriedAgain(core, frameRead, failed);
  return {
    value,
    failed,
    readAgain: () => {
      hold(one, false);
      tellEach(one.listeners);
      void readNow(core, frameRead);
    },
  };
};
