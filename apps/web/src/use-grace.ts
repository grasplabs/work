import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

// A change someone confirmed that waits a few seconds with Undo before it
// counts: pausing a workflow beside its name, answering what waits on
// them in Runs › Today. One rule for each: Undo takes it back; otherwise
// it goes when the seconds are over, or at once when the page goes first,
// as the yes was given. Leaving is not a quiet undo.
//
// How the page goes decides how sure that is. Another page of Grasp, or
// the card closed: sent over the tab's connection, which stays open. A
// reload or a closed tab: `beforeunload` sends it then and has the browser
// ask before leaving, which keeps the page, and its connection, while the
// change goes. A page hidden without that question (a phone's tab
// switcher, a page kept for Back): `pagehide` sends it as far as the
// connection still carries it. Core's RPC is a WebSocket alone, with no
// request a `sendBeacon` or `keepalive` fetch could make in its place.
//
// One record holds what waits and its timer (`pending`): each way it can
// go takes it, once, at once, as it happens, never waiting for the page
// to draw it. Undo clears its timer then and there, so Undo pressed as the
// last second runs out wins; a reload the person stays on, or a card
// hidden and shown again, never sends it a second time.

/** One second, in milliseconds. */
const secondMs = 1000;

interface Held<T> {
  value: T;
  left: number;
}

/** What waits, its seconds left, and the timer that counts the next. */
interface Pending<T> extends Held<T> {
  timer: ReturnType<typeof setTimeout>;
}

/** What waits in `pending`, taken, its timer stopped: none is sent twice. */
const take = <T>(pending: RefObject<Pending<T> | null>): Pending<T> | null => {
  const kept = pending.current;
  pending.current = null;
  if (kept !== null) {
    clearTimeout(kept.timer);
  }
  return kept;
};

/**
 * Holds a confirmed `value` for `seconds` before `go` sends it; `goOnLeave`
 * sends it when the page goes first, with nothing left to show the
 * outcome on. `left` counts the seconds while one is held.
 */
export const useGrace = <T>({
  seconds,
  go,
  goOnLeave,
}: {
  seconds: number;
  go: (value: T) => void;
  goOnLeave: (value: T) => void;
}) => {
  // What the page shows of it: drawn from the record, never read for it.
  const [held, setHeld] = useState<Held<T> | null>(null);
  const pending = useRef<Pending<T> | null>(null);
  const sends = useRef({ go, goOnLeave });

  useEffect(() => {
    sends.current = { go, goOnLeave };
  });

  /** A second of `record` over: the next counted, or, after the last, it goes. */
  const tick = (record: Pending<T>): void => {
    // Taken meanwhile (Undo, the page going): nothing more of it.
    if (pending.current !== record) {
      return;
    }
    if (record.left > 1) {
      record.left -= 1;
      record.timer = setTimeout(() => {
        tick(record);
      }, secondMs);
      setHeld({ value: record.value, left: record.left });
      return;
    }
    take(pending);
    setHeld(null);
    sends.current.go(record.value);
  };

  useEffect(() => {
    // A reload or a closed tab: sent now, as on any page that stays, and
    // the browser asks first, so the page lasts while it goes.
    const asked = (event: BeforeUnloadEvent): void => {
      const kept = take(pending);
      if (kept === null) {
        return;
      }
      setHeld(null);
      sends.current.go(kept.value);
      event.preventDefault();
    };
    // Hidden with no question asked: sent as the page goes.
    const hidden = (): void => {
      const kept = take(pending);
      if (kept === null) {
        return;
      }
      setHeld(null);
      sends.current.goOnLeave(kept.value);
    };
    addEventListener("beforeunload", asked);
    addEventListener("pagehide", hidden);
    return () => {
      removeEventListener("beforeunload", asked);
      removeEventListener("pagehide", hidden);
      // Another page of Grasp, or the card closed or hidden.
      const kept = take(pending);
      if (kept !== null) {
        setHeld(null);
        sends.current.goOnLeave(kept.value);
      }
    };
  }, []);

  const hold = (value: T): void => {
    // One at a time: one held before is let go, unsent.
    take(pending);
    const record: Pending<T> = {
      value,
      left: seconds,
      timer: setTimeout(() => {
        tick(record);
      }, secondMs),
    };
    pending.current = record;
    setHeld({ value, left: seconds });
  };
  const undo = (): void => {
    take(pending);
    setHeld(null);
  };
  return { held, hold, undo };
};
