import { useSyncExternalStore } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { tellEach } from "../listeners.ts";
import { useCore } from "../use-core.ts";

// What a person wrote on the teammates' pages and nobody has yet: a request
// half written, a draft in their own words, a teammate half made. It stays
// while they go about Grasp, for the tab's connection and so for the person
// signed in on it, and leaving the page itself asks first. It is in this
// tab's memory alone: nothing is stored, and no address says any of it.

interface Kept {
  words: Map<string, unknown>;
  listeners: Set<() => void>;
}

const byCore = new WeakMap<CoreConnection, Kept>();
/** What would be lost with the tab, by name. */
const unsaved = new Set<string>();

const ask = (event: BeforeUnloadEvent) => {
  event.preventDefault();
};

/** Has the browser ask before the page goes, for as long as something would be lost. */
const guard = (name: string, holds: boolean) => {
  if (holds) {
    unsaved.add(name);
  } else {
    unsaved.delete(name);
  }
  // Adding the same listener again changes nothing.
  if (unsaved.size > 0) {
    window.addEventListener("beforeunload", ask);
  } else {
    window.removeEventListener("beforeunload", ask);
  }
};

const keptOn = (core: CoreConnection): Kept => {
  let one = byCore.get(core);
  if (one === undefined) {
    one = { words: new Map(), listeners: new Set() };
    byCore.set(core, one);
  }
  return one;
};

/**
 * Keeps `value` under `name`; `undefined` forgets it. `safe`: it is
 * somewhere else as well (copied, say), so leaving the page loses nothing.
 */
export const keep = (
  core: CoreConnection,
  name: string,
  value?: unknown,
  safe = false
): void => {
  const { words, listeners } = keptOn(core);
  if (value === undefined) {
    words.delete(name);
  } else {
    words.set(name, value);
  }
  guard(name, value !== undefined && !safe);
  tellEach(listeners);
};

/** The name of `what` of a teammate's, for `forget` to find it by. */
export const ofTeammate = (teammateId: string, what: string): string =>
  `${teammateId} ${what}`;

/**
 * Forgets what was kept of a teammate's, as it is deleted; given `to`,
 * only what was written to that address, as its data is removed.
 */
export const forget = (
  core: CoreConnection,
  teammateId: string,
  to?: string
): void => {
  for (const [name, value] of keptOn(core).words) {
    const about =
      typeof value === "object" && value !== null && "to" in value
        ? value.to
        : undefined;
    if (
      name.startsWith(ofTeammate(teammateId, "")) &&
      (to === undefined || about === to)
    ) {
      keep(core, name);
    }
  }
};

/** What is kept under `name` now. */
export const keptAs = (core: CoreConnection, name: string): unknown =>
  keptOn(core).words.get(name);

/** What is kept under `name`, and what keeps it. A name belongs to one kind of value. */
export const useKept = <T>(
  name: string
): [T | undefined, (value: T | undefined, safe?: boolean) => void] => {
  const core = useCore();
  const { listeners } = keptOn(core);
  const value = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => keptAs(core, name)
  );
  return [
    // SAFETY: a name belongs to one kind of value, so it is what was kept under it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    value as T | undefined,
    (next, safe) => {
      keep(core, name, next, safe);
    },
  ];
};
