import { env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";

import { setAlarmTimeOverride } from "./reset-storage.ts";

/** The configured `DATA_STORES` namespace, captured before any test wraps `env`. */
const dataStores = env.DATA_STORES;

/** Real wall-clock `Date.now`, unaffected by fake timers. */
const wallNow = Date.now;

/** How far ahead held store alarms are deferred so they never fire on their own. */
const heldAlarmMs = 60 * 60 * 1000;

let held = 0;

const deferStoreAlarm = (
  namespace: DurableObjectNamespace,
  at: number
): number =>
  namespace === dataStores
    ? Math.max(at, wallNow() + heldAlarmMs, Date.now() + heldAlarmMs)
    : at;

/**
 * Holds App store alarms at the storage scheduling boundary until the
 * running test ends, for tests whose drains are their own: a commit that
 * starts or sends something sets its store's alarm for at once, which
 * would fire before the test's own drain or `runDurableObjectAlarm`.
 * Holding at `setAlarm` keeps the real `DataStore.alarm` and drain path
 * intact when a test fires the alarm explicitly.
 */
export const holdStoreAlarms = (): void => {
  held += 1;
  setAlarmTimeOverride(deferStoreAlarm);
  let released = false;
  onTestFinished(() => {
    if (released) {
      return;
    }
    released = true;
    held = Math.max(0, held - 1);
    if (held === 0) {
      setAlarmTimeOverride(undefined);
    }
  });
};
