import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Public } from "@grasp-os/shared/teammates";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { useCore } from "../use-core.ts";
import { followSoul } from "./follow-souls.ts";

// How what happens to a teammate's work reaches every place that shows it:
// this page, the sidebar's count, Home, and the same in other windows. A
// change tells them all, and each reads again what it shows; nothing of the
// work itself is in what is told. While a Soul works, core tells of its
// changes the same way (follow-souls.ts).

const channelName = "grasp-teammates";
type SoulId = Public["teammateId"];
type Read = () => Promise<void>;
const here = new Set<Read>();
/** The tab's own, there while anything here listens. It never hears itself. */
let channel: BroadcastChannel | undefined;

/** Has `read` told of each change, until it is called off. */
const listen = (read: Read): (() => void) => {
  if (channel === undefined) {
    channel = new BroadcastChannel(channelName);
    channel.addEventListener("message", () => {
      for (const each of here) {
        void each();
      }
    });
  }
  here.add(read);
  return () => {
    here.delete(read);
    if (here.size === 0) {
      channel?.close();
      channel = undefined;
    }
  };
};

/**
 * Tells every page and window that shows teammates' work to read it again;
 * over once what is shown here has been. `except` is the one that tells of
 * what it just read itself.
 */
export const tellDesks = async (except?: Read): Promise<void> => {
  const out = channel ?? new BroadcastChannel(channelName);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes none: it reaches this site alone
  out.postMessage("changed");
  if (out !== channel) {
    out.close();
  }
  await Promise.allSettled(
    [...here]
      .filter((read) => read !== except)
      .map(async (read) => {
        await read();
      })
  );
};

/**
 * `read`, one at a time: asked for while one is under way, it runs once
 * more after that one, which may have begun before what it is asked for.
 */
const inTurn = (read: Read) => {
  let under: Promise<void> | undefined;
  let after: Promise<void> | undefined;
  // What is shown as this begins was only just read, or is about to be.
  let endedAt = Date.now();
  const run = async (): Promise<void> => {
    if (under === undefined) {
      under = (async () => {
        try {
          await read();
        } finally {
          under = undefined;
          endedAt = Date.now();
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
  return {
    run,
    busy: () => under !== undefined,
    /** How long ago the last read ended. */
    since: () => Date.now() - endedAt,
  };
};

/** How recent a read must be for the person coming back to ask for no other: going to and fro between windows reads nothing. */
const returnMs = 15_000;

/** When something is read again though nothing here changed it. */
interface Unasked {
  /** Whenever core tells of a change in the work of these Souls. Only of those with something under way. */
  follows?: { core: CoreConnection; souls: readonly SoulId[] };
  /** Every so often, while the window is seen. Only while what is shown is about to change, or couldn't be read. */
  everyMs?: number | undefined;
  /** As the person comes back to the window or to the line, unless it was read within `returnMs`. */
  onReturn?: boolean;
}

/**
 * Runs `read` whenever the teammates' work changed, here or in another
 * window, and as `Unasked` says. Given what is read (`of`), it is read at
 * once as well, and as soon as that is something else: the read under way
 * then is `aborted`, and what it answers is of something no longer shown.
 * A read that finds a change itself tells the others of it (`tellOthers`).
 */
export const useReadAgain = (
  read: (signal: AbortSignal, tellOthers: Read) => Promise<void>,
  { everyMs, follows, onReturn = false }: Unasked,
  of?: string
): void => {
  const again = useEffectEvent(read);
  const current = useRef<ReturnType<typeof inTurn>>(undefined);
  useEffect(() => {
    const over = new AbortController();
    const turns = inTurn(async () => {
      if (!over.signal.aborted) {
        await again(over.signal, async () => {
          await tellDesks(turns.run);
        });
      }
    });
    current.current = turns;
    const deaf = listen(turns.run);
    const soon =
      of === undefined
        ? undefined
        : setTimeout(() => {
            void turns.run();
          }, 0);
    return () => {
      over.abort();
      clearTimeout(soon);
      deaf();
    };
  }, [of]);
  const core = follows?.core;
  // One text, so that the same Souls are followed once, however often it renders.
  const souls = [...new Set(follows?.souls)].toSorted().join(" ");
  useEffect(() => {
    if (core === undefined || souls === "") {
      return nothing;
    }
    const stops = souls.split(" ").map((soul) =>
      followSoul(core, teammateIdSchema.parse(soul), () => {
        void current.current?.run();
      })
    );
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }, [core, souls]);
  // How often it is read changes with what was read: that alone reads nothing.
  useEffect(() => {
    if (everyMs === undefined) {
      return nothing;
    }
    const timer = setInterval(() => {
      const turns = current.current;
      if (turns?.busy() === false && document.visibilityState === "visible") {
        void turns.run();
      }
    }, everyMs);
    return () => {
      clearInterval(timer);
    };
  }, [everyMs]);
  useEffect(() => {
    if (!onReturn) {
      return nothing;
    }
    const back = () => {
      const turns = current.current;
      if (turns?.busy() === false && turns.since() >= returnMs) {
        void turns.run();
      }
    };
    window.addEventListener("focus", back);
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("focus", back);
      window.removeEventListener("online", back);
    };
  }, [onReturn]);
};

/** How often what is being written is looked at, though core tells of it: for a telling that never came. */
export const writingMs = 15_000;

/**
 * Keeps the page as core has it, and with it the frame's counts, which are
 * read again as a page is: while Souls have something under way on it
 * (`working`), as core tells of them, else as the person comes back to it.
 */
export const usePageInStep = (working: readonly SoulId[]): void => {
  const router = useRouter();
  const core = useCore();
  useReadAgain(
    async () => {
      // Over only once what was read is on the page.
      await router.invalidate({ sync: true });
    },
    {
      everyMs: working.length > 0 ? writingMs : undefined,
      follows: { core, souls: working },
      onReturn: true,
    }
  );
};
