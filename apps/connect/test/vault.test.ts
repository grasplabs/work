import { deriveClientSecret } from "@grasp-os/shared/client-secrets";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { connections, connectionTokens, oauthFlows } from "../src/db/schema.ts";
import { finishConnection, resealFlows } from "../src/oauth.ts";
import {
  accessTokenFor,
  grantedScopesOf,
  resealTokens,
} from "../src/tokens.ts";
import { VaultError, vaultFor } from "../src/vault.ts";
import {
  agentFor,
  auditEvents,
  callAs,
  classesNow,
  connectAccount,
  mailboxAccount,
  outcome,
  ownAccount,
  runMaintenance,
  someone,
  startAs,
  stateOf,
} from "./connect.ts";
import { fakeProviders } from "./oauth-provider.ts";
import type { Account } from "./oauth-provider.ts";
import { leaseTaken, steeredDb } from "./racing-db.ts";

// The token vault: tokens sealed at rest, opened only with connect's key,
// refreshed one at a time, and gone for good on disconnect. The ways it
// could fail come first: a copy of the database read without the key, a
// ciphertext changed or moved to another connection, a rotated key, two
// refreshes racing (or one racing a disconnect) and storing stale tokens,
// a disconnect that leaves a usable grant behind.

const providers = fakeProviders();
const audit = auditEvents();

/** Another 32-byte key, as a rotation brings. */
const newKey = btoa("a-new-token-key-of-exactly-32-b!");

const tokenRow = async (connectionId: string) =>
  await drizzle(env.DB)
    .select()
    .from(connectionTokens)
    .where(eq(connectionTokens.connectionId, connectionId))
    .get();

const statusOf = async (connectionId: string) => {
  const row = await drizzle(env.DB)
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  return row?.status;
};

/** Makes the stored access token about to expire, so the next read refreshes. */
const expire = async (connectionId: string): Promise<void> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ accessExpiresAt: new Date(Date.now() + 1000) })
    .where(eq(connectionTokens.connectionId, connectionId));
};

/** Connects the person's own account at `provider`. */
const connected = async (
  provider: Account["provider"],
  person: ConnectionPerson = someone()
): Promise<string> =>
  await connectAccount(providers, person, ownAccount(person, provider));

const firstAccessToken = (): string =>
  providers.state.issued.find((token) => token.startsWith("access")) ?? "";

/**
 * Stores what a refresh in another isolate would: a new generation with a
 * fresh access token. Returns that token.
 */
const refreshedElsewhere = async (connectionId: string): Promise<string> => {
  const vault = await vaultFor(env);
  const row = await tokenRow(connectionId);
  const theirs = `access-from-elsewhere-${crypto.randomUUID()}`;
  const sealed = await vault?.seal(
    JSON.stringify({ accessToken: theirs, refreshToken: "refresh-elsewhere" }),
    `token:${connectionId}`
  );
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({
      sealed: sealed ?? "",
      accessExpiresAt: new Date(Date.now() + 3_600_000),
      generation: (row?.generation ?? 0) + 1,
      refreshUntil: null,
    })
    .where(eq(connectionTokens.connectionId, connectionId));
  return theirs;
};

/** The grant `connectionId`'s tokens hold now, as its answer listed it, less `right`. */
const grantLess = async (
  connectionId: string,
  right: string
): Promise<string> =>
  ((await grantedScopesOf(env, connectionId)) ?? "")
    .split(" ")
    .filter((each) => each !== right)
    .join(" ");

/** Google's right to change mail, which a consent by default asks. */
const gmailModify = "https://www.googleapis.com/auth/gmail.modify";

/** The details of the events that marked `connectionId` for connecting again. */
const marksOf = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target }) =>
        action === "connection.needs_reauth" && target?.id === connectionId
    )
    .map(({ detail }) => detail);
};

/**
 * The `oauth.renewal_lost_rights` lines connect logs from now on in the
 * test: each a connection marked for the rights its renewal lost.
 */
const lostRightsLogged = (): unknown[] => {
  const lines: unknown[] = [];
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
    if (
      typeof line === "object" &&
      line !== null &&
      "event" in line &&
      line.event === "oauth.renewal_lost_rights"
    ) {
      lines.push(line);
    }
  });
  return lines;
};

