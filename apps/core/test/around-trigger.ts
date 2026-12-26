import { env } from "cloudflare:workers";

/**
 * Runs `updates` on rows the database's `trigger` keeps from changing, as
 * only a write around the platform could: the trigger dropped and put back
 * as it was, in the same transaction.
 */
export const aroundTrigger = async (
  trigger: string,
  ...updates: D1PreparedStatement[]
): Promise<void> => {
  const kept = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?"
  )
    .bind(trigger)
    .first<{ sql: string }>();
  if (kept === null) {
    throw new Error(`No trigger ${trigger}`);
  }
  await env.DB.batch([
    env.DB.prepare(`DROP TRIGGER ${trigger}`),
    ...updates,
    env.DB.prepare(kept.sql),
  ]);
};
