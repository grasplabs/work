import { brainOf } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { inJurisdiction } from "../src/platform/durable-objects.ts";

/** A tag no one's: 64 random hex digits, as the host's MACs are written. */
export const aTag = (): string =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * The id of core's key the shared store's events are under, or a new one
 * while it has none: so a probe's add or erasure never drops the events
 * a later pass hunts for, as a call under another key would.
 */
export const eventKeyId = async (): Promise<string> =>
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      const [kept] = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM event_key WHERE row = 1")
        .toArray();
      return kept?.id ?? aTag();
    }
  );

/**
 * Has the shared store work the routines out anew at its next read: it
 * answers as of its last one for an hour, but not once an event is
 * deleted, here one of a team of its own.
 */
export const routinesReadAnew = async (): Promise<void> => {
  const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
  const team = `team:${crypto.randomUUID()}`;
  await store.addEvents({
    keyId: await eventKeyId(),
    events: [
      {
        key: crypto.randomUUID(),
        team,
        step: "deals.read",
        system: "crm",
        writes: false,
        item: null,
        who: aTag(),
        at: new Date().toISOString(),
      },
    ],
  });
  await store.retireEventTeams([team]);
};