/** Waits until connect has sent `count` refreshes to the provider. */
const refreshSent = async (count = 1): Promise<void> => {
  while (providers.tokenRequests("refresh_token").length < count) {
    // oxlint-disable-next-line no-await-in-loop -- polls the fake provider
    await scheduler.wait(5);
  }
};

describe("sealed tokens", () => {
  it("open with connect's key and no other", async () => {
    const connectionId = await connected("microsoft");
    await expect(accessTokenFor(env, connectionId)).resolves.toBe(
      firstAccessToken()
    );
    await expect(
      accessTokenFor({ ...env, TOKEN_ENCRYPTION_KEY: newKey }, connectionId)
    ).rejects.toThrow(VaultError);
  });

  it("don't open once changed, and the provider isn't asked", async () => {
    const connectionId = await connected("microsoft");
    const row = await tokenRow(connectionId);
    const sealed = row?.sealed ?? "";
    const flipped = `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`;
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ sealed: flipped })
      .where(eq(connectionTokens.connectionId, connectionId));
    await expect(accessTokenFor(env, connectionId)).rejects.toThrow(VaultError);
    expect(providers.tokenRequests("refresh_token")).toStrictEqual([]);
  });

  it("don't open when moved to another connection", async () => {
    const annas = await connected("microsoft");
    const bobs = await connected("microsoft");
    const annasRow = await tokenRow(annas);
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ sealed: annasRow?.sealed ?? "" })
      .where(eq(connectionTokens.connectionId, bobs));
    await expect(accessTokenFor(env, bobs)).rejects.toThrow(VaultError);
  });

  it("survive a key rotation: opened with the previous key, then sealed again with the new one", async () => {
    const connectionId = await connected("microsoft");
    const rotating = {
      ...env,
      TOKEN_ENCRYPTION_KEY: newKey,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
    };
    const rotated = { ...env, TOKEN_ENCRYPTION_KEY: newKey };
    await expect(accessTokenFor(rotating, connectionId)).resolves.toBe(
      firstAccessToken()
    );
    await expect(accessTokenFor(rotated, connectionId)).rejects.toThrow(
      VaultError
    );
    // The clock seals them again; then the previous key can go.
    await resealTokens(rotating);
    const newVault = await vaultFor(rotated);
    const resealed = await tokenRow(connectionId);
    expect(resealed?.sealed.split(".")[1]).toBe(newVault?.keyId);
    await expect(accessTokenFor(rotated, connectionId)).resolves.toBe(
      firstAccessToken()
    );
  });

  it("let a flow started before a key rotation finish after it", async () => {
    const person = someone();
    const url = await startAs(person);
    const code = providers.authorize(url.href, ownAccount(person));
    const rotating = {
      ...env,
      TOKEN_ENCRYPTION_KEY: newKey,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
    };
    await resealFlows(rotating);
    const rotated = { ...env, TOKEN_ENCRYPTION_KEY: newKey };
    await expect(
      outcome(
        finishConnection(rotated, {
          person,
          ...classesNow,
          state: stateOf(url),
          code,
        })
      )
    ).resolves.toBe("ok");
  });

  it("need a key of 32 bytes: anything else seals nothing", async () => {
    const keys = ["", "short", btoa("31-bytes-is-one-byte-too-short!")];
    const vaults = await Promise.all(
      keys.map(
        async (key) => await vaultFor({ ...env, TOKEN_ENCRYPTION_KEY: key })
      )
    );
    expect(vaults).toStrictEqual([undefined, undefined, undefined]);
  });
});

