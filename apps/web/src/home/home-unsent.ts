import { useEffect, useEffectEvent } from "react";

import type { CoreConnection } from "../core-connection.ts";

// What a person wrote in a reply on Home and didn't send is in the tab's
// memory alone, so a reload or a closed tab loses it: the browser asks
// first, on every page, as Home keeps it while they are on another. Going
// elsewhere in Grasp asks nothing. Once their session ends nothing is
// asked either: what was theirs goes with it.

let unsent = new WeakMap<CoreConnection, () => boolean>();

/** Has `isUnsent` say whether there is a reply the person changed and didn't send. */
export const keepUnsent = (core: CoreConnection, isUnsent: () => boolean) => {
  unsent.set(core, isUnsent);
};

/** Asks nothing any more: the session ended. */
export const forgetUnsent = (): void => {
  unsent = new WeakMap();
};

/** Has the browser ask before the page goes, while `when` says so. */
export const useAsksBeforeGoing = (when: () => boolean) => {
  const ask = useEffectEvent((event: BeforeUnloadEvent) => {
    if (when()) {
      event.preventDefault();
    }
  });
  useEffect(() => {
    const going = (event: BeforeUnloadEvent) => {
      ask(event);
    };
    window.addEventListener("beforeunload", going);
    return () => {
      window.removeEventListener("beforeunload", going);
    };
  }, []);
};

/** Has the browser ask before the page goes with such a reply on it. */
export const useUnsentGuard = (core: CoreConnection) => {
  useAsksBeforeGoing(() => unsent.get(core)?.() === true);
};
