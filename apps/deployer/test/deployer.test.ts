/**
 * The deployer's interface (src/deployer.ts), against a fake Cloudflare,
 * through a service binding to its `Deployer` entrypoint (the loopback
 * one, `exports.Deployer`), as the admin's binding reaches it. It can
 * install code into every organization, so it is written from how it
 * could let the wrong caller in:
 *
 * - a read for a token another team signed (forged), one for another
 *   Access application, one expired (a token replayed past its life), one
 *   naming no person, or none at all, answered anyway, or reading an
 *   account before it is refused;
 * - an act for such a token done anyway, or for a token of the admin's
 *   MCP application, which Access forwards for an outside MCP client's
 *   sign-in and which only reads the grid, or one done as someone else
 *   than the token names, whatever the command says;
 * - a query or command of no kind, or a smuggled one (`__proto__`),
 *   reaching a reader or actor;
 * - the token-free directory changing something, or telling more than who
 *   the organizations are; the token-free notice doing anything but tell
 *   pages a topic;
 * - a page's socket opened without a token of the admin's pages that
 *   verifies, or anything else asked of its `fetch`.
 *
 * Nothing but the admin can call it at all: it has no route and no
 * workers.dev address, and only the admin's wrangler.jsonc binds it
 * (check:wrangler-configs).
 */
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../src/db/act.ts";
import { auditEvents, clients } from "../src/db/schema.ts";
import { liveSocket } from "../src/live.ts";
import { accessJwt, mockAccess } from "./access.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { livePlacedClient, placedRelease } from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";

