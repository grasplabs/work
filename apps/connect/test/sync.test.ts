import { syncErrors } from "@grasp-os/shared/sync";
import type {
  PersonalConnection,
  SyncItem,
  SyncPageRequest,
  SyncSource,
} from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  connections,
  connectionTokens,
  erasedPeople,
} from "../src/db/schema.ts";
import { accessTokenFor } from "../src/tokens.ts";
import {
  addConnection,
  connectAccount,
  mailboxAccount,
  ownAccount,
  someone,
} from "./connect.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { acmeDomain, acmeTenant } from "./provider-config.ts";

// Native sync's read (src/sync.ts): one page of a source's changes, read
// by a connector's sync (here `sample-sync`, test/fixtures) against the
// sample provider, the one outside system mocked. The ways it can fail
// come first: a place the connection may not sync, a shared connection
// read before anyone picked a place, a cursor that is a link (from core or
// from the provider), a sync sending a request it didn't declare, a
// connector of another provider, a connection disconnected or of someone
// being erased. And the people's own connections the Brain reads,
// whatever syncs their connectors have (`listPersonalConnections`): never
// a shared one, one not active or of someone being erased, nor one whose
// connector doesn't say how its items name its account, and each with
// its own account as its items' readers name it, never another's.

const providers = fakeProviders();

/** What the sample provider's change feed answers, for each test to set. */
const feed: { answer: () => Response } = {
  answer: () => Response.json({ changes: [], next: "1", more: false }),
};

const internet = fakeInternet(() => feed.answer());

/** What reached the sample provider. */
const sentToProvider = () =>
  internet.sent.filter(({ host }) => host === sampleHost);

/** A person's own Microsoft account, connected to `server`. */
const ownConnection = async (server = "sample-sync"): Promise<string> => {
  const person = someone();
  const id = await connectAccount(providers, person, ownAccount(person));
  await drizzle(env.DB)
    .update(connections)
    .set({ server })
    .where(eq(connections.id, id));
  return id;
};

const read = async (request: SyncPageRequest) =>
  await exports.default.readSyncPage(request);

