// The run object's one alarm, shared: by the run (its wake, its watchdog,
// its purge), the notifications its host hasn't taken (delivery.ts), the
// tombstones of runs removed before it, and what the host needs it for
// itself. The run object (run.ts) sets every alarm through the storage
// `sharingAlarm` gives it, so nothing it does moves one of the others.
import { nextTombstoneExpiry } from "./journal.ts";
import { clockOffsetOf, runAlarmOf } from "./run-time.ts";

/** The earlier of two times an alarm is wanted at, either of which may be none. */
export const earlier = (a: number | null, b: number | null): number | null => {
  if (a === null || b === null) {
    return a ?? b;
  }
  return Math.min(a, b);
};

/**
 * The object's storage, with its one alarm shared by the run, the
 * notifications its host hasn't taken (notifications.ts) and the object's
 * tombstones: every alarm the engine sets is moved to the next of those
 * obligations when that comes first, and an alarm it deletes is left at
 * it while one is left. So a run created under an ID after another was
 * deleted, whatever it does (runs, waits, pauses, ends), never keeps a
 * tombstone past its horizon, nor a notification from its host; alarm()
 * does what is due, then the run's own work. `written` is called after
 * each transaction commits, so subscriptions waiting for the next event
 * read again and notifications go out: every write that changes the
 * run's state after its creation is one. Everything else is the storage's
 * own, failures included.
 */
export const sharingAlarm = (
  storage: DurableObjectStorage,
  horizon: () => number,
  notifyObligation: () => number | null,
  written: () => void
): DurableObjectStorage => {
  const obligation = (): number | null =>
    earlier(nextTombstoneExpiry(storage.sql, horizon()), notifyObligation());
  const earliest = (time: number | Date): number => {
    const at = typeof time === "number" ? time : time.getTime();
    const other = obligation();
    return other === null ? at : Math.min(at, other);
  };
  return new Proxy(storage, {
    get: (target, property) => {
      if (property === "transactionSync") {
        return <T>(closure: () => T): T => {
          const result = target.transactionSync(closure);
          written();
          return result;
        };
      }
      // Times the engine sets and reads are the run's (run-time.ts); the
      // object's alarm is on the wall clock.
      if (property === "setAlarm") {
        return async (time: number | Date): Promise<void> => {
          // Read with no await before the call: the same turn as the
          // write it goes with.
          await target.setAlarm(earliest(time) - clockOffsetOf(target));
        };
      }
      if (property === "getAlarm") {
        return async () => await runAlarmOf(target);
      }
      if (property === "deleteAlarm") {
        return async (): Promise<void> => {
          const other = obligation();
          await (other === null
            ? target.deleteAlarm()
            : target.setAlarm(other - clockOffsetOf(target)));
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });
};
