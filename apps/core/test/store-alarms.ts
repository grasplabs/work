import { onTestFinished, vi } from "vite-plus/test";

import { StoreHost } from "../src/data-stores/host.ts";

/**
 * Keeps the App stores' own alarms from handing anything over until the
 * running test ends, for one whose drains are its own: a commit that
 * starts or sends something sets its store's alarm for at once, which
 * would hand it over before the test does.
 */
export const holdStoreAlarms = (): void => {
  const held = vi.spyOn(StoreHost.prototype, "runAlarm").mockResolvedValue();
  onTestFinished(() => {
    held.mockRestore();
  });
};
