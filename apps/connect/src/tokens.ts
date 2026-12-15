import { maxRetryAfterSeconds } from "@grasp-os/runtime/connector";
import {
  clientConnectorIdSchema,
  connectErrors,
  connectionErrors,
} from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, exists, isNull, like, lte, not, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { recordEventIf } from "./audit.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import { outbound } from "./company-network.ts";
import { pastAddressesAfter } from "./connections.ts";
import {
  clientProviderOf,
  providerConfigFor,
  serverStands,
  stillServes,
} from "./connector-providers.ts";
import {
  connections,
  connectionTokens,
  tokenRevocations,
} from "./db/schema.ts";
import { ownerErased } from "./erased-people.ts";
import {
  expirySkewMs,
  isInvalidGrant,
  refreshTokens,
  revokeToken,
} from "./oauth-client.ts";
import type { TokenSet } from "./oauth-client.ts";
import { oweRevoke, revocable } from "./owed-revokes.ts";
import {
  grantKept,
  holdsClassRights,
  rightsFor,
  rightsLost,
} from "./provider-rights.ts";
import {
  bearer,
  providerFor,
  scopesLacking,
  renewalHolds,
  renewedAsGranted,
} from "./providers.ts";
import type {
  ConnectorServer,
  Credential,
  LoginProviderConfig,
  OAuthClientCredentials,
  OAuthProviderConfig,
  ProviderConfig,
} from "./providers.ts";
import { minSessionMs } from "./session-login.ts";
import { resealBatchSize, VaultError, vaultFor } from "./vault.ts";
import type { Vault } from "./vault.ts";

// The token vault: each connection's tokens, its API key, or its login's
// fields and session, sealed (src/vault.ts), in connect's D1. Nothing
// here is reachable over RPC: tokens and keys never leave connect, except
// as the credential of one call, which a connector's egress handler adds
// to the call's requests (threat model R1). A refresh token never leaves
// at all: only its token endpoint sees it.

/**
 * The host a connection signed in with for each of its connector's host
 * templates (runtime's `filledHost`), sealed with its tokens or key: they
 * can't be changed apart from the credential, so pointing a connection
 * at another host takes signing in again (GRA-2350).
 */
const connectionHostsSchema = z.record(z.string(), z.string()).optional();

/**
 * What a connection's sealed value holds: OAuth tokens, or an API key and,
 * for a shared connection reached through the company network, the one
 * address its requests go to (company-network.ts): sealed with the key,
 * so the address can't be changed apart from it.
 */
const storedTokensSchema = z.union([
  z.strictObject({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    hosts: connectionHostsSchema,
  }),
  z.strictObject({
    apiKey: z.string().min(1),
    companyNetwork: z.string().min(1).optional(),
    hosts: connectionHostsSchema,
  }),
  // A login's fields, by name, as the person gave them, and the session
  // the last login answered with (session-login.ts).
  z.strictObject({
    login: z.record(z.string(), z.string()),
    session: z.string().min(1),
    companyNetwork: z.string().min(1).optional(),
    hosts: connectionHostsSchema,
  }),
]);
type StoredTokens = z.infer<typeof storedTokensSchema>;
type StoredOAuthTokens = Extract<StoredTokens, { refreshToken: string }>;
type StoredLogin = Extract<StoredTokens, { login: unknown }>;

/**
 * When an API key's "access" expires: never, as far as connect goes. A key
 * the app stopped taking fails the call, until the person gives the
 * connection a new one (`connectWithKey`).
 */
export const apiKeyExpiresAt = Date.UTC(9999, 11, 31);

/** A connection's tokens are sealed for that connection only. */
const sealContext = (connectionId: string): string => `token:${connectionId}`;

/**
 * How long one refresh holds its lease: past the token request's own
 * timeout, so a lease only lapses when its holder is gone.
 */
const refreshLeaseMs = 15_000;
/** How often a call waiting for another's refresh looks again. */
const refreshPollMs = 100;

type TokenRow = typeof connectionTokens.$inferSelect;

const sealTokens = async (
  vault: Vault,
  connectionId: string,
  tokens: StoredTokens
): Promise<string> =>
  await vault.seal(JSON.stringify(tokens), sealContext(connectionId));

const openTokens = async (
  vault: Vault,
  row: Pick<TokenRow, "connectionId" | "sealed">
): Promise<StoredTokens> =>
  storedTokensSchema.parse(
    JSON.parse(await vault.open(row.sealed, sealContext(row.connectionId)))
  );

/** The OAuth tokens a row holds; an API key's row has none. */
const openOAuthTokens = async (
  vault: Vault,
  row: Pick<TokenRow, "connectionId" | "sealed">
): Promise<StoredOAuthTokens> => {
  const tokens = await openTokens(vault, row);
  if (!("refreshToken" in tokens)) {
    throw connectErrors.create("connect.connection_inactive");
  }
  return tokens;
};

const accessTokenOf = async (
  vault: Vault,
  row: Pick<TokenRow, "connectionId" | "sealed">
): Promise<string> => {
  const { accessToken } = await openOAuthTokens(vault, row);
  return accessToken;
};

/** What of a sign-in's tokens, key or login is sealed. */
const sealedOf = (tokens: StoredTokens): StoredTokens => {
  const { hosts } = tokens;
  if ("apiKey" in tokens) {
    const { apiKey, companyNetwork } = tokens;
    return { apiKey, companyNetwork, hosts };
  }
  if ("login" in tokens) {
    const { login, session, companyNetwork } = tokens;
    return { login, session, companyNetwork, hosts };
  }
  const { accessToken, refreshToken } = tokens;
  return { accessToken, refreshToken, hosts };
};

/**
 * The row that stores the tokens of a new grant: a new connection's, or a
 * reconnected one's. Its generation starts at the time, which no earlier
 * row of the connection reached, so a refresh still under way for the
 * tokens it had before it was reconnected can't pass for one of these.
 */
export const firstTokens = async (
  vault: Vault,
  connectionId: string,
  tokens: StoredTokens & { expiresAt: number; scope?: string },
  now: Date
): Promise<TokenRow> => ({
  connectionId,
  sealed: await sealTokens(vault, connectionId, sealedOf(tokens)),
  accessExpiresAt: new Date(tokens.expiresAt),
  generation: now.getTime(),
  refreshUntil: null,
  grantedScopes: tokens.scope ?? null,
  updatedAt: now,
  // Stored as a new row (a new connection, or one connected again after
  // its grant was lost), it starts unpaused; a grant renewed in place
  // keeps the pause, which is the same account's.
  pausedUntil: null,
});

/**
 * Revokes tokens that were minted but won't be kept, so no usable grant is
 * left behind that nobody holds (threat model CN14). Only when no live
 * connection holds the grant: where the grant is the account's
 * (`accountWideGrant`), revoking any of its tokens revokes it all. Best effort:
 * logged, never thrown.
 */
export const discardMint = async (
  provider: OAuthProviderConfig,
  client: OAuthClientCredentials,
  tokens: Pick<TokenSet, "accessToken" | "refreshToken">
): Promise<void> => {
  try {
    const revoked = await revokeToken(
      provider,
      client,
      tokens.refreshToken ?? tokens.accessToken
    );
    if (!revoked) {
      // No endpoint to revoke at: kept nowhere, it lapses.
      log.info("oauth.discard_unavailable", { provider: provider.id });
    }
  } catch (error) {
    log.warn("oauth.discard_failed", {
      provider: provider.id,
      ...errorFields(error),
    });
  }
};

