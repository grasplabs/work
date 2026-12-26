import { createBrainClient } from "@grasp-os/brain";
import type { BrainStoreHandle, ClientPack } from "@grasp-os/brain";
import type { RecallRequest } from "@grasp-os/brain/contract";

/**
 * What `request` recalls from the shared store `store` alone, as core
 * recalls: through the client, which packs what the store finds.
 */
export const recallFrom = async (
  store: BrainStoreHandle,
  request: RecallRequest
): Promise<ClientPack> =>
  await createBrainClient({ shared: store }).recall(request);
