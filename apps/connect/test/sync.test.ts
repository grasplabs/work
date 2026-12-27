import type { PersonalConnection } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { accessTokenFor } from "../src/credentials/tokens.ts";
import { connections, erasedPeople } from "../src/db/schema.ts";
import {
  addConnection,
  connectAccount,
  mailboxAccount,
  ownAccount,
  someone,
} from "./connect.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { acmeDomain, acmeTenant } from "./provider-config.ts";

// The people's own connections the Brain reads,
// whatever syncs their connectors have (`listPersonalConnections`): never
// a shared one, one not active or of someone being erased, nor one whose
// connector doesn't say how its items name its account, and each with
// its own account as its items' readers name it, never another's.

const providers = fakeProviders();

const userinfoUrl = "https://openidconnect.googleapis.com/v1/userinfo";

/** Every person's own connection the Brain reads, as connect lists them. */
const personalListed = async (): Promise<PersonalConnection[]> => {
  const listed: PersonalConnection[] = [];
  let after: string | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page after the last
    const page = await exports.default.personalConnections({ after });
    listed.push(...page.connections);
    after = page.next;
  } while (after !== null);
  return listed;
};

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
    // Nor does Google's userinfo endpoint confirm his.
    const fetched =
      vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      new Request(input, init).url === userinfoUrl
        ? Response.json({
            sub: ownAccount(finn, "google").subject,
            email: finn.email,
            email_verified: false,
          })
        : await fetched(input, init)
    );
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
