import type { ConnectionAudience } from "@grasp-os/shared/connection-audience";
import type { ConnectionsApi } from "@grasp-os/shared/connections-api";
import { env } from "cloudflare:workers";

// Choosing who may use a shared connection in a test as an admin
// looking at it now would (connections/audiences.ts): from the audience
// core holds at that moment. A test of a change from a stale audience
// calls `setAudience` with its own `from`.

/** Whoever chooses: a session's API. */
interface Chooser {
  connections: Pick<ConnectionsApi, "audiences" | "setAudience">;
}

/** The audience core holds for `connectionId` now, as `api` may read it: nobody if it may not. */
export const audienceNow = async (
  api: Chooser,
  connectionId: string
): Promise<ConnectionAudience> => {
  try {
    const listed = await api.connections.audiences();
    return (
      listed.find((each) => each.connectionId === connectionId)?.audience ?? {
        kind: "nobody",
      }
    );
  } catch {
    // Refused the listing (not an admin): refused the change alike.
    return { kind: "nobody" };
  }
};

/**
 * Chooses `audience` for `connectionId` as `api`, from the one held now,
 * confirming that it opens everything the connection reaches.
 */
export const chooseAudience = async (
  api: Chooser,
  connectionId: string,
  audience: ConnectionAudience
): Promise<void> => {
  await api.connections.setAudience(
    connectionId,
    audience,
    await audienceNow(api, connectionId),
    audience
  );
};

/** Provision a shared test connection alongside its account row. */
export const shareTestConnection = async (
  id: string,
  teamId: string | null = null
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, ?, 'test-admin', ?)"
  )
    .bind(id, teamId, Date.now())
    .run();
};
