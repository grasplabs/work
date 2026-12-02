/**
 * How a page follows what moves on by itself (a Setup through its
 * setting up or a deploy, Platform's channels through a rollout): it
 * reads again at its pace, one read at a time, never while the tab is
 * hidden, and not at all once nothing moves.
 */
import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Calls `read` `everyMs` after the last read ended, whether it worked or
 * failed, while the tab is seen; never while `everyMs` is null (nothing
 * moves: done, failed, or waiting on a person). Only one read at a time,
 * however long one takes: a read that failed is tried again at the next
 * turn, never at once. A pace that changes while a read is under way
 * counts from the change, so the next read may come sooner after that
 * one ended. A hidden tab reads nothing, and reads at once when it is
 * seen again: a tab left open through a rollout shows where it stands on
 * coming back to it.
 */
export const usePoll = (
  read: () => Promise<void>,
  everyMs: number | null
): void => {
  const onRead = useEffectEvent(read);
  // Whether a read is under way, across a change of pace: a read begun at
  // the pace before still counts.
  const reading = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // One read, unless one is under way.
    const readOnce = async () => {
      if (reading.current) {
        return;
      }
      reading.current = true;
      try {
        await onRead();
      } catch {
        // What shows stays as it is: the next turn tries again.
      }
      reading.current = false;
    };
    // The next read, `after` ms from now: none while nothing moves or the
    // tab is hidden. Each turn waits for the read before it to end.
    const turn = (after: number) => {
      clearTimeout(timer);
      timer =
        everyMs === null || document.visibilityState === "hidden"
          ? undefined
          : setTimeout(() => {
              timer = undefined;
              void (async () => {
                await readOnce();
                if (!stopped) {
                  turn(everyMs);
                }
              })();
            }, after);
    };
    // Hidden, the next read waits; seen again, it reads at once, unless
    // one is under way or already due.
    const seen = () => {
      if (
        document.visibilityState === "hidden" ||
        (timer === undefined && !reading.current)
      ) {
        turn(0);
      }
    };
    turn(everyMs ?? 0);
    document.addEventListener("visibilitychange", seen);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [everyMs]);
};