const readRow = async (
  db: D1Database,
  connectionId: string
): Promise<TokenRow | undefined> =>
  await drizzle(db)
    .select()
    .from(connectionTokens)
    .where(eq(connectionTokens.connectionId, connectionId))
    .get();

/**
 * What connection `connectionId`'s tokens were last granted, as the
 * provider's answer listed it: null when connect didn't keep it, or holds
 * no tokens of it.
 */
export const grantedScopesOf = async (
  env: Env,
  connectionId: string
): Promise<string | null> => {
  const row = await readRow(env.DB, connectionId);
  return row?.grantedScopes ?? null;
};

const isFresh = (row: TokenRow, now: number): boolean =>
  row.accessExpiresAt.getTime() - expirySkewMs > now;

/** The row as read: this connection's tokens, still at this generation. */
const unchanged = (row: TokenRow): SQL =>
  sql`${connectionTokens.connectionId} = ${row.connectionId} AND ${connectionTokens.generation} = ${row.generation}`;

/**
 * The row as read, its sealed credential too: never another written at the
 * same generation, such as one stored anew for a connection whose row was
 * deleted in the same millisecond (`firstTokens`). Not where a renewal
 * stores what it got (`storeRefreshed`): a reseal under a new vault key
 * (`resealBatch`) keeps the generation and seals the same tokens anew, and
 * a renewal under way then must still store what it minted.
 */
const asRead = (row: TokenRow): SQL =>
  sql`${unchanged(row)} AND ${connectionTokens.sealed} = ${row.sealed}`;

/** Whether connection `connectionId` is disconnected. */
const disconnected = async (
  db: D1Database,
  connectionId: string
): Promise<boolean> => {
  const [row] = await drizzle(db)
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, connectionId));
  return row?.status === "disconnected";
};