describe("refreshing", () => {
  it("gets a new access token once the stored one is about to expire, and keeps it", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const before = await tokenRow(connectionId);
    const refreshed = await accessTokenFor(env, connectionId);
    expect(refreshed).not.toBe(firstAccessToken());
    await expect(accessTokenFor(env, connectionId)).resolves.toBe(refreshed);
    expect(providers.tokenRequests("refresh_token")).toHaveLength(1);
    await expect(tokenRow(connectionId)).resolves.toMatchObject({
      generation: (before?.generation ?? 0) + 1,
      refreshUntil: null,
    });
  });

  it("keeps a rotated refresh token, or the old one when the provider doesn't rotate", async () => {
    const connectionId = await connected("microsoft");
    const firstRefreshToken = providers.state.issued.find((token) =>
      token.startsWith("refresh")
    );
    await expire(connectionId);
    await accessTokenFor(env, connectionId);
    const rotatedRefreshToken = providers.state.issued.at(-1);
    providers.state.rotate = false;
    await expire(connectionId);
    await accessTokenFor(env, connectionId);
    await expire(connectionId);
    await accessTokenFor(env, connectionId);
    expect(
      providers
        .tokenRequests("refresh_token")
        .map(({ form }) => form.get("refresh_token"))
    ).toStrictEqual([
      firstRefreshToken,
      rotatedRefreshToken,
      rotatedRefreshToken,
    ]);
  });

  it("happens once for calls that need it at the same time", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const tokens = await Promise.all(
      Array.from(
        { length: 5 },
        async () => await accessTokenFor(env, connectionId)
      )
    );
    expect(new Set(tokens).size).toBe(1);
    expect(providers.tokenRequests("refresh_token")).toHaveLength(1);
  });

  it("waits for a refresh under way elsewhere instead of starting another", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    // Another isolate holds the lease, and stores its result shortly.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ refreshUntil: new Date(Date.now() + 10_000) })
      .where(eq(connectionTokens.connectionId, connectionId));
    const waiting = accessTokenFor(env, connectionId);
    await scheduler.wait(250);
    const theirs = await refreshedElsewhere(connectionId);
    await expect(waiting).resolves.toBe(theirs);
    expect(providers.tokenRequests("refresh_token")).toStrictEqual([]);
  });

  it("takes over a lease whose holder is gone", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ refreshUntil: new Date(Date.now() - 1) })
      .where(eq(connectionTokens.connectionId, connectionId));
    await expect(accessTokenFor(env, connectionId)).resolves.not.toBe(
      firstAccessToken()
    );
    expect(providers.tokenRequests("refresh_token")).toHaveLength(1);
  });

  it("taken over from a call whose lease ran out stays the new holder's when that call lets go late", async () => {
    // The lease runs out on a clock that stands still until it is moved.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    // The provider holds the first two refreshes until told to answer.
    const held: PromiseWithResolvers<boolean>[] = [];
    providers.state.refresh = async () => {
      if (held.length === 2) {
        return new Response(null, { status: 200 });
      }
      const answer = Promise.withResolvers<boolean>();
      held.push(answer);
      return (await answer.promise)
        ? new Response(null, { status: 200 })
        : new Response("Unavailable", { status: 503 });
    };
    const late = outcome(accessTokenFor(env, connectionId));
    await refreshSent();
    // Its lease runs out with its refresh under way, and another call
    // takes it over.
    const leased = await tokenRow(connectionId);
    const leaseEnds = leased?.refreshUntil;
    if (leaseEnds === null || leaseEnds === undefined) {
      throw new Error("Expected the first call's lease");
    }
    vi.setSystemTime(leaseEnds);
    const takenOver = accessTokenFor(env, connectionId);
    await refreshSent(2);
    // The first lets go late, its provider down.
    held[0]?.resolve(false);
    const lateAnswer = await late;
    // A call after that finds the lease held, and the one that took it
    // over stores its token.
    const third = accessTokenFor(
      {
        ...env,
        DB: steeredDb(leaseTaken, async (run) => {
          const taken = await run();
          held[1]?.resolve(true);
          return taken;
        }),
      },
      connectionId
    );
    const theirs = await takenOver;

    expect({
      lateAnswer,
      third: await third,
      refreshes: providers.tokenRequests("refresh_token").length,
    }).toStrictEqual({
      lateAnswer: "connection.refresh_failed",
      // The token the call that took over got: no second refresh beside it.
      third: theirs,
      refreshes: 2,
    });
  });

  it("that hears the grant is gone as its tokens are sealed again with a new key lets go of its lease, and the next try marks the connection", async () => {
    // A lease never runs out on a clock that stands still: only letting
    // go of it lets the next try take it.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const rotating = {
      ...env,
      TOKEN_ENCRYPTION_KEY: newKey,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
    };
    const resealed = Promise.withResolvers<boolean>();
    providers.state.refresh = async () => {
      await resealed.promise;
      return providers.oauthError("invalid_grant");
    };
    // Each try to take the lease; a third would mean the first was never
    // let go, and ends the call at once rather than wait on it.
    let takes = 0;
    const refreshing = outcome(
      accessTokenFor(
        {
          ...rotating,
          DB: steeredDb(leaseTaken, async (run) => {
            takes += 1;
            if (takes > 2) {
              throw new Error("The lease was taken a third time");
            }
            return await run();
          }),
        },
        connectionId
      )
    );
    await refreshSent();
    await resealTokens(rotating);
    resealed.resolve(true);

    expect({
      answer: await refreshing,
      takes,
      status: await statusOf(connectionId),
      tokens: await tokenRow(connectionId),
      // The same refused refresh token, asked again of the row as sealed now.
      refreshes: providers.tokenRequests("refresh_token").length,
    }).toStrictEqual({
      answer: "connect.connection_inactive",
      takes: 2,
      status: "needs_reauth",
      tokens: undefined,
      refreshes: 2,
    });
  });

  it("that finishes after a disconnect stores nothing, and its tokens are revoked", async () => {
    const person = someone();
    const connectionId = await connected("google", person);
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = outcome(accessTokenFor(env, connectionId));
    await refreshSent();
    await exports.default.disconnect({ person, connectionId });
    provider.resolve(new Response(null, { status: 200 }));
    await expect(refreshing).resolves.toBe("connect.connection_inactive");
    await expect(tokenRow(connectionId)).resolves.toBeUndefined();
    // The disconnect revoked the stored grant; the refresh's new one too.
    const minted = providers.state.issued.at(-1);
    expect(
      providers.revocations().map(({ form }) => form.get("token"))
    ).toContain(minted);
  });

  it("that finishes after a disconnect whose revoke is owed stores nothing, and goes no further", async () => {
    const person = someone();
    const connectionId = await connected("google", person);
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = outcome(accessTokenFor(env, connectionId));
    await refreshSent();
    // Google is down for the disconnect's revoke: it is owed.
    providers.state.revoke = () => providers.oauthError("server_error", 503);
    await exports.default.disconnect({ person, connectionId });
    provider.resolve(new Response(null, { status: 200 }));

    await expect(refreshing).resolves.toBe("connect.connection_inactive");
    await expect(tokenRow(connectionId)).resolves.toBeUndefined();
  });

  it("that loses to one elsewhere (its lease lapsed) gives the stored token, and revokes nothing", async () => {
    const person = someone();
    const connectionId = await connected("google", person);
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = accessTokenFor(env, connectionId);
    await refreshSent();
    const theirs = await refreshedElsewhere(connectionId);
    provider.resolve(new Response(null, { status: 200 }));
    await expect(refreshing).resolves.toBe(theirs);
    // Revoking what it got would revoke the grant the winner's tokens are
    // from: Google revokes a grant as a whole.
    expect(providers.revocations()).toStrictEqual([]);
    expect(providers.grantHolds(ownAccount(person, "google"))).toBeTruthy();
  });

  it("that hears the grant is gone after one elsewhere replaced it leaves the connection be", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = accessTokenFor(env, connectionId);
    await refreshSent();
    const theirs = await refreshedElsewhere(connectionId);
    provider.resolve(providers.oauthError("invalid_grant"));
    await expect(refreshing).resolves.toBe(theirs);
    await expect(statusOf(connectionId)).resolves.toBe("active");
    const audited = await audit.events();
    expect(
      audited.filter(({ action }) => action === "connection.needs_reauth")
    ).toStrictEqual([]);
  });

  it("that two calls wait on, coming back with less than the grant held, marks the connection once", async () => {
    const connectionId = await connected("microsoft");
    providers.state.refreshGranted = await grantLess(
      connectionId,
      "Mail.ReadWrite"
    );
    const logged = lostRightsLogged();
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const first = outcome(accessTokenFor(env, connectionId));
    await refreshSent();
    const second = outcome(accessTokenFor(env, connectionId));
    provider.resolve(new Response(null, { status: 200 }));
    expect({
      first: await first,
      second: await second,
      refreshes: providers.tokenRequests("refresh_token").length,
      status: await statusOf(connectionId),
      tokens: await tokenRow(connectionId),
      marks: await marksOf(connectionId),
      logged,
    }).toStrictEqual({
      first: "connect.connection_inactive",
      second: "connect.connection_inactive",
      refreshes: 1,
      status: "needs_reauth",
      tokens: undefined,
      marks: [{ provider: "microsoft", reason: "scopes_changed" }],
      logged: [
        {
          event: "oauth.renewal_lost_rights",
          provider: "microsoft",
          // With what it took in.
          lost: "mail.read mail.readwrite",
        },
      ],
    });
  });

  it("that loses to one elsewhere (its lease lapsed), coming back with less than the grant held, gives the stored token and revokes nothing", async () => {
    const person = someone();
    const connectionId = await connected("google", person);
    providers.state.refreshGranted = await grantLess(connectionId, gmailModify);
    const logged = lostRightsLogged();
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = accessTokenFor(env, connectionId);
    await refreshSent();
    const theirs = await refreshedElsewhere(connectionId);
    provider.resolve(new Response(null, { status: 200 }));
    await expect(refreshing).resolves.toBe(theirs);
    // Revoking what it got would revoke the grant the winner's tokens are
    // from: Google revokes a grant as a whole.
    expect({
      revoked: providers.revocations(),
      grantHolds: providers.grantHolds(ownAccount(person, "google")),
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
      logged,
    }).toStrictEqual({
      revoked: [],
      grantHolds: true,
      status: "active",
      marks: [],
      // Nothing was marked, so nothing says rights were lost.
      logged: [],
    });
  });

  it("still under way when its connection was reconnected, coming back with less than the old grant held, leaves the new tokens and their grant be", async () => {
    const person = someone();
    const account = ownAccount(person, "google");
    const connectionId = await connected("google", person);
    providers.state.refreshGranted = await grantLess(connectionId, gmailModify);
    const logged = lostRightsLogged();
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = accessTokenFor(env, connectionId);
    await refreshSent();
    // Meanwhile a refresh elsewhere (this one's lease lapsed) heard the
    // grant was gone, and the person connected the account again.
    const db = drizzle(env.DB);
    await db
      .delete(connectionTokens)
      .where(eq(connectionTokens.connectionId, connectionId));
    await db
      .update(connections)
      .set({ status: "needs_reauth" })
      .where(eq(connections.id, connectionId));
    await expect(connectAccount(providers, person, account)).resolves.toBe(
      connectionId
    );
    const reconnected = providers.state.issued.findLast((token) =>
      token.startsWith("access")
    );
    // The old grant's narrower renewal arrives now: it isn't about these
    // tokens.
    provider.resolve(new Response(null, { status: 200 }));
    await expect(refreshing).resolves.toBe(reconnected);
    expect({
      revoked: providers.revocations(),
      grantHolds: providers.grantHolds(account),
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
      logged,
    }).toStrictEqual({
      revoked: [],
      grantHolds: true,
      status: "active",
      marks: [],
      // Nothing was marked, so nothing says rights were lost.
      logged: [],
    });
  });

  it("still under way when its connection was reconnected leaves the new tokens be", async () => {
    const person = someone();
    const account = ownAccount(person, "microsoft");
    const connectionId = await connected("microsoft", person);
    await expire(connectionId);
    const provider = Promise.withResolvers<Response>();
    providers.state.refresh = async () => await provider.promise;
    const refreshing = accessTokenFor(env, connectionId);
    await refreshSent();
    // Meanwhile a refresh elsewhere (this one's lease lapsed) heard the
    // grant was gone, and the person connected the account again.
    const db = drizzle(env.DB);
    await db
      .delete(connectionTokens)
      .where(eq(connectionTokens.connectionId, connectionId));
    await db
      .update(connections)
      .set({ status: "needs_reauth" })
      .where(eq(connections.id, connectionId));
    await expect(connectAccount(providers, person, account)).resolves.toBe(
      connectionId
    );
    const reconnected = providers.state.issued.findLast((token) =>
      token.startsWith("access")
    );
    // The old grant's refusal arrives now: it isn't about these tokens.
    provider.resolve(providers.oauthError("invalid_grant"));
    await expect(refreshing).resolves.toBe(reconnected);
    await expect(statusOf(connectionId)).resolves.toBe("active");
    await expect(accessTokenFor(env, connectionId)).resolves.toBe(reconnected);
  });

  it("marks the connection for reconnecting once the grant is gone, and records it", async () => {
    const person = someone();
    const connectionId = await connected("microsoft", person);
    await expire(connectionId);
    providers.state.refresh = () => providers.oauthError("invalid_grant");
    await expect(outcome(accessTokenFor(env, connectionId))).resolves.toBe(
      "connect.connection_inactive"
    );
    await expect(statusOf(connectionId)).resolves.toBe("needs_reauth");
    await expect(tokenRow(connectionId)).resolves.toBeUndefined();
    const audited = await audit.events();
    expect(audited.at(-1)).toMatchObject({
      actor: { type: "system" },
      action: "connection.needs_reauth",
      target: { id: connectionId },
    });
    await expect(
      outcome(
        callAs(agentFor(person.userId), {
          connectionId,
          action: "users.messages.list",
          input: {},
        })
      )
    ).resolves.toBe("connect.connection_inactive");
  });

  it("keeps the grant when the provider is down or busy", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const failures = [
      () => providers.oauthError("server_error", 503),
      () => providers.oauthError("invalid_grant", 500),
      () => providers.oauthError("temporarily_unavailable", 429),
      () => new Response("<html>WAF</html>", { status: 403 }),
    ];
    const outcomes: string[] = [];
    for (const failure of failures) {
      providers.state.refresh = failure;
      // oxlint-disable-next-line no-await-in-loop -- one failure after another
      outcomes.push(await outcome(accessTokenFor(env, connectionId)));
    }
    expect(outcomes).toStrictEqual(
      failures.map(() => "connection.refresh_failed")
    );
    await expect(statusOf(connectionId)).resolves.toBe("active");
    // The lease was let go: the next call refreshes.
    providers.state.refresh = undefined;
    await expect(accessTokenFor(env, connectionId)).resolves.not.toBe(
      firstAccessToken()
    );
  });
});

