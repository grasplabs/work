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

// The token vault: tokens sealed at rest, opened only with connect's key,
// refreshed one at a time, and gone for good on disconnect. The ways it
// could fail come first: a copy of the database read without the key, a
// ciphertext changed or moved to another connection, a rotated key, two
// refreshes racing (or one racing a disconnect) and storing stale tokens,
// a disconnect that leaves a usable grant behind.
//
// The lease that keeps refreshes one at a time fails in ways of its own. A
// vendor that rotates refresh tokens may take one sent twice as stolen and
// revoke the grant, so:
// - a holder that died must not hold it for good, nor one that failed;
// - a holder that stalled past it, its lease taken over, must not let the
//   new holder's go when it fails, or a third call sends the token again;
// - nor may it end the connection on a failure it heard late, while the new
//   holder's answer is still to come;
// - but tokens it got late may be the only good ones: they are kept, or
//   revoked where their grant is refused, never just dropped.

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

/** Waits until connect has sent its refresh to the provider. */
const refreshSent = async (): Promise<void> => {
  while (providers.tokenRequests("refresh_token").length === 0) {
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

/**
 * Two refreshes of a new connection, both with their request held open: the
 * first stalled past its lease, which the second then took over, and past
 * the time a call has to wait for one.
 */
const leaseTakenOver = async (provider: Account["provider"] = "microsoft") => {
  const connectionId = await connected(provider);
  await expire(connectionId);
  const held = Array.from({ length: 2 }, () => ({
    sent: Promise.withResolvers<true>(),
    answer: Promise.withResolvers<Response>(),
  }));
  /** Settles once a refresh beyond those two is sent. */
  const sentAgain = Promise.withResolvers<true>();
  let count = 0;
  providers.state.refresh = async () => {
    const request = held[count];
    count += 1;
    if (request === undefined) {
      sentAgain.resolve(true);
      return new Response(null, { status: 200 });
    }
    request.sent.resolve(true);
    return await request.answer.promise;
  };
  const [one, two] = held;
  if (one === undefined || two === undefined) {
    throw new Error("Two refreshes are held");
  }
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const first = accessTokenFor(env, connectionId);
  await one.sent.promise;
  const leasedRow = await tokenRow(connectionId);
  if (!leasedRow?.refreshUntil) {
    throw new Error("The first refresh holds no lease");
  }
  vi.setSystemTime(leasedRow.refreshUntil.getTime() + 1000);
  const second = accessTokenFor(env, connectionId);
  await two.sent.promise;
  return {
    connectionId,
    first,
    second,
    answerFirst: one.answer.resolve,
    answerSecond: two.answer.resolve,
    /** Settles once a call waits for the lease, or sends a refresh itself. */
    nextWaitsOrSends: async () => {
      const waits = Promise.withResolvers<true>();
      const wait = scheduler.wait.bind(scheduler);
      vi.spyOn(scheduler, "wait").mockImplementation(async (...args) => {
        waits.resolve(true);
        await wait(...args);
      });
      await Promise.race([waits.promise, sentAgain.promise]);
    },
  };
};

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

  it("that fails once its lapsed lease was taken over leaves the new holder's, so a third call waits", async () => {
    const { connectionId, first, second, ...held } = await leaseTakenOver();
    held.answerFirst(providers.oauthError("server_error", 503));
    await expect(outcome(first)).resolves.toBe("connection.refresh_failed");
    const third = accessTokenFor(env, connectionId);
    await held.nextWaitsOrSends();
    held.answerSecond(new Response(null, { status: 200 }));
    const token = await second;
    await expect(third).resolves.toBe(token);
    expect(providers.tokenRequests("refresh_token")).toHaveLength(2);
  });

  it("that hears the grant is gone once its lapsed lease was taken over leaves the connection to the new holder", async () => {
    const { connectionId, first, second, ...held } = await leaseTakenOver();
    const before = await tokenRow(connectionId);
    held.answerFirst(providers.oauthError("invalid_grant"));
    // It has no time left to wait for the new holder.
    await expect(outcome(first)).resolves.toBe("connection.refresh_failed");
    await expect(tokenRow(connectionId)).resolves.toStrictEqual(before);
    held.answerSecond(new Response(null, { status: 200 }));
    const token = await second;
    await expect(accessTokenFor(env, connectionId)).resolves.toBe(token);
    expect({
      refreshes: providers.tokenRequests("refresh_token").length,
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
    }).toStrictEqual({ refreshes: 2, status: "active", marks: [] });
  });

  it("that hears the grant is gone once its lapsed lease was taken over gives the token the new holder stored by then", async () => {
    const { connectionId, first, second, ...held } = await leaseTakenOver();
    held.answerSecond(new Response(null, { status: 200 }));
    const token = await second;
    held.answerFirst(providers.oauthError("invalid_grant"));
    await expect(first).resolves.toBe(token);
    expect({
      refreshes: providers.tokenRequests("refresh_token").length,
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
    }).toStrictEqual({ refreshes: 2, status: "active", marks: [] });
  });

  it("that succeeds once its lapsed lease was taken over keeps its tokens, though the new holder hears the grant is gone", async () => {
    const { connectionId, first, second, ...held } = await leaseTakenOver();
    held.answerFirst(new Response(null, { status: 200 }));
    const token = await first;
    expect(token).toBe(
      providers.state.issued.findLast((each) => each.startsWith("access"))
    );
    held.answerSecond(providers.oauthError("invalid_grant"));
    await expect(second).resolves.toBe(token);
    expect({
      refreshes: providers.tokenRequests("refresh_token").length,
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
    }).toStrictEqual({ refreshes: 2, status: "active", marks: [] });
  });

  it("that comes back with less than the grant held once its lapsed lease was taken over has its tokens revoked, though the new holder hears the grant is gone", async () => {
    const { connectionId, first, second, ...held } =
      await leaseTakenOver("google");
    providers.state.rotate = true;
    providers.state.refreshGranted = await grantLess(connectionId, gmailModify);
    held.answerFirst(new Response(null, { status: 200 }));
    const firstEnded = await outcome(first);
    const minted = providers.state.issued.at(-1);
    held.answerSecond(providers.oauthError("invalid_grant"));
    expect({
      first: firstEnded,
      second: await outcome(second),
      revoked: providers.revocations().map(({ form }) => form.get("token")),
      status: await statusOf(connectionId),
      marks: await marksOf(connectionId),
    }).toStrictEqual({
      first: "connect.connection_inactive",
      second: "connect.connection_inactive",
      revoked: [minted],
      status: "needs_reauth",
      marks: [{ provider: "google", reason: "scopes_changed" }],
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
    expect(refused).toStrictEqual([
      "connect.not_owner",
      "connect.not_owner",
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
