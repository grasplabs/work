import { connectionStore } from "../core/connection-store.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { askBeforeGoing, forgetUnsaved } from "../unsaved.ts";

// What a person wrote on the teammates' pages and nobody has yet: a request
// half written, a draft in their own words, a teammate half made. It stays
// while they go about Grasp, for the tab's connection and so for the person
// signed in on it, and leaving the page itself asks first. It is in this
// tab's memory alone: nothing is stored, and no address says any of it.

const words = connectionStore<ReadonlyMap<string, unknown>>(new Map());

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
  if (value === undefined || safe) {
    forgetUnsaved(name);
  } else {
    askBeforeGoing(name, () => true);
  }
  words.change(core, (was) => {
    const now = new Map(was);
    if (value === undefined) {
      now.delete(name);
    } else {
      now.set(name, value);
    }
    return now;
  });
};

/** The name of `what` of a teammate's, for `forget` to find it by. */
export const ofTeammate = (teammateId: string, what: string): string =>
  `${teammateId} ${what}`;

/**
 * Forgets what was kept of a teammate's, as it is deleted; given `to`,
 * only what was written to that address (trimmed, in lower case), as its
 * data is removed.
 */
export const forget = (
  core: CoreConnection,
  teammateId: string,
  to?: string
): void => {
  for (const [name, value] of words.of(core)) {
    // An address as it was typed, where `to` is as core has it.
    const about =
      typeof value === "object" &&
      value !== null &&
      "to" in value &&
      typeof value.to === "string"
        ? value.to.trim().toLowerCase()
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
  words.of(core).get(name);

/** What is kept under `name`, and what keeps it. A name belongs to one kind of value. */
export const useKept = <T>(
  name: string
): [T | undefined, (value: T | undefined, safe?: boolean) => void] => {
  const core = useCore();
  const value = words.usePart((now) => now.get(name));
  return [
    // SAFETY: a name belongs to one kind of value, so it is what was kept under it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    value as T | undefined,
    (next, safe) => {
      keep(core, name, next, safe);
    },
  ];
};

/** Everything that is kept now, by its name. */
export const useAllKept = (): ReadonlyMap<string, unknown> =>
  words.usePart((now) => now);
