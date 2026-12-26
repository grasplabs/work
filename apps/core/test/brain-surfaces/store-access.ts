import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import type { Brain } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";

import type { SourceRef } from "../../src/brain/index.ts";
import { inJurisdiction } from "../../src/durable-objects.ts";
import type { Probing } from "./probe.ts";

// The Brain's stores as the probes reach them, and the sources in them.

/** The Brain's store, as the harness reaches it: by its contract. */
export const store = (): Brain => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** That store, for what only a look inside it reaches. */
export const sharedStub = () =>
  inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/**
 * `marker` as a step or a system this call alone takes: the passes' readers
 * share teams, and the same marked step taken by five of them would be
 * five people's, which a routine seen in activity shows (GRA-1764).
 */
export const takenOnce = (marker: string): string =>
  `${marker}.${crypto.randomUUID().slice(0, 8)}`;

/** A source no one added. */
export const missingSource = (): SourceRef => ({
  producer: "upload",
  id: crypto.randomUUID(),
});

/**
 * A capture source in the shape capture keys one (connection-capture-key.ts),
 * through a connection connect doesn't know: one no one kept.
 */
export const missingCapture = (): SourceRef => ({
  producer: "capture",
  id: `connection-${crypto.randomUUID()}/${"0".repeat(64)}`,
});

/** `source`'s key in the store, as core names it (core's brain/index.ts). */
export const keyOf = ({ producer, id }: SourceRef): string =>
  `${producer}:${id}`;

/**
 * The sources of `hiddenVersions` the reader may read no version of: each
 * of whose first three versions is hidden (the harness names every
 * version of such a source, `everyVersionOf`). A source whose current
 * version they may read, with an earlier one hidden, isn't one.
 */
export const whollyHidden = (
  hiddenVersions: Probing["hiddenVersions"]
): SourceRef[] => {
  const versionsOf = new Map<string, { source: SourceRef; count: number }>();
  for (const { source } of hiddenVersions) {
    const key = keyOf(source);
    const known = versionsOf.get(key);
    versionsOf.set(key, { source, count: (known?.count ?? 0) + 1 });
  }
  return [...versionsOf.values()]
    .filter(({ count }) => count >= 3)
    .map(({ source }) => source);
};

/** A moment past any a source is added at: a page after it starts at the newest. */
export const pastAll = new Date(8.64e15);

/** A store, as a probe ticks it: the shared one, or a person's own. */
export const personalStore = (person: string): Brain =>
  personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), person);
