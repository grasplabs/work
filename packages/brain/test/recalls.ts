import type { PersonReader, RecallRequest } from "@grasp-os/brain/contract";
// Recall as core asks it: through the client (client.ts), which looks in
// the stores (`find`), packs what they found and counts the outcome.
import { env } from "cloudflare:workers";

import { createBrainClient } from "../src/client.ts";
import type { BrainStoreHandle, ClientPack } from "../src/client.ts";
import { personalBrainOf } from "../src/contract.ts";
import { shared } from "./entity-helpers.ts";

/** What `request` recalls from the shared store `store` alone. */
export const recallFrom = async (
  store: BrainStoreHandle,
  request: RecallRequest
): Promise<ClientPack> =>
  await createBrainClient({ shared: store }).recall(request);

/** What `request` recalls from the shared store and a person's own, `own`. */
export const recallWithOwn = async (
  own: BrainStoreHandle,
  request: RecallRequest
): Promise<ClientPack> =>
  await createBrainClient({ shared: shared(), own }).recall(request);

/**
 * What a chat's turn recalls from the shared store `store` and its
 * person's own: only what bears on the question, with what the company may
 * read told apart from what the person's teams may, and the sources
 * core checks itself (its records) named, as core asks (brain/recall.ts).
 */
export const recallInChat = async (
  store: BrainStoreHandle,
  request: RecallRequest & { reader: PersonReader }
): Promise<ClientPack> => {
  const { reader } = request;
  const own = personalBrainOf(env.BRAIN_STORE, reader.person);
  const { pack } = await createBrainClient({
    shared: store,
    own,
    checked: ["record:"],
  }).recallOwned(
    { ...request, mode: "automatic" },
    { person: null, groups: ["company"] }
  );
  return pack;
};
