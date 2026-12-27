import { connectDb } from "./test-env.ts";

/**
 * Pauses connection `connectionId` until `until` (ms), or ends its pause
 * with a time past, as connect keeps a pause its vendor asked for
 * (credentials/tokens.ts `pauseFor`): written directly, so no test needs its
 * server to ask every caller to wait.
 */
export const pause = async (
  connectionId: string,
  until: number
): Promise<void> => {
  await connectDb()
    .prepare(
      "INSERT INTO connection_tokens (connection_id, sealed, access_expires_at, generation, updated_at, paused_until) VALUES (?, '', ?, 0, ?, ?) ON CONFLICT (connection_id) DO UPDATE SET paused_until = excluded.paused_until"
    )
    .bind(connectionId, until, Date.now(), until)
    .run();
};
