import { drizzle } from "drizzle-orm/d1";

import { erasureNotices } from "./db/core/schema.ts";

// What an erasure in the Brain is told to chats by (chat-erasures.ts),
// kept before the Brain is asked: the keys of what it takes, as a chat's
// reads are kept by them (`chat_erasure_keys`), and whose own store it
// takes from.

/** The key an erasure of each kind is told by (history-access.ts `erasureKeysOf`). */
export const erasureKey = {
  source: ({ producer, id }: { producer: string; id: string }): string =>
    `source:${JSON.stringify([producer, id])}`,
  writer: (writer: string): string => `writer:${writer}`,
  person: (userId: string): string => `person:${userId}`,
};

/** What an erasure takes (`erasureKey`), and whose own store it takes from. */
export interface ErasureNotice {
  keys: readonly string[];
  people: readonly string[];
}

/** Keeps `notice` before the Brain is asked to erase what it names. */
export const noteErasure = async (
  env: Pick<Env, "DB">,
  { keys, people }: ErasureNotice
): Promise<void> => {
  await drizzle(env.DB)
    .insert(erasureNotices)
    .values({
      id: crypto.randomUUID(),
      keys: [...keys],
      people: [...people],
      createdAt: new Date(),
    });
};