/** The code a read was refused with, or "ok". */
const outcomeOf = async (request: SyncPageRequest): Promise<string> => {
  try {
    await read(request);
    return "ok";
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** The first page of `connectionId`'s own files. */
const firstPage = (connectionId: string): SyncPageRequest => ({
  connectionId,
  feed: "files",
  place: "own",
  cursor: null,
});

const shared: SyncItem = {
  gone: false,
  id: "file-1",
  kind: "file",
  version: "7",
  changedAt: "2026-11-17T09:00:00.000Z",
  title: "Price list",
  content: { type: "text", text: "Coffee 3.20" },
  readers: [
    { kind: "account", id: "owner@acme.test" },
    { kind: "group", id: "sales@acme.test" },
    { kind: "tenant", id: "acme.test" },
    { kind: "link" },
  ],
  changedBy: "owner@acme.test",
  partOf: null,
};

const binned: SyncItem = { gone: true, id: "file-2", kind: "file" };

describe("reading a page of a sync", () => {
  it("reads the first listing of a person's own account, then the changes from its cursor", async () => {
    const connectionId = await ownConnection();
    feed.answer = () =>
      Response.json({ changes: [shared], next: "41", more: true });
    const first = await read({
      connectionId,
      feed: "files",
      place: "own",
      cursor: null,
    });
    expect(first).toStrictEqual({ items: [shared], cursor: "41", more: true });

    feed.answer = () =>
      Response.json({ changes: [binned], next: "42", more: false });
    const next = await read({
      connectionId,
      feed: "files",
      place: "own",
      cursor: first.cursor,
    });
    expect(next).toStrictEqual({ items: [binned], cursor: "42", more: false });

    // The cursor went to the provider as a position, with the
    // connection's token, which only the egress added.
    const [listing, changes] = sentToProvider();
    expect(listing?.path).toBe("/v1/me/changes");
    expect(changes?.path).toBe("/v1/me/changes?from=41");
    expect(changes?.headers.authorization).toMatch(/^Bearer \S+$/u);
  });

  it("refuses a place other than the connection's own account, before anything leaves", async () => {
    const connectionId = await ownConnection();
    await expect(
      outcomeOf({
        connectionId,
        feed: "files",
        place: "someone-elses-drive",
        cursor: null,
      })
    ).resolves.toBe("sync.place_refused");
    expect(sentToProvider()).toStrictEqual([]);
  });

  it("refuses every place of a shared connection while none is picked", async () => {
    const connectionId = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "sample-sync",
      tenant: "acme",
    });
    await expect(
      outcomeOf({
        connectionId,
        feed: "files",
        place: "own",
        cursor: null,
      })
    ).resolves.toBe("sync.place_refused");
    expect(sentToProvider()).toStrictEqual([]);
  });

  it("refuses a cursor that is a link, before anything leaves", async () => {
    const connectionId = await ownConnection();
    const links = [
      "https://elsewhere.test/changes?token=1",
      "//elsewhere.test/changes",
      "41?from=0",
      "41%2F..",
    ];
    await expect(
      Promise.all(
        links.map(
          async (cursor) =>
            await outcomeOf({
              connectionId,
              feed: "files",
              place: "own",
              cursor,
            })
        )
      )
    ).resolves.toStrictEqual(links.map(() => "sync.invalid"));
    expect(sentToProvider()).toStrictEqual([]);
  });

  it("never hands core a link the provider gave as the next position", async () => {
    const connectionId = await ownConnection();
    feed.answer = () =>
      Response.json({
        changes: [shared],
        next: "https://elsewhere.test/changes?token=1",
        more: false,
      });
    await expect(
      outcomeOf({
        connectionId,
        feed: "files",
        place: "own",
        cursor: null,
      })
    ).resolves.toBe("sync.provider_failed");
  });

  it("lets a sync send only the requests it declares", async () => {
    const connectionId = await ownConnection();
    await expect(
      outcomeOf({
        connectionId,
        feed: "files",
        place: "own",
        cursor: "probe-mailboxes",
      })
    ).resolves.toBe("sync.provider_failed");
    expect(sentToProvider()).toStrictEqual([]);
  });

  it("says when to list again, when to wait and when to reconnect, as the provider does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connectionId = await ownConnection();
    const request = {
      connectionId,
      feed: "files",
      place: "own",
      cursor: "41",
    };
    feed.answer = () => new Response(null, { status: 410 });
    await expect(outcomeOf(request)).resolves.toBe("sync.restart");

    // A reason the connector passes on in words, not a code: dropped,
    // and the rate limit is still one.
    feed.answer = () =>
      new Response(null, {
        status: 429,
        headers: {
          "retry-after": "30",
          "x-reason": "Slow down, ada@acme.test",
        },
      });
    const throttled = await read(request).catch((error: unknown) => error);
    // The connection waits the 30 seconds asked, without asking again.
    const asked = sentToProvider().length;
    const paused = await read(request).catch((error: unknown) => error);
    expect({
      throttled: syncErrors.codeOf(throttled),
      paused: syncErrors.codeOf(paused),
      askedWhilePaused: sentToProvider().length - asked,
    }).toStrictEqual({
      throttled: "sync.throttled",
      paused: "sync.throttled",
      askedWhilePaused: 0,
    });
    expect(
      [throttled, paused].map((error) =>
        error instanceof Error && "details" in error ? error.details : undefined
      )
    ).toStrictEqual([{ retryAfterMs: 30_000 }, { retryAfterMs: 30_000 }]);

    // A reason that is a code goes on to core, for its log.
    vi.setSystemTime(Date.now() + 30_000);
    feed.answer = () =>
      new Response(null, {
        status: 401,
        headers: { "x-reason": "accessNotConfigured" },
      });
    await expect(read(request)).rejects.toMatchObject({
      code: "sync.inactive",
      details: { reason: "accessNotConfigured" },
    });
  });

  it("says the company's own settings refuse Grasp when Entra refuses the connection's renewal for them, and reads again once they allow it", async () => {
    feed.answer = () => Response.json({ changes: [], next: "1", more: false });
    const connectionId = await ownConnection();
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(0) })
      .where(eq(connectionTokens.connectionId, connectionId));
    // AADSTS53003: a Conditional Access rule blocks Grasp's app.
    providers.state.refresh = () =>
      providers.oauthError("invalid_grant", 400, [53_003]);
    const blocked = await outcomeOf(firstPage(connectionId));
    const asked = sentToProvider().length;
    providers.state.refresh = undefined;
    const [row] = await drizzle(env.DB)
      .select({ status: connections.status })
      .from(connections)
      .where(eq(connections.id, connectionId));
    expect({
      blocked,
      asked,
      status: row?.status,
      allowed: await outcomeOf(firstPage(connectionId)),
    }).toStrictEqual({
      blocked: "sync.org_blocked",
      asked: 0,
      status: "active",
      allowed: "ok",
    });
  });

  it("says a service the provider refuses Grasp's app is switched off, or refused by the company's own settings there, as its connector tells", async () => {
    const connectionId = await ownConnection();
    const refusedFor = async (reason: string) => {
      feed.answer = () =>
        new Response("Refused", {
          status: 403,
          headers: { "x-reason": reason },
        });
      return await outcomeOf(firstPage(connectionId));
    };
    expect({
      serviceOff: await refusedFor("accessNotConfigured"),
      orgBlocked: await refusedFor("domainPolicy"),
    }).toStrictEqual({
      serviceOff: "sync.service_off",
      orgBlocked: "sync.org_blocked",
    });
  });

  it("reads only a sync the connection's own connector declares", async () => {
    const connectionId = await ownConnection();
    await expect(
      outcomeOf({
        connectionId,
        feed: "mail",
        place: "own",
        cursor: null,
      })
    ).resolves.toBe("sync.not_found");

    // A connector for another provider than the connection's never gets
    // its token.
    const google = await ownConnection("sample-sync");
    await drizzle(env.DB)
      .update(connections)
      .set({ provider: "google" })
      .where(eq(connections.id, google));
    await expect(
      outcomeOf({
        connectionId: google,
        feed: "files",
        place: "own",
        cursor: null,
      })
    ).resolves.toBe("sync.not_found");
    expect(sentToProvider()).toStrictEqual([]);
  });

  it("reads nothing of a connection disconnected, needing reconnecting, or of someone being erased", async () => {
    const disconnected = await ownConnection();
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "disconnected" })
      .where(eq(connections.id, disconnected));
    await expect(outcomeOf(firstPage(disconnected))).resolves.toBe(
      "sync.not_found"
    );

    const lapsed = await ownConnection();
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "needs_reauth" })
      .where(eq(connections.id, lapsed));
    await expect(outcomeOf(firstPage(lapsed))).resolves.toBe("sync.inactive");

    const erased = await ownConnection();
    const owner = await drizzle(env.DB)
      .select({ userId: connections.ownerUserId })
      .from(connections)
      .where(eq(connections.id, erased))
      .get();
    await drizzle(env.DB)
      .insert(erasedPeople)
      .values({ userId: owner?.userId ?? "", beganAt: new Date() });
    await expect(outcomeOf(firstPage(erased))).resolves.toBe("sync.not_found");
    expect(sentToProvider()).toStrictEqual([]);
  });
});

