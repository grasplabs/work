import { useSyncExternalStore } from "react";

import { tellEach } from "../listeners.ts";
import type { CoreConnection } from "./core-connection.ts";
import { useCore } from "./use-core.ts";

/**
 * Something kept in this tab's memory for its connection, and so for the
 * person signed in on it: `first` until it changes, shown wherever it is
 * used as soon as it does. Nothing is stored.
 */
export const connectionStore = <T>(first: T) => {
  const byCore = new WeakMap<
    CoreConnection,
    { now: T; listeners: Set<() => void> }
  >();
  const on = (core: CoreConnection) => {
    const one = byCore.get(core) ?? { now: first, listeners: new Set() };
    byCore.set(core, one);
    return one;
  };
  return {
    /** What is kept now. */
    of: (core: CoreConnection): T => on(core).now,
    change: (core: CoreConnection, to: (was: T) => T): void => {
      const one = on(core);
      one.now = to(one.now);
      tellEach(one.listeners);
    },
    /** `part` of it, as it is now and as it changes. */
    usePart: <P>(part: (now: T) => P): P => {
      const core = useCore();
      const { listeners } = on(core);
      return useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => part(on(core).now)
      );
    },
  };
};
