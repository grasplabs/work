/**
 * The deployer as the admin reaches it (src/deployer.ts), against a fake
 * Cloudflare. Written from how it could let the wrong reader in: a read
 * for a token another team signed, one for another Access application,
 * one expired, one naming no person, or none at all, answered anyway, or
 * reading an account before it is refused; an act for such a token done
 * anyway, or one done as someone else; and the token-free directory
 * changing something, or telling more than who the organizations are.
 */
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../src/db/act.ts";
import { auditEvents, clients } from "../src/db/schema.ts";
import { deployer } from "../src/deployer.ts";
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

/** A client just added, never placed: one an act may discard. */
const addedClient = async (): Promise<string> => {
  const id = `added-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await db
    .insert(clients)
    .values({ id, name: id, createdAt: now, updatedAt: now });
  return id;
};

/** Who client `clientId`'s audited `action`s were done by. */
const actorsOf = async (clientId: string, action: string) => {
  const events = await db
    .select({ actor: auditEvents.actor })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.clientId, clientId), eq(auditEvents.action, action))
    );
  return events.map(({ actor }) => actor);
};

/**
 * `value` as a query or command, though its type says it can't be one: as
 * another Worker could send it, the deployer no longer behind the admin's
 * own checks.
 */
const sent = (value: unknown): never =>
  // SAFETY: the deployer takes what any caller sends; these tests send
  // what the types forbid, to see it refused.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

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

    const read = await deployer(env).read(await accessJwt(email), {
      kind: "drift",
      clientId: acme.clientId,
    });

    expect("answer" in read ? read.answer?.state : read).toBe("in_sync");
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
      tokens.map(
        async (token) =>
          await deployer(env).read(token, {
            kind: "drift",
            clientId: acme.clientId,
          })
      )
    );

    expect({
      outcomes,
      asked: cloudflare.coreRequests().length - askedBefore,
      dispatched: cloudflare.dispatched().length - dispatchedBefore,
    }).toStrictEqual({
      outcomes: tokens.map(() => ({ refused: "unverified_token" })),
      asked: 0,
      dispatched: 0,
    });
  });

  it("acts as the staff member the token names, and answers a refusal as a value", async () => {
    const added = await addedClient();
    const token = await accessJwt(email);

    const discarded = await deployer(env).act(token, {
      kind: "discard",
      clientId: added,
    });
    const unknown = await deployer(env).act(token, {
      kind: "discard",
      clientId: "nobody-here",
    });

    expect({
      discarded,
      unknown,
      discardedBy: await actorsOf(added, "client.discard"),
    }).toStrictEqual({
      discarded: { answer: { refused: null } },
      unknown: { answer: { refused: "client_unknown" } },
      discardedBy: [email],
    });
  });

  it("refuses an act for a token another team signed, for another application, expired, naming no person, or none, changing nothing", async () => {
    const added = await addedClient();
    const tokens = [
      await accessJwt(email, { stranger: true }),
      await accessJwt(email, { claims: { aud: ["another-access-app"] } }),
      await accessJwt(email, { expiresIn: -60 }),
      await accessJwt(email, { claims: { email: "" } }),
      "",
    ];
    const before = await eventCount();

    const outcomes = await Promise.all(
      tokens.map(
        async (token) =>
          await deployer(env).act(token, { kind: "discard", clientId: added })
      )
    );

    expect({
      outcomes,
      kept: await db
        .select({ id: clients.id })
        .from(clients)
        .where(eq(clients.id, added)),
      events: (await eventCount()) - before,
    }).toStrictEqual({
      outcomes: tokens.map(() => ({ refused: "unverified_token" })),
      kept: [{ id: added }],
      events: 0,
    });
  });

  it("refuses an act of no kind it does, or not as its kind's are, doing nothing", async () => {
    const acme = await liveClient();
    const token = await accessJwt(email);
    const before = await eventCount();
    const dispatchedBefore = cloudflare.dispatched().length;

    const outcomes = await Promise.all(
      [
        { kind: "nope", clientId: acme.clientId },
        { kind: "constructor" },
        { kind: "__proto__" },
        { kind: "toString" },
        { clientId: acme.clientId },
        null,
        // The export guard takes only a yes it was given as one.
        {
          kind: "deleteResources",
          clientId: acme.clientId,
          exportConfirmed: "yes",
        },
        { kind: "discard", clientId: 42 },
      ].map(async (command) => await deployer(env).act(token, sent(command)))
    );

    expect({
      outcomes,
      events: (await eventCount()) - before,
      dispatched: cloudflare.dispatched().length - dispatchedBefore,
    }).toStrictEqual({
      outcomes: Array.from({ length: 8 }, () => ({
        refused: "invalid_command",
      })),
      events: 0,
      dispatched: 0,
    });
  });

  it("refuses a read of no kind it answers, or not as its kind's are, reading nothing", async () => {
    const acme = await liveClient();
    const token = await accessJwt(email);
    const askedBefore = cloudflare.coreRequests().length;

    const outcomes = await Promise.all(
      [
        { kind: "nope" },
        { kind: "constructor" },
        { kind: "__proto__" },
        { kind: "hasOwnProperty" },
        { kind: "drift", clientId: 42 },
        { kind: "drift" },
        { kind: "live", clientIds: [acme.clientId], concurrency: -1 },
        "drift",
      ].map(async (query) => await deployer(env).read(token, sent(query)))
    );

    expect({
      outcomes,
      asked: cloudflare.coreRequests().length - askedBefore,
    }).toStrictEqual({
      outcomes: Array.from({ length: 8 }, () => ({ refused: "invalid_query" })),
      asked: 0,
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
