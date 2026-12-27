import { sha256Hex } from "@grasp-os/shared/encoding";

import type { SourceRef } from "../index.ts";

// How the Brain names what Brain sync gives it.

/** The group every item synced through `connectionId` into its owner's own store is added in. */
export const syncGroupOf = (connectionId: string): SourceRef => ({
  producer: "sync",
  id: connectionId,
});

/**
 * The key of an item in its `generation`, read back as the connection's
 * by brain/source-connections.ts `connectionOfSource`.
 */
export const keyOf = async (
  connectionId: string,
  feed: string,
  itemId: string,
  generation: number
): Promise<string> =>
  `${connectionId}/${generation}/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

export const sourceRefOf = (key: string): SourceRef => ({
  producer: "sync",
  id: key,
});