/** Every page of what `list` lists, as core pages it. */
const everyPage = async <T>(
  list: (after: string | null) => Promise<{ items: T[]; next: string | null }>
): Promise<T[]> => {
  const listed: T[] = [];
  let after: string | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page after the last
    const page = await list(after);
    listed.push(...page.items);
    after = page.next;
  } while (after !== null);
  return listed;
};

/** Every person's own connection the Brain reads, as connect lists them. */
const personalListed = async (): Promise<PersonalConnection[]> =>
  await everyPage(async (after) => {
    const page = await exports.default.personalConnections({ after });
    return { items: page.connections, next: page.next };
  });

/** Every native sync's source, as connect lists them. */
const sourcesListed = async (): Promise<SyncSource[]> =>
  await everyPage(async (after) => {
    const page = await exports.default.syncSources({ after });
    return { items: page.sources, next: page.next };
  });

/** Of `listed`, what is of each of `ids`, in their order. */
const listedOf = <T extends { connectionId: string }>(
  listed: readonly T[],
  ids: readonly string[]
): (T | "not listed")[] =>
  ids.map(
    (id) => listed.find((each) => each.connectionId === id) ?? "not listed"
  );

describe("the people's own connections the Brain reads", () => {
  it("lists each, whatever syncs its connector has, as its person's, with its own account as its items name it", async () => {
    const [anna, ben, carl, dora] = [
      someone(),
      someone(),
      someone(),
      someone(),
    ];
    // Microsoft names an account among its items' readers by its object
    // ID, Google by the address its sign-in verified.
    const annas = await connectAccount(providers, anna, ownAccount(anna));
    const bens = await connectAccount(
      providers,
      ben,
      ownAccount(ben, "google")
    );
    // A connector of Microsoft's with no sync at all: listed still.
    const carls = await connectAccount(providers, carl, ownAccount(carl));
    await drizzle(env.DB)
      .update(connections)
      .set({ server: "sample-suite-deals" })
      .where(eq(connections.id, carls));
    // An Entra account whose address is Anna's: Entra doesn't verify it,
    // so it never names Dora's connection as Anna's account.
    const doras = await connectAccount(providers, dora, {
      ...ownAccount(dora),
      email: anna.email,
    });

    const listed = listedOf(await personalListed(), [
      annas,
      bens,
      carls,
      doras,
    ]);
    const sources = await sourcesListed();

    expect(listed).toStrictEqual([
      {
        connectionId: annas,
        ownerUserId: anna.userId,
        provider: "microsoft",
        tenant: acmeTenant,
        account: ownAccount(anna).subject,
      },
      {
        connectionId: bens,
        ownerUserId: ben.userId,
        provider: "google",
        tenant: acmeDomain,
        account: ben.email,
      },
      {
        connectionId: carls,
        ownerUserId: carl.userId,
        provider: "microsoft",
        tenant: acmeTenant,
        account: ownAccount(carl).subject,
      },
      {
        connectionId: doras,
        ownerUserId: dora.userId,
        provider: "microsoft",
        tenant: acmeTenant,
        account: ownAccount(dora).subject,
      },
    ]);
    // A native sync's source names the account as the listing does, and
    // there is none of a connector with no sync.
    expect({
      annas: sources
        .filter(({ connectionId }) => connectionId === annas)
        .map(({ account }) => account),
      carls: sources.filter(({ connectionId }) => connectionId === carls),
    }).toStrictEqual({ annas: [ownAccount(anna).subject], carls: [] });
  });

  it("names a Google account by the address its last renewal confirmed, and by none while no renewal confirms one", async () => {
    const [eva, finn] = [someone(), someone()];
    const evas = await connectAccount(
      providers,
      eva,
      ownAccount(eva, "google")
    );
    const finns = await connectAccount(
      providers,
      finn,
      ownAccount(finn, "google")
    );
    // Eva's address is renamed at Google; Finn's is no longer verified.
    const renamed = `renamed-${eva.email}`;
    for (const [token, held] of providers.state.grants) {
      if (held.subject === ownAccount(eva, "google").subject) {
        providers.state.grants.set(token, { ...held, email: renamed });
      }
      if (held.subject === ownAccount(finn, "google").subject) {
        providers.state.grants.set(token, { ...held, emailVerified: false });
      }
    }
    await Promise.all(
      [evas, finns].map(async (id) => {
        await env.DB.prepare(
          "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
        )
          .bind(id)
          .run();
        await accessTokenFor(env, id);
      })
    );

    // Still listed while unconfirmed, so its mail and calendars go on; its
    // Drive files then go to Finn's own store only (core's `planOf`).
    expect(
      listedOf(await personalListed(), [evas, finns]).map((each) =>
        each === "not listed" ? each : each.account
      )
    ).toStrictEqual([renamed, null]);
  });

  it("leaves out a shared connection, one not active, one of someone whose erasure began, and one whose connector doesn't say how its items name its account", async () => {
    const admin = someone("admin");
    const company = await connectAccount(providers, admin, mailboxAccount(), {
      scope: "shared",
    });
    const own = async () => {
      const person = someone();
      return await connectAccount(providers, person, ownAccount(person));
    };
    const disconnected = await own();
    const lapsed = await own();
    const erased = await own();
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "disconnected" })
      .where(eq(connections.id, disconnected));
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "needs_reauth" })
      .where(eq(connections.id, lapsed));
    const owner = await drizzle(env.DB)
      .select({ userId: connections.ownerUserId })
      .from(connections)
      .where(eq(connections.id, erased))
      .get();
    await drizzle(env.DB)
      .insert(erasedPeople)
      .values({ userId: owner?.userId ?? "", beganAt: new Date() });
    // An app that signs in with a key and says nothing of how its items
    // name its account (`ownReader`).
    const keyed = someone();
    const unnamed = await addConnection({
      provider: "sample-key",
      server: "sample-key",
      serverKind: "native",
      scope: "personal",
      ownerUserId: keyed.userId,
      accountId: `key-${keyed.userId}`,
      accountEmail: keyed.email,
    });

    expect(
      listedOf(await personalListed(), [
        company,
        disconnected,
        lapsed,
        erased,
        unnamed,
      ])
    ).toStrictEqual([
      "not listed",
      "not listed",
      "not listed",
      "not listed",
      "not listed",
    ]);
  });
});