describe("disconnecting", () => {
  it("revokes the grant at Google, deletes the tokens and records it", async () => {
    const person = someone();
    const connectionId = await connected("google", person);
    const refreshToken = providers.state.issued.find((token) =>
      token.startsWith("refresh")
    );
    await expect(
      exports.default.disconnect({ person, connectionId })
    ).resolves.toStrictEqual({ revoked: true });
    expect(
      providers.revocations().map(({ form }) => form.get("token"))
    ).toStrictEqual([refreshToken]);
    await expect(tokenRow(connectionId)).resolves.toBeUndefined();
    const audited = await audit.events();
    expect(audited.at(-1)).toMatchObject({
      actor: { type: "person", userId: person.userId },
      action: "connection.disconnect",
      target: { type: "connection", id: connectionId },
      detail: { outcome: "ok", revoked: true },
    });
    await expect(
      outcome(
        callAs(agentFor(person.userId), {
          connectionId,
          action: "users.messages.list",
          input: {},
        })
      )
    ).resolves.toBe("connect.connection_inactive");
  });

  it("deletes the tokens where the provider can't revoke them, or is down, and owes the revoke where it is down", async () => {
    const person = someone();
    const microsoft = await connected("microsoft", person);
    const google = await connected("google", person);
    providers.state.revoke = () => providers.oauthError("server_error", 503);
    const results = await Promise.all(
      [microsoft, google].map(
        async (connectionId) =>
          await exports.default.disconnect({ person, connectionId })
      )
    );
    expect(results).toStrictEqual([{ revoked: false }, { revoked: false }]);
    const [microsoftTokens, googleTokens] = await Promise.all([
      tokenRow(microsoft),
      tokenRow(google),
    ]);
    // Microsoft has no revocation endpoint: nothing is owed. Google's
    // revoke is owed (src/revocations.ts), with a sealed copy of its own.
    const owed = await env.DB.prepare(
      "SELECT connection_id AS id FROM token_revocations WHERE connection_id IN (?, ?)"
    )
      .bind(microsoft, google)
      .all<{ id: string }>();
    expect({
      microsoft: microsoftTokens,
      google: googleTokens,
      owed: owed.results.map(({ id }) => id),
    }).toStrictEqual({
      microsoft: undefined,
      google: undefined,
      owed: [google],
    });
    await expect(
      Promise.all([statusOf(microsoft), statusOf(google)])
    ).resolves.toStrictEqual(["disconnected", "disconnected"]);
  });

  it("of a personal connection is for its owner only, and of a shared one for admins only", async () => {
    const anna = someone();
    const admin = someone("admin");
    const annas = await connected("microsoft", anna);
    const shared = await connectAccount(providers, admin, mailboxAccount(), {
      scope: "shared",
    });
    const refused = await Promise.all([
      outcome(
        exports.default.disconnect({ person: someone(), connectionId: annas })
      ),
      outcome(
        exports.default.disconnect({ person: admin, connectionId: annas })
      ),
      outcome(
        exports.default.disconnect({ person: anna, connectionId: shared })
      ),
    ]);
    // Someone else's personal connection is answered as one that doesn't
    // exist, so nobody learns it does.
    expect(refused).toStrictEqual([
      "connect.connection_not_found",
      "connect.connection_not_found",
      "role.forbidden",
    ]);
    await expect(
      Promise.all([statusOf(annas), statusOf(shared)])
    ).resolves.toStrictEqual(["active", "active"]);
    await expect(
      exports.default.disconnect({ person: admin, connectionId: shared })
    ).resolves.toStrictEqual({ revoked: false });
    const audited = await audit.events();
    expect(
      audited
        .filter(({ action }) => action === "connection.disconnect")
        .map(({ detail }) => detail.outcome)
    ).toStrictEqual(["refused", "refused", "refused", "ok"]);
  });
});

