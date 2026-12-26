import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { act, adminDatabase } from "../../deployer/src/db/act.ts";
import { auditEvents, clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { fetchOrganizationAdded } from "../src/admin/deployer-reads.ts";
import { callServerFn } from "./pages.ts";

// What an organization's Log reads of what Grasp did to it here: when it
// was added. What the Log shows of it is in src/admin/records.test.tsx.

mockAccess();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };

/** A client staff added, with when the audit log says so. */
const added = async (): Promise<{ clientId: string; at: number }> => {
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await act(
    db,
    staff,
    [
      db.insert(clients).values({
        id: clientId,
        name: `Acme ${clientId}`,
        status: "active",
        createdAt: now,
        updatedAt: now,
      }),
    ],
    { action: "client.create", clientId }
  );
  const [event] = await db
    .select({ at: auditEvents.at })
    .from(auditEvents)
    .where(eq(auditEvents.clientId, clientId));
  return { clientId, at: event?.at.getTime() ?? 0 };
};

/** When the log says `clientId` was added. */
const read = async (clientId: string) =>
  await callServerFn(
    fetchOrganizationAdded,
    { clientId },
    { email: staff.email }
  );

describe("an organization's records", () => {
  it("reads for its Log when Grasp added it here, and nothing of another organization", async () => {
    // Another one, added first.
    await added();
    const bakery = await added();

    expect([
      await read(bakery.clientId),
      // One the audit log has no adding of.
      await read("nobody-added"),
    ]).toStrictEqual([bakery.at, null]);
  });
});