/** That `row`'s connection isn't disconnected, as SQL. */
const notDisconnected = (row: TokenRow): SQL =>
  sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${row.connectionId} AND ${connections.status} <> 'disconnected')`;

/**
 * Takes the refresh lease on `row`, unless someone holds it, and only
 * while a connector's row still holds `server`: a move deletes `row`
 * with it, so a row leased is the server's that issued it. When the lease
 * taken ends, which names it (`releaseLease`); `undefined` if none was.
 */
const takeLease = async (
  db: D1Database,
  row: TokenRow,
  server: ConnectorServer | undefined,
  now: number
): Promise<Date | undefined> => {
  const lease = new Date(now + refreshLeaseMs);
  const taken = await drizzle(db)
    .update(connectionTokens)
    .set({ refreshUntil: lease })
    .where(
      and(
        asRead(row),
        server === undefined ? undefined : serverStands(server),
        or(
          isNull(connectionTokens.refreshUntil),
          lte(connectionTokens.refreshUntil, new Date(now))
        )
      )
    )
    .returning({ connectionId: connectionTokens.connectionId });
  return taken.length > 0 ? lease : undefined;
};

/**
 * Lets go of `lease`, taken on `row`, only while it is still the one
 * held at `row`'s generation: never one another call took over once this
 * one's ran out, which ends later, nor one on a credential written since,
 * whose renewal, login, sign-in again or new key moved the generation on.
 * By generation, not the sealed value: a reseal under a new vault key
 * (`resealBatch`) keeps the generation and the lease, and a call whose
 * write lost to it must still let go, so the next takes the lease at once.
 */
const releaseLease = async (
  db: D1Database,
  row: TokenRow,
  lease: Date
): Promise<void> => {
  await drizzle(db)
    .update(connectionTokens)
    .set({ refreshUntil: null })
    .where(and(unchanged(row), eq(connectionTokens.refreshUntil, lease)));
};

/** Why a connection's tokens are no use any more (`markDead`). */
type DeadReason =
  | "invalid_grant"
  | "unreadable"
  | "scopes_changed"
  | "scopes_missing"
  | "login_refused";

/** Whether a connection marked for `reason` still holds a valid grant. */
const grantStillValid = (reason: DeadReason): boolean =>
  reason === "scopes_changed" || reason === "scopes_missing";

/**
 * The connection's tokens are no use any more (the grant is gone, or they
 * don't open): it needs the person to connect again, and they go. Only if
 * `row` is still what is stored; a refresh whose lease lapsed may hear
 * `invalid_grant` for a refresh token another refresh already replaced,
 * and that connection is fine. Recorded only when it changed something.
 * Whether it did.
 */
const markDead = async (
  env: Env,
  provider: string,
  row: TokenRow,
  reason: DeadReason
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const owesRevoke =
    grantStillValid(reason) &&
    revocable(await providerConfigFor(env, provider));
  return await recordEventIf(
    env,
    {
      actor: { type: "system" },
      action: "connection.needs_reauth",
      target: { type: "connection", id: row.connectionId },
      detail: { provider, reason },
    },
    // Never a disconnected connection's: a stopped connection's tokens are
    // the disconnect's to end.
    {
      from: connectionTokens,
      where: sql`${asRead(row)} AND ${notDisconnected(row)}`,
    },
    [
      // A grant still valid that loses its tokens here is revoked as owed
      // (src/revocations.ts, GRA-1196), with a copy of them, so it doesn't
      // stay live with nothing left to revoke it, should the person never
      // connect again; one the provider refused, or that won't open, has
      // nothing to revoke.
      ...(owesRevoke
        ? [
            oweRevoke(
              db,
              row.connectionId,
              "needs_reauth",
              sql`${asRead(row)} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${row.connectionId} AND ${connections.status} = 'active')`
            ),
          ]
        : []),
      db
        .update(connections)
        .set({ status: "needs_reauth", updatedAt: new Date() })
        .where(
          and(
            eq(connections.id, row.connectionId),
            eq(connections.status, "active"),
            exists(db.select().from(connectionTokens).where(asRead(row)))
          )
        ),
      db.delete(connectionTokens).where(and(asRead(row), notDisconnected(row))),
    ]
  );
};

/** A refused call of a native tool, as `markIfGrantLacks` weighs it. */
export interface RefusedCall {
  /** The tool's class (`toolClassOf` of its declaration). */
  toolClass: CompanyToolClass;
  /** Whether the tool only reads. */
  readOnly: boolean;
  /**
   * The classes on for anyone, as core signed them into the call
   * (`CapabilityClaims.classesOn`).
   */
  classesOn: readonly CompanyToolClass[];
}

/**
 * Marks the connection for reconnecting when its provider refused a call
 * and its tokens lack a right the call needs that connecting again would
 * give: a connection whose grant lacks it (one made before its connector
 * asked for it; one renewed with less is marked at its renewal, in
 * `refreshUnderLease`) can't get it without the person
 * consenting again, and reconnecting keeps its ID and its permissions
 * (oauth.ts `reconnect`).
 *
 * Where its provider asks by class, only the rights of the call's own
 * class count (`holdsClassRights`), and only while that class is on
 * (`classesOn`), as a consent then asks for them. A class the company has
 * off is one connecting again doesn't give: marking for it would ask the
 * person to reconnect again and again, for an App or workflow, which no
 * class holds back, each time it is refused. Nor do a shared mailbox's
 * rights count: pointing at one asks for them (class-rights.ts), and a
 * call on a mailbox nobody pointed at would otherwise ask for rights no
 * consent gives. Those refusals, and one a grant holding the rights got
 * (an item the person may not open, a service switched off), are the
 * provider's answer to give, and the connection stays as it is.
 *
 * A provider not asked by class, whose consent asks for every scope it
 * declares, is held to them all (`scopesLacking`), on a write only: what
 * a read is refused says nothing of its grant there. One whose grant
 * connect doesn't know (tokens stored before it kept them) stays too,
 * until a refresh tells it. Whether it is marked now: by this call, or by
 * another refused while this one was on its way, which took its tokens
 * with it.
 */
export const markIfGrantLacks = async (
  env: Env,
  connectionId: string,
  { toolClass, readOnly, classesOn }: RefusedCall
): Promise<boolean> => {
  const connection = await drizzle(env.DB)
    .select({ provider: connections.provider, status: connections.status })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  const provider =
    connection === undefined ? undefined : providerFor(connection.provider);
  const row = await readRow(env.DB, connectionId);
  if (row === undefined) {
    return connection?.status === "needs_reauth";
  }
  if (provider?.kind !== "oauth" || row.grantedScopes === null) {
    return false;
  }
  const lacks =
    rightsFor(provider.id, [toolClass]) === undefined
      ? !readOnly && scopesLacking(provider, row.grantedScopes).length > 0
      : classesOn.includes(toolClass) &&
        !holdsClassRights(provider.id, row.grantedScopes, [toolClass]);
  return lacks && (await markDead(env, provider.id, row, "scopes_missing"));
};

interface RefreshContext {
  env: Env;
  vault: Vault;
  provider: OAuthProviderConfig;
  client: OAuthClientCredentials;
  tenant: string;
}

/**
 * The address the provider confirms for the connection's account at this
 * renewal, and the one it held before, for a provider that confirms
 * addresses (providers.ts `confirmAddress`); `undefined` for any other.
 */
const addressAt = async (
  { env, provider, client, tenant }: RefreshContext,
  connectionId: string,
  minted: TokenSet
): Promise<{ before: string | null; now: string | null } | undefined> => {
  if (provider.confirmAddress === undefined) {
    return undefined;
  }
  const held = await drizzle(env.DB)
    .select({
      accountId: connections.accountId,
      verifiedEmail: connections.verifiedEmail,
    })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (held === undefined) {
    return undefined;
  }
  return {
    before: held.verifiedEmail,
    now:
      held.accountId === null
        ? null
        : await provider.confirmAddress(
            minted,
            tenant,
            client.id,
            held.accountId
          ),
  };
};

/**
 * Revokes what a renewal of `row` minted and won't keep (`discardMint`),
 * once no tokens of the connection are held any more: they went (marked,
 * or disconnected), so nobody holds the grant. Not while another renewal
 * or a reconnect stored tokens meanwhile: where the grant is the
 * account's (`grant: "account"`), revoking what was minted would revoke
 * theirs.
 */
const discardIfUnheld = async (
  { env, provider, client }: RefreshContext,
  row: TokenRow,
  minted: TokenSet
): Promise<void> => {
  // A window remains between this read and the revoke: a reconnect of
  // such an account that stores its tokens in those milliseconds has its
  // fresh grant revoked with these. The owed-revoke path waits for open
  // sign-ins (src/revocations.ts), but owing a copy of what was minted
  // would take a second sealed copy in `markDead`'s batch; storeRefreshed
  // on main had the same window.
  if (
    (await readRow(env.DB, row.connectionId)) === undefined ||
    (await disconnected(env.DB, row.connectionId))
  ) {
    await discardMint(provider, client, minted);
  }
};

/**
 * Refuses a renewal of `row` whose grant the connection can't keep: marks
 * it for connecting again (`markDead`, for `reason`) and drops what was
 * minted (`discardIfUnheld`). Throws `connect.connection_inactive`
 * once marked; returns when a renewal or reconnect meanwhile stored
 * other tokens, which stand, and the caller looks at what is stored now.
 * A renewal refused for rights it `lost` logs them, by name (no secret),
 * only once it marked the connection, so a mark can be told from a
 * provider that only named them otherwise.
 */
const refuseRenewal = async (
  context: RefreshContext,
  row: TokenRow,
  minted: TokenSet,
  reason: DeadReason,
  lost: readonly string[] = []
): Promise<void> => {
  const marked = await markDead(context.env, context.provider.id, row, reason);
  await discardIfUnheld(context, row, minted);
  if (marked) {
    if (lost.length > 0) {
      log.warn("oauth.renewal_lost_rights", {
        provider: context.provider.id,
        lost: lost.join(" "),
      });
    }
    throw connectErrors.create("connect.connection_inactive");
  }
};

/**
 * Stores what a refresh got, only if `row` is still the current
 * generation of a connection not disconnected. If a disconnect came first
 * (the row is gone, or the connection disconnected), the minted tokens
 * are revoked (threat model CN14), and the call goes no
 * further; if another refresh did (its lease had lapsed), they are dropped
 * and the stored ones stand.
 *
 * With the address the provider confirmed now (`address`), in the same
 * transaction: the connection's confirmed address and when it was
 * confirmed, and, when it changed, one `connection.account_changed` event.
 * An address the renewal didn't confirm counts as none, so an address
 * given to someone else since never stays the old account's.
 */
const storeRefreshed = async (
  context: RefreshContext,
  row: TokenRow,
  current: StoredOAuthTokens,
  minted: TokenSet,
  address?: { before: string | null; now: string | null }
): Promise<string | undefined> => {
  const { env, vault, provider } = context;
  const next: StoredOAuthTokens = {
    accessToken: minted.accessToken,
    refreshToken: minted.refreshToken ?? current.refreshToken,
    hosts: current.hosts,
  };
  const db = drizzle(env.DB);
  const tokensUpdate = db
    .update(connectionTokens)
    .set({
      sealed: await sealTokens(vault, row.connectionId, next),
      accessExpiresAt: new Date(minted.expiresAt),
      generation: row.generation + 1,
      refreshUntil: null,
      grantedScopes: grantKept(provider.id, row.grantedScopes, minted.scope),
      updatedAt: new Date(),
    })
    .where(and(unchanged(row), notDisconnected(row)));
  let stored = false;
  if (address === undefined) {
    const done = await tokensUpdate.returning({
      connectionId: connectionTokens.connectionId,
    });
    stored = done.length > 0;
  } else {
    // The address first, while the tokens' row is still the one read: as
    // confirmed now, and when, so it counts only while recent.
    const addressUpdate = db
      .update(connections)
      .set({
        pastVerifiedEmails: pastAddressesAfter(address.now),
        verifiedEmail: address.now,
        verifiedEmailAt: address.now === null ? null : new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(connections.id, row.connectionId),
          exists(
            db
              .select()
              .from(connectionTokens)
              .where(and(unchanged(row), notDisconnected(row)))
          ),
          // Nothing of a person whose erasure began, though the renewal
          // started before it: their address stays as their erasure read it.
          not(ownerErased(row.connectionId))
        )
      );
    if (address.now === address.before) {
      const [, done] = await db.batch([
        addressUpdate,
        tokensUpdate.returning({ connectionId: connectionTokens.connectionId }),
      ]);
      stored = done.length > 0;
    } else {
      stored = await recordEventIf(
        env,
        {
          actor: { type: "system" },
          action: "connection.account_changed",
          target: { type: "connection", id: row.connectionId },
          detail: { provider: provider.id, confirmed: address.now !== null },
        },
        {
          from: connectionTokens,
          where: sql`${unchanged(row)} AND ${notDisconnected(row)}`,
        },
        [addressUpdate, tokensUpdate]
      );
    }
  }
  if (stored) {
    return next.accessToken;
  }
  await discardIfUnheld(context, row, minted);
  return undefined;
};

/**
 * Refreshes under `lease`, just taken on `row`. `undefined` when it lost
 * to a change meanwhile: the caller looks at what is stored now. The lease
 * is let go however it ends, so a caller that lost (a reseal under a new
 * vault key meanwhile, which `markDead` doesn't take for the row it read)
 * takes it again at once.
 */
const refreshUnderLease = async (
  context: RefreshContext,
  row: TokenRow,
  lease: Date
): Promise<string | undefined> => {
  const { env, vault, provider, client, tenant } = context;
  try {
    const current = await openOAuthTokens(vault, row);
    let minted: TokenSet;
    try {
      minted = await refreshTokens(
        provider,
        client,
        tenant,
        current.refreshToken
      );
    } catch (error) {
      if (!isInvalidGrant(error)) {
        log.warn("oauth.refresh_failed", {
          provider: provider.id,
          ...errorFields(error),
        });
        throw connectionErrors.create("connection.refresh_failed");
      }
      if (!(await markDead(env, provider.id, row, "invalid_grant"))) {
        return undefined;
      }
      throw connectErrors.create("connect.connection_inactive");
    }
    // A connection that must hold exactly what it asked for (the
    // directory's, the documents') is kept only while each renewal says so:
    // granted more than it may hold, or less than it held, since, it needs
    // an admin to connect it again. One made before a scope was asked for
    // renews with what it was granted (`renewedAsGranted`). Here and
    // below, what a refused renewal minted is never kept: revoked where
    // the provider can (one without a revocation endpoint can't, and its
    // refresh token lapses unused), unless another renewal or a reconnect
    // won meanwhile (`refuseRenewal`).
    if (!renewedAsGranted(provider, minted, row.grantedScopes)) {
      await refuseRenewal(context, row, minted, "scopes_changed");
      return undefined;
    }
    // A connection made before its provider asked for a scope it now
    // needs (its sign-in's `renewalRequires`) can't do what it is now
    // asked to: it is marked for its person to reconnect it, in place,
    // with its permissions, and consent to the new scope.
    if (!renewalHolds(provider, minted)) {
      await refuseRenewal(context, row, minted, "scopes_missing");
      return undefined;
    }
    // A suite's connection renewed with less than it held, of the rights
    // its connector asks for (a mail right an admin took back at the
    // provider, say), would be refused at the provider for what it lost,
    // with nothing telling its person why: it is marked for them to
    // connect it again, in place, which asks those rights again while
    // their class is on. Connecting again must hold every right asked
    // (oauth.ts `connection.consent_partial`), so it marks once per loss.
    // An answer that names no grant is no loss (`rightsLost`).
    const lost = rightsLost(provider.id, row.grantedScopes, minted.scope);
    if (lost.length > 0) {
      await refuseRenewal(context, row, minted, "scopes_changed", lost);
      return undefined;
    }
    return await storeRefreshed(
      context,
      row,
      current,
      minted,
      await addressAt(context, row.connectionId, minted)
    );
  } finally {
    await releaseLease(env.DB, row, lease);
  }
};

/** The whole seconds left until `until`, at least one. */
const secondsUntil = (until: Date, now: number): number =>
  Math.max(Math.ceil((until.getTime() - now) / 1000), 1);

/**
 * Pauses connection `connectionId` as `pauseFor` does, only while its
 * tokens' row is the one `where` names: the seconds the pause in force
 * has left, and whether that row was gone (`lost`), and nothing paused.
 */
const pauseWhere = async (
  db: D1Database,
  connectionId: string,
  where: SQL,
  asked: number
): Promise<{ seconds: number; lost: boolean }> => {
  const seconds = Math.min(Math.ceil(asked), maxRetryAfterSeconds);
  const now = Date.now();
  try {
    const [row] = await drizzle(db)
      .update(connectionTokens)
      .set({
        pausedUntil: sql`max(coalesce(${connectionTokens.pausedUntil}, 0), ${now + seconds * 1000})`,
      })
      .where(where)
      .returning({ pausedUntil: connectionTokens.pausedUntil });
    return {
      seconds: row?.pausedUntil ? secondsUntil(row.pausedUntil, now) : seconds,
      lost: row === undefined,
    };
  } catch (error) {
    log.error("connection.pause_failed", {
      connection: connectionId,
      ...errorFields(error),
    });
    return { seconds, lost: false };
  }
};

/**
 * Pauses connection `connectionId` for `seconds` from now, for every
 * caller: each call that reads its credential before then is refused as
 * `connect.rate_limited`, and never reaches its vendor. A longer pause
 * already in force is kept, so of two vendor answers that race, the later
 * end holds whichever is written last. A wait longer than an hour is cut
 * to one, whoever names it. The seconds the pause in force has left; none,
 * and nothing stored, for a wait of none. One that can't be stored is
 * logged, and leaves the wait asked: the answer at hand still names the
 * vendor's wait, and its next 429 pauses the connection again.
 */
export const pauseFor = async (
  db: D1Database,
  connectionId: string,
  asked: number
): Promise<number> => {
  if (asked <= 0) {
    return 0;
  }
  const { seconds } = await pauseWhere(
    db,
    connectionId,
    eq(connectionTokens.connectionId, connectionId),
    asked
  );
  return seconds;
};

/**
 * The wait a paused connection's `connect.rate_limited` names, as connect's
 * own readers (directory, places, HR, sync) pass on their provider's
 * throttling (`retryAfterMs`); undefined for any other error.
 */
export const pausedWait = (
  error: unknown
): { retryAfterMs: number } | undefined => {
  if (
    !isExpectedError(error) ||
    connectErrors.codeOf(error) !== "connect.rate_limited"
  ) {
    return undefined;
  }
  const seconds = error.details?.retryAfterSeconds;
  return { retryAfterMs: typeof seconds === "number" ? seconds * 1000 : 0 };
};

/**
 * Refuses a connection paused until `pausedUntil` (`pauseFor`) as
 * `connect.rate_limited`, with the seconds the pause has left.
 */
const refuseIfPaused = (pausedUntil: Date | null | undefined): void => {
  const now = Date.now();
  if (pausedUntil && pausedUntil.getTime() > now) {
    throw connectErrors.create("connect.rate_limited", {
      retryAfterSeconds: secondsUntil(pausedUntil, now),
    });
  }
};

/**
 * Refuses a paused connection before anything is spent on a call to it:
 * a held action's confirmation, which a refusal leaves waiting. The
 * credential read checks again, for a pause that begins in between.
 */
export const requireUnpaused = async (
  db: D1Database,
  connectionId: string
): Promise<void> => {
  const row = await readRow(db, connectionId);
  refuseIfPaused(row?.pausedUntil);
};

/**
 * The provider of `connection`: for a client connector's connection that a
 * call of `connector` makes, as the version the call runs declares it, and
 * only if that version is its own connector's, so its key never goes in a
 * header or to a host of another version's than the code the call runs; any
 * other as `providerConfigFor` finds it.
 */
const providerOf = async (
  env: Env,
  { provider }: Pick<typeof connections.$inferSelect, "provider">,
  connector: NativeConnector | undefined
): Promise<ProviderConfig | undefined> => {
  if (
    connector === undefined ||
    !clientConnectorIdSchema.safeParse(provider).success
  ) {
    return await providerConfigFor(env, provider);
  }
  return connector.manifest.provider === provider
    ? clientProviderOf(provider, connector.manifest)
    : undefined;
};

/**
 * An active connection, its provider (`providerOf`, for a call of
 * `connector`), its tokens' row and the vault.
 */
const activeConnection = async (
  env: Env,
  connectionId: string,
  connector?: NativeConnector
) => {
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  const provider =
    connection === undefined
      ? undefined
      : await providerOf(env, connection, connector);
  const row = await readRow(env.DB, connectionId);
  // A release may move a connector's server as its credential is read:
  // its provider and its tokens are of one server, or neither is used.
  if (!(await stillServes(env.DB, provider?.connector))) {
    throw connectErrors.create("connect.server_unavailable");
  }
  if (
    connection?.status !== "active" ||
    provider === undefined ||
    row === undefined
  ) {
    throw connectErrors.create("connect.connection_inactive");
  }
  refuseIfPaused(row.pausedUntil);
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  return { connection, provider, row, vault };
};

type Active = Awaited<ReturnType<typeof activeConnection>>;

/**
 * What a connection's stored row gives once it needs no renewal (`done`),
 * renewing it first where it does (`renew`). One renewal at a time per
 * connection, in this isolate or any other: the first call takes a lease
 * in D1 and renews; the others wait for its result. A lease whose holder
 * died lapses, and the next call takes it. A connection paused meanwhile
 * (a vendor's 429, or a login that couldn't be made) refuses its waiters
 * too, so they don't each try again. A lease is taken only while its
 * connector's row still holds `server` (`takeLease`).
 */
const leased = async <Value>(
  db: D1Database,
  connectionId: string,
  server: ConnectorServer | undefined,
  {
    done,
    read,
    renew,
  }: {
    /**
     * `waited` once a lease this call asked for was another's: taken
     * between its read and its ask, or held.
     */
    done: (row: TokenRow, now: number, waited: boolean) => boolean;
    read: (row: TokenRow) => Promise<Value>;
    /** `undefined` when it lost to a change: what is stored now decides. */
    renew: (row: TokenRow, lease: Date) => Promise<Value | undefined>;
  }
): Promise<Value> => {
  const deadline = Date.now() + refreshLeaseMs + refreshPollMs;
  let waited = false;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- waits for the lease holder
    const row = await readRow(db, connectionId);
    // Gone, or its connection stopped meanwhile.
    const stopped =
      row === undefined ||
      // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
      (await disconnected(db, connectionId));
    if (stopped) {
      throw connectErrors.create("connect.connection_inactive");
    }
    refuseIfPaused(row.pausedUntil);
    const now = Date.now();
    if (done(row, now, waited)) {
      // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
      return await read(row);
    }
    // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
    const lease = await takeLease(db, row, server, now);
    if (lease !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
      const value = await renew(row, lease);
      if (value !== undefined) {
        return value;
      }
      // Lost to a change: what is stored now decides.
      continue;
    }
    // Its connector moved since its provider was read: no lease is ever
    // taken for it.
    // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
    if (!(await stillServes(db, server))) {
      throw connectErrors.create("connect.server_unavailable");
    }
    waited = true;
    // oxlint-disable-next-line no-await-in-loop -- waits for the lease holder
    await scheduler.wait(refreshPollMs);
  }
  throw connectionErrors.create("connection.refresh_failed");
};

/** A fresh access token, refreshing it first when it is about to expire. */
const refreshed = async (
  context: RefreshContext,
  connectionId: string
): Promise<string> =>
  await leased(context.env.DB, connectionId, context.provider.connector, {
    done: isFresh,
    read: async (row) => await accessTokenOf(context.vault, row),
    renew: async (row, lease) => await refreshUnderLease(context, row, lease),
  });

/**
 * The shortest and the longest a login that couldn't be made pauses its
 * connection (`logInUnderLease`), unless the vendor asked for longer.
 */
const loginBackoffSeconds = { min: 60, max: 60 * 60 };

/**
 * Where a session login's call's requests go: the company network's
 * address and the hosts sealed with the session it was given
 * (`connectorCredentialFor`).
 */
export interface SessionRoute {
  companyNetwork: string | undefined;
  connectionHosts: Readonly<Record<string, string>>;
}

/** A session login's connection's current session, which it is, and its route. */
interface Session {
  session: string;
  generation: number;
  route: SessionRoute;
}

/** A session as a call's requests carry it, and which it is (egress.ts). */
export interface SessionCredential {
  credential: Credential & { secret: string };
  generation: number;
}

/**
 * What a request of a session login's call goes with (egress.ts): a newer
 * session; `undefined`, and the call's own goes; or `refused`, and
 * nothing goes: the connection was disconnected, needs a person to sign
 * it in again, or was connected again to another address or host since
 * the call began, whose session never goes to this call's.
 */
type SessionFor = SessionCredential | undefined | "refused";

/** Whether `route` is `to`: the same address, and the same hosts. */
const sameRoute = (route: SessionRoute, to: SessionRoute): boolean => {
  const hosts = Object.entries(route.connectionHosts);
  return (
    route.companyNetwork === to.companyNetwork &&
    hosts.length === Object.keys(to.connectionHosts).length &&
    hosts.every(
      ([template, host]) =>
        Object.hasOwn(to.connectionHosts, template) &&
        to.connectionHosts[template] === host
    )
  );
};

/** The route a login's tokens were sealed with. */
const routeOf = ({ companyNetwork, hosts }: StoredLogin): SessionRoute => ({
  companyNetwork,
  connectionHosts: hosts ?? {},
});

interface LoginContext {
  env: Env;
  vault: Vault;
  provider: LoginProviderConfig;
}

/** The login a row holds; any other row's has none. */
const openLogin = async (
  vault: Vault,
  row: Pick<TokenRow, "connectionId" | "sealed">
): Promise<StoredLogin> => {
  const tokens = await openTokens(vault, row);
  if (!("login" in tokens)) {
    throw connectErrors.create("connect.connection_inactive");
  }
  return tokens;
};

const sessionOf = async (vault: Vault, row: TokenRow): Promise<Session> => {
  const tokens = await openLogin(vault, row);
  return {
    session: tokens.session,
    generation: row.generation,
    route: routeOf(tokens),
  };
};

/**
 * When a login that couldn't be made but was judged (`LoginAnswer`) was
 * last known to work: when its session ran out, if it did (the renewal
 * of an expired one), else when it was kept, the last login that worked
 * (`updatedAt` moves only then); for a session a call's 401 refused,
 * which may have stopped long after, that is all connect knows.
 */
const workedUntil = (row: TokenRow, now: number): number => {
  const ranOut = row.accessExpiresAt.getTime() - expirySkewMs;
  return ranOut <= now
    ? Math.max(row.updatedAt.getTime(), ranOut)
    : row.updatedAt.getTime();
};

/**
 * Logs in again under the lease just taken on `row`, with the fields it
 * holds, because its session ran out or was refused (`reason`), and keeps
 * the new session with one `connection.session_renewed` event, only if
 * `row` is still the current generation of a connection not
 * disconnected: a session minted for one disconnected meanwhile is never
 * kept. A login the vendor refuses (threat model LG5) marks the
 * connection for a person to give its fields again, and its fields go, so
 * nothing logs in with them again. One answered without a session pauses
 * the connection, so no call logs in until then, and keeps the fields: a
 * minute where the vendor judged nothing (a 5xx, a 408, no answer); where
 * it judged the fields and gave no session, as long as it has been since
 * the session was last known to work (`workedUntil`), a minute to an hour;
 * as long as the vendor asked, either way, if that is longer. Each of
 * those only while `row` is still stored: fields given anew meanwhile are
 * never marked or paused for a login made with the old. `undefined` when
 * it lost to a change meanwhile. The lease is let go however it ends.
 */
const logInUnderLease = async (
  { env, vault, provider }: LoginContext,
  row: TokenRow,
  reason: "expired" | "refused",
  lease: Date
): Promise<Session | undefined> => {
  try {
    // A session refused this soon after its login wasn't refused for
    // being old: a new one would be too, and every call would log in.
    // The call gets the vendor's refusal; one after the floor logs in.
    const age = Date.now() - row.updatedAt.getTime();
    if (reason === "refused" && age < minSessionMs) {
      throw connectErrors.create("connect.rate_limited", {
        retryAfterSeconds: Math.ceil((minSessionMs - age) / 1000),
      });
    }
    const stored = await openLogin(vault, row);
    const { login, companyNetwork, hosts = {} } = stored;
    const answer = await provider.logIn(
      login,
      outbound(env, companyNetwork),
      hosts
    );
    if ("refused" in answer) {
      if (answer.refused) {
        if (!(await markDead(env, provider.id, row, "login_refused"))) {
          return undefined;
        }
        throw connectErrors.create("connect.connection_inactive");
      }
      // A wrong password the vendor doesn't answer as refused (a page, a
      // redirect, a 422, a lockout's 429) keeps the fields, so each such
      // try waits as long again as the session has been gone, a minute to
      // an hour: the tries thin out, to one an hour at most, and don't
      // lock the account at the vendor. One the vendor judged nothing of
      // (a 5xx, a timeout) waits a minute: it can't lock an account, and
      // it passes.
      const now = Date.now();
      const backoff = answer.judged
        ? Math.min(
            Math.max(
              Math.ceil((now - workedUntil(row, now)) / 1000),
              loginBackoffSeconds.min
            ),
            loginBackoffSeconds.max
          )
        : loginBackoffSeconds.min;
      const paused = await pauseWhere(
        env.DB,
        row.connectionId,
        unchanged(row),
        Math.max(answer.retryAfterSeconds ?? 0, backoff)
      );
      if (paused.lost) {
        return undefined;
      }
      throw connectErrors.create("connect.rate_limited", {
        retryAfterSeconds: paused.seconds,
      });
    }
    const current = sql`${unchanged(row)} AND ${notDisconnected(row)}`;
    const kept = await recordEventIf(
      env,
      {
        actor: { type: "system" },
        action: "connection.session_renewed",
        target: { type: "connection", id: row.connectionId },
        detail: { provider: provider.id, reason },
      },
      { from: connectionTokens, where: current },
      [
        drizzle(env.DB)
          .update(connectionTokens)
          .set({
            sealed: await sealTokens(vault, row.connectionId, {
              login,
              session: answer.session,
              companyNetwork,
              hosts: Object.keys(hosts).length === 0 ? undefined : hosts,
            }),
            accessExpiresAt: new Date(answer.expiresAt),
            generation: row.generation + 1,
            refreshUntil: null,
            updatedAt: new Date(),
          })
          .where(current),
      ]
    );
    return kept
      ? {
          session: answer.session,
          generation: row.generation + 1,
          route: routeOf(stored),
        }
      : undefined;
  } finally {
    await releaseLease(env.DB, row, lease);
  }
};

/** A session login's connection's session, logging in again once it ran out. */
const freshSession = async (
  context: LoginContext,
  connectionId: string
): Promise<Session> =>
  await leased(context.env.DB, connectionId, context.provider.connector, {
    done: isFresh,
    read: async (row) => await sessionOf(context.vault, row),
    renew: async (row, lease) =>
      await logInUnderLease(context, row, "expired", lease),
  });

/**
 * What a call of session login's connection `connectionId` sends its
 * requests with once the vendor refused its session of `generation` (a
 * 401, egress.ts): a session logged in for anew, once for that generation,
 * however many calls were refused it; or the one another call already
 * logged in for. A session refused again by a call that got the new one
 * is answered with the same, never logged in for again by that call
 * (threat model LG5, LG9). `undefined` when there is none: the
 * connection needs its fields again, is paused or stopped, or was
 * connected again to another address or host than the call's `route`,
 * whose session never goes to this call's.
 */
export const sessionAfterRefusal = async (
  env: Env,
  connectionId: string,
  generation: number,
  route: SessionRoute
): Promise<SessionCredential | undefined> => {
  try {
    const active = await activeConnection(env, connectionId);
    const { provider, vault } = active;
    if (provider.kind !== "login") {
      return undefined;
    }
    const context = { env, vault, provider };
    const renewed = await leased(env.DB, connectionId, provider.connector, {
      done: (row) => row.generation !== generation,
      read: async (row) => await sessionOf(vault, row),
      renew: async (row, lease) =>
        await logInUnderLease(context, row, "refused", lease),
    });
    if (!sameRoute(renewed.route, route)) {
      return undefined;
    }
    return {
      credential: {
        ...provider.credential(renewed.session),
        secret: renewed.session,
      },
      generation: renewed.generation,
    };
  } catch (error) {
    log.warn("login.renewal_failed", {
      connection: connectionId,
      ...errorFields(error),
    });
    return undefined;
  }
};

/**
 * The session a request of a call of session login's connection
 * `connectionId` that was given its session of `generation`, for
 * `route`, goes with: the one another request logged in for since, if one
 * did, so a read isn't refused the old one first, and a write, never sent
 * again once refused, isn't refused it at all (egress.ts); else
 * `undefined`, and the call's own goes, a paused connection's too.
 * `refused` once the connection was disconnected, needs a person to sign
 * it in again, or was connected again for another route (`SessionFor`).
 */
export const sessionSince = async (
  env: Env,
  connectionId: string,
  generation: number,
  route: SessionRoute
): Promise<SessionFor> => {
  try {
    const { provider, row, vault } = await activeConnection(env, connectionId);
    if (provider.kind !== "login" || row.generation === generation) {
      return undefined;
    }
    const now = await sessionOf(vault, row);
    if (!sameRoute(now.route, route)) {
      return "refused";
    }
    return {
      credential: {
        ...provider.credential(now.session),
        secret: now.session,
      },
      generation: now.generation,
    };
  } catch (error) {
    return connectErrors.codeOf(error) === "connect.connection_inactive"
      ? "refused"
      : undefined;
  }
};

/** An active OAuth connection's access token, refreshed if it must be. */
const freshAccessToken = async (
  env: Env,
  { connection, provider, row, vault }: Active
): Promise<string> => {
  // A suite's connection is pinned to its tenant; an app's has none. One
  // the release refuses, kept before it did, renews no more.
  const tenant =
    provider.kind === "oauth" && provider.pinned ? connection.tenant : "";
  if (
    provider.kind !== "oauth" ||
    tenant === null ||
    !provider.isTenant(tenant)
  ) {
    throw connectErrors.create("connect.connection_inactive");
  }
  const client = provider.client(env);
  if (client === undefined) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  if (isFresh(row, Date.now())) {
    return await accessTokenOf(vault, row);
  }
  return await refreshed(
    { env, vault, provider, client, tenant },
    connection.id
  );
};

/**
 * The access token of an active OAuth connection, fresh for at least a
 * minute. Only for connect itself: a connector's egress handler gets it for
 * one call. Throws `connect.connection_inactive` when the connection has
 * no usable grant, or isn't an OAuth one.
 */
export const accessTokenFor = async (
  env: Env,
  connectionId: string
): Promise<string> =>
  await freshAccessToken(env, await activeConnection(env, connectionId));

/**
 * What one call of an active connection's connector sends its requests
 * with: a fresh access token, or the API key, in the header the provider
 * takes it in, with the token or key itself (`secret`); the host the
 * connection signed in with for each of its connector's host templates,
 * which its egress fills them with; and, for a connection reached through
 * the company network, the address sealed with its key, which its
 * requests go to. Only for connect's own requests and its egress handler,
 * for that call, which runs `connector` where it names one: a client
 * connector's credential is then the one the version it runs declares
 * (`providerOf`), never one another version approved since declares.
 */
export const connectorCredentialFor = async (
  env: Env,
  connectionId: string,
  connector?: NativeConnector
): Promise<{
  credential: Credential & { secret: string };
  connectionHosts: Record<string, string>;
  companyNetwork: string | undefined;
  /** A session login's: which session the credential is (`sessionAfterRefusal`). */
  session?: number;
}> => {
  const active = await activeConnection(env, connectionId, connector);
  const { provider, row, vault } = active;
  const tokens = await openTokens(vault, row);
  const connectionHosts = tokens.hosts ?? {};
  if (provider.kind === "login") {
    if (!("login" in tokens)) {
      throw connectErrors.create("connect.connection_inactive");
    }
    // The session and its route, of the one row it was read from: a
    // renewal may come back with a row the fields were given anew to,
    // for another address, since `tokens` was read.
    const { session, generation, route } = isFresh(row, Date.now())
      ? {
          session: tokens.session,
          generation: row.generation,
          route: routeOf(tokens),
        }
      : await freshSession({ env, vault, provider }, connectionId);
    return {
      credential: { ...provider.credential(session), secret: session },
      connectionHosts: route.connectionHosts,
      companyNetwork: route.companyNetwork,
      session: generation,
    };
  }
  if (provider.kind === "oauth") {
    const accessToken = await freshAccessToken(env, active);
    return {
      credential: { ...bearer(accessToken), secret: accessToken },
      connectionHosts,
      companyNetwork: undefined,
    };
  }
  if (!("apiKey" in tokens)) {
    throw connectErrors.create("connect.connection_inactive");
  }
  return {
    credential: {
      ...provider.credential(tokens.apiKey),
      secret: tokens.apiKey,
    },
    connectionHosts,
    companyNetwork: tokens.companyNetwork,
  };
};

/**
 * Marks connection `row` of an API key for its person to connect again,
 * keeping the key sealed as it is (`credentialRefused`): only while it is
 * active and still holds that key (`asRead`), in
 * one write with its event. Connecting again with a key gives it the new
 * one in place (oauth.ts `reconnect`), its permissions and tool choices
 * standing.
 * Whether this call marked it.
 */
const markKeyRefused = async (
  env: Env,
  provider: string,
  row: TokenRow
): Promise<boolean> => {
  const stillHeld = sql`${connections.id} = ${row.connectionId} AND ${connections.status} = 'active' AND EXISTS (SELECT 1 FROM ${connectionTokens} WHERE ${asRead(row)})`;
  return await recordEventIf(
    env,
    {
      actor: { type: "system" },
      action: "connection.needs_reauth",
      target: { type: "connection", id: row.connectionId },
      detail: { provider, reason: "key_refused" },
    },
    { from: connections, where: stillHeld },
    [
      drizzle(env.DB)
        .update(connections)
        .set({ status: "needs_reauth", updatedAt: new Date() })
        .where(stillHeld),
    ]
  );
};

/** Whether `now` holds the same credential as `row`: not written since. */
const sameCredential = (now: TokenRow, row: TokenRow): boolean =>
  now.generation === row.generation && now.sealed === row.sealed;

/** Whether connection `connectionId` waits for its person to connect it again. */
const waitsForReconnect = async (
  db: D1Database,
  connectionId: string
): Promise<boolean> => {
  const connection = await drizzle(db)
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  return connection?.status === "needs_reauth";
};

/**
 * Whether the server refuses the key of `row` itself (`confirm`), asked
 * once for every call it refused at once: under the row's lease, as a
 * renewal is (`leased`). The call that takes it asks, marks the connection
 * if the server refuses the key (`markKeyRefused`), and lets it go; the
 * others wait for it and take what it stored (`waitsForReconnect`). One
 * that finds the key replaced since, or the connection marked already,
 * asks nothing. Whether the connection waits to be connected again.
 */
const keyRefusedUnderLease = async (
  env: Env,
  provider: ProviderConfig,
  row: TokenRow,
  confirm: () => Promise<boolean>
): Promise<boolean> => {
  const { connectionId } = row;
  // Whether another call took the lease while this one asked for it, or
  // held it as this one read: once it lets go, what it stored decides,
  // however fast it asked. One that never let go (its lease ran out, its
  // holder gone) let nothing be stored: this call takes it over and asks.
  let askedByAnother = false;
  try {
    return await leased(env.DB, connectionId, provider.connector, {
      done: (now, at, waited) => {
        askedByAnother ||=
          waited ||
          (now.refreshUntil !== null && now.refreshUntil.getTime() > at);
        return (
          !sameCredential(now, row) ||
          (askedByAnother && now.refreshUntil === null)
        );
      },
      read: async () => await waitsForReconnect(env.DB, connectionId),
      renew: async (now, lease) => {
        try {
          return (
            (await waitsForReconnect(env.DB, connectionId)) ||
            ((await confirm()) &&
              ((await markKeyRefused(env, provider.id, now)) ||
                (await waitsForReconnect(env.DB, connectionId))))
          );
        } finally {
          await releaseLease(env.DB, now, lease);
        }
      },
    });
  } catch {
    // Paused, stopped, or its lease never let go of: nothing is marked
    // here, and what is stored decides.
    return await waitsForReconnect(env.DB, connectionId);
  }
};

/**
 * Whether connection `connectionId` needs its person to connect it again,
 * now that its server refused the credential `refused` a request of it
 * carried: an HTTP 401 to a request of its connector's MCP server, which
 * carries only the connection's credential (mcp-connectors.ts
 * `serverFor`). Never a sign-in's challenge while connecting, which
 * carries none, nor a 403, which refuses one request, not the
 * credential.
 *
 * - An API key: its server alone says whether it takes its own key, so
 *   its refusal of the key the connection holds now marks it, keeping the
 *   key (`markKeyRefused`). A key replaced since isn't the one refused,
 *   and nothing is marked. A refusal that may not be the key's own (a
 *   tool's call, whose server may pass on a 401 of a service behind it)
 *   marks it only once `confirm` says the server refuses the key itself
 *   too, asked once for the calls it refused at once
 *   (`keyRefusedUnderLease`).
 * - An OAuth grant: a server's 401 alone never marks it, as an access
 *   token may be revoked while its grant stands. It gets one refresh at
 *   the provider that issued it, unless one was made since the token
 *   refused: a refresh the provider refuses (`invalid_grant`) marks it as
 *   any other does (`refreshUnderLease`); one that works leaves the
 *   connection as it is, its next request going with the new token.
 *
 * A connection that isn't active, paused, or whose server moved, isn't
 * changed here. Marking is undone by connecting again, which keeps the
 * connection's ID and so its permissions, tool choices and what the Brain
 * kept of it.
 */
export const credentialRefused = async (
  env: Env,
  connectionId: string,
  refused: string,
  confirm?: () => Promise<boolean>
): Promise<boolean> => {
  let active: Active;
  try {
    active = await activeConnection(env, connectionId);
  } catch {
    return await waitsForReconnect(env.DB, connectionId);
  }
  const { connection, provider, row, vault } = active;
  const tokens = await openTokens(vault, row);
  if (provider.kind === "api_key") {
    if (!("apiKey" in tokens) || tokens.apiKey !== refused) {
      return false;
    }
    return confirm === undefined
      ? (await markKeyRefused(env, provider.id, row)) ||
          (await waitsForReconnect(env.DB, connectionId))
      : await keyRefusedUnderLease(env, provider, row, confirm);
  }
  const client = provider.kind === "oauth" ? provider.client(env) : undefined;
  if (
    provider.kind !== "oauth" ||
    client === undefined ||
    !("accessToken" in tokens) ||
    tokens.accessToken !== refused
  ) {
    return false;
  }
  const tenant = provider.pinned ? connection.tenant : "";
  if (tenant === null) {
    return false;
  }
  const context = { env, vault, provider, client, tenant };
  try {
    await leased(env.DB, connectionId, provider.connector, {
      // Written since, a reconnect in the same millisecond too: not the
      // grant whose token was refused.
      done: (now) => !sameCredential(now, row),
      read: async (now) => await accessTokenOf(vault, now),
      renew: async (now, lease) => await refreshUnderLease(context, now, lease),
    });
    return false;
  } catch (error) {
    if (connectErrors.codeOf(error) === "connect.connection_inactive") {
      return await waitsForReconnect(env.DB, connectionId);
    }
    log.warn("oauth.refresh_after_refusal_failed", {
      provider: provider.id,
      ...errorFields(error),
    });
    return false;
  }
};

/**
 * `connectorCredentialFor`'s credential alone, for a request to the
 * public internet: refused for a connection reached through the company
 * network, whose requests go nowhere else.
 */
export const credentialFor = async (
  env: Env,
  connectionId: string
): Promise<Credential> => {
  const { credential, companyNetwork } = await connectorCredentialFor(
    env,
    connectionId
  );
  if (companyNetwork !== undefined) {
    throw connectErrors.create("connect.connection_inactive");
  }
  return credential;
};

/**
 * The refresh token an owed revoke holds (`token_revocations.sealed`,
 * sealed for connection `connectionId`), to revoke with: `none` when it
 * holds none; `unavailable` while the key it was sealed under isn't held
 * (tried again); `unreadable` only when a held key fails to open it.
 */
export const owedRefreshToken = async (
  env: Env,
  connectionId: string,
  sealed: string
): Promise<
  { refreshToken: string } | "none" | "unavailable" | "unreadable"
> => {
  const vault = await vaultFor(env);
  if (vault === undefined) {
    log.error("vault.unavailable", { connection: connectionId });
    return "unavailable";
  }
  try {
    const tokens = await openTokens(vault, { connectionId, sealed });
    return "refreshToken" in tokens
      ? { refreshToken: tokens.refreshToken }
      : "none";
  } catch (error) {
    log.error("vault.open_failed", errorFields(error));
    return error instanceof VaultError && error.reason === "unknown_key"
      ? "unavailable"
      : "unreadable";
  }
};

/**
 * Seals again with the current key what owed revokes hold under the
 * previous one, as `resealTokens` does for connections' tokens: whatever
 * won't open is answered for `abandon` to end, so the previous key can go.
 */
export const resealOwedTokens = async (
  env: Env,
  abandon: (owed: { id: string; connectionId: string }) => Promise<void>
): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      id: tokenRevocations.id,
      connectionId: tokenRevocations.connectionId,
      sealed: tokenRevocations.sealed,
    })
    .from(tokenRevocations)
    .where(like(tokenRevocations.sealed, vault.sealedWithPrevious))
    .limit(resealBatchSize);
  for (const owed of rows) {
    let tokens: StoredTokens;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      tokens = await openTokens(vault, owed);
    } catch (error) {
      log.error("vault.open_failed", errorFields(error));
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      await abandon(owed);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    const sealed = await sealTokens(vault, owed.connectionId, tokens);
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    await db
      .update(tokenRevocations)
      .set({ sealed })
      .where(
        and(
          eq(tokenRevocations.id, owed.id),
          eq(tokenRevocations.sealed, owed.sealed)
        )
      );
  }
};

/**
 * The connection's refresh token, for revoking it: `none` when it has
 * none; `unavailable` while the key it was sealed under isn't held (the
 * vault unset, or its key not among the current and previous ones), which
 * setting the key again mends, so the revoke is tried again; `unreadable`
 * only when a key that is held fails to open it (changed at rest), which
 * nothing mends.
 */
export const revocableToken = async (
  env: Env,
  connectionId: string
): Promise<
  { refreshToken: string } | "none" | "unavailable" | "unreadable"
> => {
  const row = await readRow(env.DB, connectionId);
  if (row === undefined) {
    return "none";
  }
  const vault = await vaultFor(env);
  if (vault === undefined) {
    log.error("vault.unavailable", { connection: connectionId });
    return "unavailable";
  }
  try {
    const tokens = await openTokens(vault, row);
    return "refreshToken" in tokens
      ? { refreshToken: tokens.refreshToken }
      : "none";
  } catch (error) {
    log.error("vault.open_failed", errorFields(error));
    return error instanceof VaultError && error.reason === "unknown_key"
      ? "unavailable"
      : "unreadable";
  }
};

/**
 * Seals tokens still under the previous key again with the current one, a
 * batch per clock run, so the previous key can be removed once none is left
 * under it. A row changed meanwhile keeps its newer value. One that
 * doesn't open (changed at rest) can never be used: its connection is
 * marked for reconnecting, so it doesn't hold up the rest.
 */
export const resealTokens = async (env: Env): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select({ row: connectionTokens, provider: connections.provider })
    .from(connectionTokens)
    .innerJoin(connections, eq(connections.id, connectionTokens.connectionId))
    .where(like(connectionTokens.sealed, vault.sealedWithPrevious))
    .limit(resealBatchSize);
  for (const { row, provider } of rows) {
    let tokens: StoredTokens;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      tokens = await openTokens(vault, row);
    } catch (error) {
      log.error("vault.open_failed", errorFields(error));
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      await markDead(env, provider, row, "unreadable");
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    const sealed = await sealTokens(vault, row.connectionId, tokens);
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    await db.update(connectionTokens).set({ sealed }).where(asRead(row));
  }
};
