import { brainConnectionsMax } from "@grasp-os/shared/brain-sync";
import { personalConnectionsRequestSchema } from "@grasp-os/shared/sync";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { runSync } from "../src/brain/sync/index.ts";
import { connectWith } from "./brain-sync-libraries-world.ts";
import { oneDrivePages, run } from "./brain-sync-outbox.ts";
import { finds, idp, markerOf, setUpTime } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

describe("the Brain's connection discovery", setUpTime, () => {
  it("keeps the previous sources when a personal listing ends early", async () => {
    const owner = await signedInApi(idp, "user");
    const { connectionId } = await oneDrivePages(owner);
    // Keep an existing source on the second page. The first page may
    // be empty even with more to come, as Connect filters its results.
    const source = crypto.randomUUID();
    await connectDb()
      .prepare(
        `INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at, consumer)
       VALUES (?, ?, 'microsoft-365/drive', '', 0, 0, 0, 'brain')`
      )
      .bind(source, connectionId)
      .run();
    const given = connectWith({
      personalConnections: async (request) => {
        if (personalConnectionsRequestSchema.parse(request).after !== null) {
          throw new Error("Personal listing interrupted");
        }
        return await Promise.resolve({ connections: [], next: "!before" });
      },
    });
    await runSync(given, { left: 2 });
    await expect(runSync(given)).rejects.toThrow(
      "Personal listing interrupted"
    );
    await expect(
      connectDb()
        .prepare("SELECT id FROM event_sources WHERE connection_id = ?")
        .bind(connectionId)
        .first("id")
    ).resolves.toBe(source);
  });

  it("applies a personal page beyond five thousand shared connections and names every audience", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer, connectionId } = await oneDrivePages(owner);
    const text = markerOf();
    offer([{ id: "memo", text }]);
    // The person's connection sorts after all the shared audiences.
    await env.DB.prepare(
      `WITH RECURSIVE audience(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM audience WHERE n < 5001)
       INSERT INTO connection_brain_audiences (connection_id, changed_by, changed_at)
       SELECT printf('!shared-%04d', n), 'test-admin', 0 FROM audience`
    ).run();
    await run(box);
    const named = box.named.flat();
    expect(
      Math.max(...box.named.map((page) => page.length))
    ).toBeLessThanOrEqual(brainConnectionsMax);
    expect(new Set(named.filter((id) => id.startsWith("!shared-"))).size).toBe(
      5001
    );
    expect(named).toContain(connectionId);
    await expect(finds(owner.userId, text)).resolves.toBeTruthy();
  });
});