const deployerToken = "test-deployer-token-interface-5c1e07";
const cloudflare = mockCloudflareApi(deployerToken);
mockAccess();
const db = adminDatabase(env.DB);
const email = "staff@grasp.test";
/** The deployer, through the loopback binding to its entrypoint. */
const deployer = exports.Deployer;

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

    const read = await deployer.read(await accessJwt(email), {
      kind: "drift",
      clientId: acme.clientId,
    });

    expect(read).toMatchObject({ answer: { state: "in_sync" } });
  });

  it("reads the grid alone for a token of the admin's MCP, from an outside MCP client's sign-in, refusing every other read before reading anything", async () => {
    const acme = await liveClient();
    const token = await accessJwt(email, { application: "mcp" });
    const askedBefore = cloudflare.coreRequests().length;

    const grid = await deployer.read(token, {
      kind: "grid",
      clientId: acme.clientId,
    });
    const others = await Promise.all(
      [
        { kind: "drift", clientId: acme.clientId },
        { kind: "setup", clientId: acme.clientId },
        { kind: "mail", clientId: acme.clientId },
        { kind: "teamsPackage", clientId: acme.clientId },
        { kind: "offboarded" },
        // A query of no shape is refused for the token first, as any.
        { kind: "nope" },
      ].map(async (query) => await deployer.read(token, sent(query)))
    );

    expect({
      grid,
      others,
      asked: cloudflare.coreRequests().length - askedBefore,
    }).toMatchObject({
      grid: { answer: [{ id: acme.clientId }] },
      others: others.map(() => ({ refused: "unverified_token" })),
      asked: 0,
    });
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
          await deployer.read(token, {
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

    const discarded = await deployer.act(token, {
      kind: "discard",
      clientId: added,
    });
    const unknown = await deployer.act(token, {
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

  it("refuses an act for a token another team signed, for another application or the admin's MCP's, expired, naming no person, or none, changing nothing", async () => {
    const added = await addedClient();
    const tokens = [
      await accessJwt(email, { stranger: true }),
      await accessJwt(email, { claims: { aud: ["another-access-app"] } }),
      await accessJwt(email, { application: "mcp" }),
      await accessJwt(email, { expiresIn: -60 }),
      await accessJwt(email, { claims: { email: "" } }),
      "",
    ];
    const before = await eventCount();

    const outcomes = await Promise.all(
      tokens.map(
        async (token) =>
          await deployer.act(token, { kind: "discard", clientId: added })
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
      ].map(async (command) => await deployer.act(token, sent(command)))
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
      ].map(async (query) => await deployer.read(token, sent(query)))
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

    const listed = await deployer.directory();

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

  it("opens a page's socket only for a WebSocket upgrade to /live whose token of the admin's pages verifies, and refuses anything else asked of it", async () => {
    const valid = await accessJwt(email);
    /** What the deployer's `fetch` answers `path` with `token`, as an upgrade unless `upgrade` is false. */
    const ask = async (path: string, token: string, upgrade = true) => {
      const headers = new Headers({ "cf-access-jwt-assertion": token });
      if (upgrade) {
        headers.set("upgrade", "websocket");
      }
      const response = await deployer.fetch(
        new Request(`https://deployer.internal${path}`, { headers })
      );
      response.webSocket?.accept();
      response.webSocket?.close();
      return response.status;
    };

    const statuses = {
      verified: await ask("/live", valid),
      forged: await ask("/live", await accessJwt(email, { stranger: true })),
      anotherApplication: await ask(
        "/live",
        await accessJwt(email, { claims: { aud: ["another-access-app"] } })
      ),
      mcpApplication: await ask(
        "/live",
        await accessJwt(email, { application: "mcp" })
      ),
      expired: await ask("/live", await accessJwt(email, { expiresIn: -60 })),
      none: await ask("/live", ""),
      notAnUpgrade: await ask("/live", valid, false),
      elsewhere: await ask("/", valid),
    };

    expect(statuses).toStrictEqual({
      verified: 101,
      forged: 403,
      anotherApplication: 403,
      mcpApplication: 403,
      expired: 403,
      none: 403,
      notAnUpgrade: 403,
      elsewhere: 403,
    });
  });

  it("tells open pages a topic for the admin's notice without a token, changing nothing, and ignores one that names nothing", async () => {
    const response = await deployer.fetch(
      new Request("https://deployer.internal/live", {
        headers: {
          upgrade: "websocket",
          "cf-access-jwt-assertion": await accessJwt(email),
        },
      })
    );
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("No socket was opened");
    }
    socket.accept();
    const told: string[] = [];
    const twoTold = Promise.withResolvers<number>();
    socket.addEventListener("message", (event) => {
      told.push(String(event.data));
      if (told.length === 2) {
        twoTold.resolve(told.length);
      }
    });
    const before = await eventCount();

    await deployer.notify(sent(42));
    await deployer.notify(sent(""));
    await deployer.notify("acme");
    await deployer.notify(null);
    await twoTold.promise;
    socket.close();

    // Each notice is sent as it's asked, not waited on: in any order.
    expect({
      told: told.toSorted(),
      events: (await eventCount()) - before,
    }).toStrictEqual({
      told: ["org:acme", "platform"],
      events: 0,
    });
  });

  it("takes the development identity for a page's socket from this machine alone, refusing it from anywhere else", async () => {
    const developing: Env = { ...env, DEV_ACCESS_EMAIL: email };
    const socketAt = async (host: string) => {
      const response = await liveSocket(
        new Request(`http://${host}/live`, {
          headers: { upgrade: "websocket" },
        }),
        developing
      );
      response.webSocket?.accept();
      response.webSocket?.close();
      return response.status;
    };

    expect({
      here: await socketAt("localhost:5173"),
      elsewhere: await socketAt("admin.joingrasp.app"),
    }).toStrictEqual({ here: 101, elsewhere: 403 });
  });

  it("answers nothing at its own address: its Worker serves no request but its entrypoint's", async () => {
    await expect(
      exports.default.fetch("https://grasp-deployer.workers.dev/live")
    ).rejects.toThrow("define a `fetch()` function");
  });

  it("offers no id whose hostname the router's map holds already, on any domain, and creates no organization under it", async () => {
    // An organization the platform left on its old domain, still running.
    const id = `left-${crypto.randomUUID().slice(0, 8)}`;
    await env.ROUTER_HOSTS.put(
      `${id}.staging.ongrasp.app`,
      JSON.stringify({ clientId: id, script: "grasp-old-core", generation: 1 })
    );
    const token = await accessJwt(email);
    const before = await eventCount();

    const offered = await deployer.read(token, {
      kind: "clientIdAvailable",
      clientId: id,
    });
    const created = await deployer.act(token, {
      kind: "createOrganization",
      clientId: id,
      name: "Left behind",
      signIn: {
        domains: ["left.test"],
        admins: ["ada@left.test"],
        entraTenantId: "8f3c9a52-1d4e-4b6f-9a2c-3e5d7f9b1c2a",
      },
      onboarding: "full",
      hosting: "grasp_cloud",
      jurisdiction: "eu",
    });
    await env.ROUTER_HOSTS.delete(`${id}.staging.ongrasp.app`);

    expect({
      offered,
      created,
      recorded: await db
        .select({ id: clients.id })
        .from(clients)
        .where(eq(clients.id, id)),
      events: (await eventCount()) - before,
    }).toStrictEqual({
      offered: { answer: { problem: `${id} is taken: choose another.` } },
      created: { answer: { clientId: null, refused: "client_exists" } },
      recorded: [],
      events: 0,
    });
  });
});