describe("the clock", () => {
  it("drops flows nobody finished in time", async () => {
    const person = someone();
    await startAs(person);
    await drizzle(env.DB)
      .update(oauthFlows)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(oauthFlows.userId, person.userId));
    await runMaintenance();
    await expect(
      drizzle(env.DB)
        .select()
        .from(oauthFlows)
        .where(eq(oauthFlows.userId, person.userId))
    ).resolves.toStrictEqual([]);
  });
});

describe("when something breaks", () => {
  it("a token that doesn't open doesn't hold up resealing the rest", async () => {
    const broken = await connected("microsoft");
    const fine = await connected("microsoft");
    const row = await tokenRow(broken);
    const sealed = row?.sealed ?? "";
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({
        sealed: `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`,
      })
      .where(eq(connectionTokens.connectionId, broken));
    const rotating = {
      ...env,
      TOKEN_ENCRYPTION_KEY: newKey,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
    };
    await resealTokens(rotating);
    // It can never be used: its connection is marked for reconnecting.
    await expect(
      Promise.all([statusOf(broken), tokenRow(broken)])
    ).resolves.toStrictEqual(["needs_reauth", undefined]);
    const newVault = await vaultFor(rotating);
    const resealed = await tokenRow(fine);
    expect(resealed?.sealed.split(".")[1]).toBe(newVault?.keyId);
  });

  it("a refresh lets its lease go whatever fails", async () => {
    const connectionId = await connected("microsoft");
    await expire(connectionId);
    const row = await tokenRow(connectionId);
    const sealed = row?.sealed ?? "";
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({
        sealed: `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`,
      })
      .where(eq(connectionTokens.connectionId, connectionId));
    await expect(accessTokenFor(env, connectionId)).rejects.toThrow(VaultError);
    await expect(tokenRow(connectionId)).resolves.toMatchObject({
      refreshUntil: null,
    });
  });

  it("two disconnects at once are recorded once", async () => {
    const person = someone();
    const connectionId = await connected("microsoft", person);
    await Promise.all([
      exports.default.disconnect({ person, connectionId }),
      exports.default.disconnect({ person, connectionId }),
    ]);
    const audited = await audit.events();
    expect(
      audited.filter(
        ({ action, detail }) =>
          action === "connection.disconnect" && detail.outcome === "ok"
      )
    ).toHaveLength(1);
  });
});

/** A vault key as the admin derives it for generation `generation`. */
const derivedKey = async (generation: number) =>
  await deriveClientSecret(
    "test-client-key",
    "token-encryption",
    "acme",
    generation,
    "base64"
  );

describe("a vault key the admin derives", () => {
  it("seals and opens, and still opens what the previous generation sealed", async () => {
    const [first, second] = await Promise.all([derivedKey(1), derivedKey(2)]);
    const before = await vaultFor({ ...env, TOKEN_ENCRYPTION_KEY: first });
    const after = await vaultFor({
      ...env,
      TOKEN_ENCRYPTION_KEY: second,
      TOKEN_ENCRYPTION_KEY_PREVIOUS: first,
    });
    if (before === undefined || after === undefined) {
      throw new Error("expected the derived keys to make vaults");
    }
    const sealed = await before.seal("refresh-token", "connection-1");

    await expect(after.open(sealed, "connection-1")).resolves.toBe(
      "refresh-token"
    );
    expect(after.keyId).not.toBe(before.keyId);
  });
});
