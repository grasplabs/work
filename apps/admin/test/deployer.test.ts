/**
 * The deployer as the admin reaches it (src/deployer.ts), against a fake
 * Cloudflare. Written from how it could let the wrong reader in: a read
 * for a token another team signed, one for another Access application,
 * one expired, one naming no person, or none at all, answered anyway, or
 * reading an account before it is refused; and the token-free directory
 * changing something, or telling more than who the organizations are.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../src/db/act.ts";
import { auditEvents, clients } from "../src/db/schema.ts";
import { deployer, ReadRefusedError } from "../src/deployer.ts";
import { accessJwt, mockAccess } from "./access.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { livePlacedClient, placedRelease } from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";

const deployerToken = "test-deployer-token-interface-5c1e07";
const cloudflare = mockCloudflareApi(deployerToken);
mockAccess();
const db = adminDatabase(env.DB);
const email = "staff@grasp.test";

/** An active client running a fresh release, placed in the stage's destination. */
const liveClient = async () =>
  await livePlacedClient(
    cloudflare,
    await placedRelease("feat(core): read through the interface")
  );

/** How many audit events the admin holds. */
const eventCount = async (): Promise<number> => {
  const events = await db.select({ id: auditEvents.id }).from(auditEvents);
  return events.length;
};

describe("the deployer's interface", () => {
  useStoreSecrets({ deployer: deployerToken });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("reads for a token Access signed for a staff member, as the account says now", async () => {
    const acme = await liveClient();

    const drift = await deployer(env).read(await accessJwt(email), {
      kind: "drift",
      clientId: acme.clientId,
    });

    expect(drift?.state).toBe("in_sync");
  });

  it("refuses a read for a token another team signed, for another application, expired, naming no person, or none, reading nothing first", async () => {
    const acme = await liveClient();
    const tokens = [
      await accessJwt(email, { stranger: true }),
      await accessJwt(email, { claims: { aud: ["another-access-app"] } }),
      await accessJwt(email, { expiresIn: -60 }),
      await accessJwt(email, { claims: { email: "" } }),
      "",
    ];
    const askedBefore = cloudflare.coreRequests().length;
    const dispatchedBefore = cloudflare.dispatched().length;

    const outcomes = await Promise.all(
      tokens.map(async (token) => {
        try {
          await deployer(env).read(token, {
            kind: "drift",
            clientId: acme.clientId,
          });
          return "read";
        } catch (error) {
          return error instanceof ReadRefusedError ? "refused" : "thrown";
        }
      })
    );

    expect({
      outcomes,
      asked: cloudflare.coreRequests().length - askedBefore,
      dispatched: cloudflare.dispatched().length - dispatchedBefore,
    }).toStrictEqual({
      outcomes: ["refused", "refused", "refused", "refused", "refused"],
      asked: 0,
      dispatched: 0,
    });
  });

  it("lists who the organizations are without a token, and the generation each core runs, changing nothing", async () => {
    const acme = await liveClient();
    const before = await eventCount();

    const listed = await deployer(env).directory();

    expect({
      acme: listed.find(({ id }) => id === acme.clientId),
      events: (await eventCount()) - before,
    }).toStrictEqual({
      acme: {
        id: acme.clientId,
        name: `Acme ${acme.clientId}`,
        status: "active",
        generation: 1,
      },
      events: 0,
    });
  });
});
