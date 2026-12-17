import {
  aiSignInErrors,
  aiSignInRequestSchema,
  finishAiSignInSchema,
} from "@grasp-os/shared/ai-sign-ins";
import type { AiSignInRequest } from "@grasp-os/shared/ai-sign-ins";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { oauthFlowLifetimeMs } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { roleErrors } from "@grasp-os/shared/roles";
import { and, eq, isNull, like, lte, not, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { recordEventIf, recordEvents, recordEventsIf } from "./audit.ts";
import type { GuardedChange } from "./audit.ts";
import { aiSignIns, oauthFlows } from "./db/schema.ts";
import { erasureBegan } from "./erased-people.ts";
import {
  exchangeCode,
  expirySkewMs,
  isInvalidGrant,
  refreshTokens,
} from "./oauth-client.ts";
import type { TokenEndpoint, TokenSet } from "./oauth-client.ts";
import {
  aiFlow,
  aiFlowProvider,
  doneWith,
  flowContext,
  pkceChallenge,
  refusingErased,
  takeFlow,
} from "./oauth-flows.ts";
import type { FlowRow } from "./oauth-flows.ts";
import type { OAuthClientCredentials } from "./providers.ts";
import { resealBatchSize, vaultFor } from "./vault.ts";
import type { Vault } from "./vault.ts";

// A person's own ChatGPT account, for their own chats to run on their plan
// instead of the company's key. One row per person (`ai_sign_ins`), never an
// organization's: every request names only the person it is from, and their
// tokens are sealed for them alone. No RPC method answers a token; connect
// itself reads one to send a person's own model call (`tokenForPerson`).
//
// The sign-in is the vendor's "Sign in with ChatGPT", for other products to
// use a person's plan through its public API: the OAuth authorization code
// flow of a public client it registers for each sign-in, whose redirect
// address is a port on the person's own computer, where nothing of Grasp's
// listens. So the person pastes the whole address their browser ended on,
// and connect takes the code, the state and the client's ID from it. The
// flow is an `oauth_flows` row, as a connection's is: its state is 256
// random bits, single-use, good for ten minutes and only for the person who
// started it, and its PKCE verifier never leaves connect. What that can't
// stop: someone talked into handing an attacker the address they ended on,
// who then finishes the attacker's own flow with it.
//
// Every write that keeps tokens is guarded by what would end them: a
// sign-in by its flow's row, which signing out, a removal and an erasure
// delete; a refresh by the generation it read (tokens.ts does the same for
// connections). So none of them can be undone by what was under way.

// The vendor's contract, as `@earendil-works/pi-ai` has it (its
// `auth/oauth/openai-chatgpt`). It names no revocation endpoint.
const authorizationUrl = "https://auth.openai.com/api/accounts/authorize";
const redirectUri = "http://127.0.0.1:1455/auth/callback";
/** What the tokens are for: the vendor's public API. */
const resource = "https://api.openai.com/v1";
/** Lets the access token itself be sent there; no use without it. */
const directScope = "chatgpt.tokens.use.direct";
const authorizationParams = {
  // Asks for a client of this sign-in's own, whose ID comes back with the
  // code.
  client_id: "dynamic_agent_client",
  agent_name_hint: "Grasp",
  scope: `openid profile email offline_access resource.invoke ${directScope}`,
};
const tokenEndpoint: TokenEndpoint = {
  tokenEndpoint: () => "https://auth.openai.com/api/accounts/oauth/token",
  clientAuthentication: "none",
  tokenParams: { resource },
  scopeSeparator: " ",
};

/**
 * A client ID the vendor issued, as the pasted address has it, so anyone
 * may have written it: printable ASCII (RFC 6749 appendix A.1), without its
 * space, and of a bounded length. It only ever goes to `tokenEndpoint`, as
 * one field of a form.
 */
const clientIdSchema = z.string().regex(/^[!-~]{1,512}$/u);

/** What a row seals. */
const signInSchema = z.strictObject({
  /** The client the tokens were issued to, which alone can renew them. */
  clientId: clientIdSchema,
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});
type SignIn = z.infer<typeof signInSchema>;

type SignInRow = typeof aiSignIns.$inferSelect;

/** A person's tokens are sealed for them only. */
const sealContext = (userId: string): string => `ai-sign-in:${userId}`;

const seal = async (
  vault: Vault,
  userId: string,
  signIn: SignIn
): Promise<string> =>
  await vault.seal(JSON.stringify(signIn), sealContext(userId));

const open = async (
  vault: Vault,
  { userId, sealed }: Pick<SignInRow, "userId" | "sealed">
): Promise<SignIn> =>
  signInSchema.parse(JSON.parse(await vault.open(sealed, sealContext(userId))));

const requireVault = async (env: Env): Promise<Vault> => {
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw aiSignInErrors.create("ai_sign_in.unavailable");
  }
  return vault;
};

/** One act on `userId`'s sign-in, for the audit log: never what was signed in with. */
const signInEvent = (
  actor: AuditActor,
  act: "signed_in" | "signed_out" | "ended" | "refused",
  userId: string,
  reason?: string
): AuditEntry => ({
  actor,
  action: `ai_sign_in.${act}`,
  target: { type: "person", id: userId },
  detail: {
    provider: "chatgpt",
    ...(reason === undefined ? {} : { reason }),
  },
});

/** Why a person was refused, as its event says, and the code they read. */
const refusals = {
  "role.forbidden": "role.forbidden",
  address_invalid: "ai_sign_in.address_invalid",
  flow_invalid: "ai_sign_in.flow_invalid",
  vendor_refused: "ai_sign_in.refused",
  exchange_failed: "ai_sign_in.refused",
  answer_incomplete: "ai_sign_in.refused",
} as const;

/** Records that `person` was refused; the error to throw for it. */
const refusal = async (
  env: Env,
  person: AiSignInRequest["person"],
  reason: keyof typeof refusals
): Promise<Error> => {
  try {
    await recordEvents(env, [
      signInEvent(actorOf(person), "refused", person.userId, reason),
    ]);
  } catch (error) {
    // The person still learns why, not that its event failed.
    log.error("audit.record_failed", errorFields(error));
  }
  const code = refusals[reason];
  return code === "role.forbidden"
    ? roleErrors.create(code)
    : aiSignInErrors.create(code);
};

/**
 * Grasp's staff have no personal presence in the company (oauth.ts
 * `mayManage`): nobody would ever remove them, and so end their sign-in.
 */
const refuseStaff = async (
  env: Env,
  person: AiSignInRequest["person"]
): Promise<void> => {
  if (person.staff) {
    throw await refusal(env, person, "role.forbidden");
  }
};

/** Starts signing in: the vendor's address for the person to open. */
export const startAiSignIn = async (
  env: Env,
  request: unknown
): Promise<{ url: string }> => {
  const { person } = aiSignInErrors.parse(
    "ai_sign_in.invalid",
    aiSignInRequestSchema,
    request
  );
  await refuseStaff(env, person);
  const vault = await requireVault(env);
  const state = randomToken();
  const verifier = randomToken();
  const stateHash = await sha256Hex(state);
  await refusingErased(
    drizzle(env.DB)
      .insert(oauthFlows)
      .values({
        stateHash,
        // NULL, which fails the insert, for someone whose erasure began.
        userId: sql`(SELECT ${person.userId} WHERE NOT ${erasureBegan(person.userId)})`,
        provider: aiFlowProvider,
        scope: "personal",
        tenant: "",
        redirectUri,
        // It comes back by a paste, never by a redirect to a page.
        returnTo: "",
        verifier: await vault.seal(verifier, flowContext(stateHash)),
        expiresAt: new Date(Date.now() + oauthFlowLifetimeMs),
      }),
    "oauth_flows.user_id",
    () => aiSignInErrors.create("ai_sign_in.flow_invalid")
  );
  const url = new URL(authorizationUrl);
  url.search = new URLSearchParams({
    ...authorizationParams,
    // The installation that asks. A new one each time: one kept for a
    // person would outlive their signing out, and link their accounts.
    ext_agent_host_id: `urn:uuid:${crypto.randomUUID()}`,
    response_type: "code",
    redirect_uri: redirectUri,
    resource,
    state,
    // For the ID token, which nothing here reads.
    nonce: randomToken(),
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href };
};

/** The one value of `url`'s parameter `name`: none for none, or several. */
const onlyParam = (url: URL, name: string): string | undefined => {
  const [value, ...more] = url.searchParams.getAll(name);
  return more.length > 0 || value === "" ? undefined : value;
};

/** What the vendor gave for a person's consent. */
interface Consent {
  code: string;
  clientId: string;
}

/**
 * What `address` says of the flow it ends, if it is the redirect address
 * exactly, with the vendor's answer: its state, and the consent, or none
 * where the vendor says it refused.
 */
const answerIn = (
  address: string
): { state: string; consent: Consent | undefined } | undefined => {
  if (!URL.canParse(address)) {
    return undefined;
  }
  const url = new URL(address);
  const expected = new URL(redirectUri);
  const state = onlyParam(url, "state");
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.username !== "" ||
    url.password !== "" ||
    state === undefined
  ) {
    return undefined;
  }
  if (url.searchParams.has("error")) {
    return { state, consent: undefined };
  }
  const code = onlyParam(url, "code");
  const clientId = clientIdSchema.safeParse(onlyParam(url, "client_id"));
  return code === undefined || !clientId.success
    ? undefined
    : { state, consent: { code, clientId: clientId.data } };
};

/** Whether the vendor gave `token`: white space alone is none. */
const given = (token: string | undefined): token is string =>
  token !== undefined && token.trim() !== "";

/** The public client `id`, which has no secret. */
const clientOf = (id: string): OAuthClientCredentials => ({ id, secret: "" });

/**
 * The sign-in tokens issued to `clientId` make, if they hold all of one:
 * they may be used directly, can be renewed, and say how long they last.
 */
const signInOf = (
  { accessToken, refreshToken, scope, expiresIn }: TokenSet,
  clientId: string
): SignIn | undefined =>
  given(accessToken) &&
  given(refreshToken) &&
  expiresIn !== undefined &&
  scope?.split(" ").includes(directScope) === true
    ? { clientId, accessToken, refreshToken }
    : undefined;

/**
 * Keeps `person`'s sign-in, in place of one they had, with its event: only
 * while the flow it came through is still there, which signing out, their
 * removal and their erasure delete, and they aren't being erased. Whether
 * it did.
 */
const keep = async (
  env: Env,
  vault: Vault,
  person: AiSignInRequest["person"],
  flow: FlowRow,
  signIn: SignIn,
  expiresAt: number
): Promise<boolean> => {
  const { userId } = person;
  const sealed = await seal(vault, userId, signIn);
  const stands = sql`${oauthFlows.stateHash} = ${flow.stateHash} AND NOT ${erasureBegan(userId)}`;
  const db = drizzle(env.DB);
  return await recordEventIf(
    env,
    signInEvent(actorOf(person), "signed_in", userId),
    { from: oauthFlows, where: stands },
    [
      db
        .insert(aiSignIns)
        .select(
          db
            .select({
              userId: sql<string>`${userId}`.as("user_id"),
              sealed: sql<string>`${sealed}`.as("sealed"),
              accessExpiresAt: sql<Date>`${expiresAt}`.as("access_expires_at"),
              // The time, which no earlier row of theirs reached, so a
              // refresh under way for one can't pass for this one's.
              generation: sql<number>`${Date.now()}`.as("generation"),
              refreshUntil: sql<Date | null>`NULL`.as("refresh_until"),
            })
            .from(oauthFlows)
            .where(stands)
        )
        .onConflictDoUpdate({
          target: aiSignIns.userId,
          set: {
            sealed: sql`excluded.sealed`,
            accessExpiresAt: sql`excluded.access_expires_at`,
            generation: sql`max(excluded.generation, ${aiSignIns.generation} + 1)`,
            refreshUntil: null,
          },
        }),
    ]
  );
};

/** Finishes `flow`, taken, with the vendor's `consent` (`finishAiSignIn`). */
const finishFlow = async (
  env: Env,
  person: AiSignInRequest["person"],
  flow: FlowRow | undefined,
  consent: Consent | undefined
): Promise<void> => {
  if (
    flow === undefined ||
    flow.userId !== person.userId ||
    flow.expiresAt.getTime() <= Date.now()
  ) {
    throw await refusal(env, person, "flow_invalid");
  }
  if (consent === undefined) {
    throw await refusal(env, person, "vendor_refused");
  }
  const { code, clientId } = consent;
  const vault = await requireVault(env);
  let tokens: TokenSet;
  try {
    tokens = await exchangeCode(
      tokenEndpoint,
      clientOf(clientId),
      flow.tenant,
      {
        code,
        redirectUri: flow.redirectUri,
        verifier: await vault.open(flow.verifier, flowContext(flow.stateHash)),
      }
    );
  } catch (error) {
    log.warn("ai_sign_in.exchange_failed", errorFields(error));
    throw await refusal(env, person, "exchange_failed");
  }
  const signIn = signInOf(tokens, clientId);
  // The ID token is part of a whole answer, and only that: who they are at
  // the vendor is nothing Grasp reads.
  if (signIn === undefined || !given(tokens.idToken)) {
    throw await refusal(env, person, "answer_incomplete");
  }
  if (!(await keep(env, vault, person, flow, signIn, tokens.expiresAt))) {
    throw await refusal(env, person, "flow_invalid");
  }
};

/**
 * Finishes a sign-in from the address the person pasted, for the person
 * who started it. An address that isn't the redirect's spends nothing: they
 * can paste the right one. Any other spends its flow, whatever comes of it.
 */
export const finishAiSignIn = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, address } = aiSignInErrors.parse(
    "ai_sign_in.invalid",
    finishAiSignInSchema,
    request
  );
  await refuseStaff(env, person);
  const answer = answerIn(address);
  if (answer === undefined) {
    throw await refusal(env, person, "address_invalid");
  }
  const flow = await takeFlow(env, answer.state, aiFlow);
  try {
    await finishFlow(env, person, flow, answer.consent);
  } finally {
    if (flow !== undefined) {
      await doneWith(env, flow);
    }
  }
};

/** Deletes `userId`'s sign-in, recorded as `actor`'s act if they had one. */
const signingOut = (
  env: Env,
  actor: AuditActor,
  userId: string,
  reason?: string
): GuardedChange => {
  const theirs = eq(aiSignIns.userId, userId);
  return {
    entry: signInEvent(actor, "signed_out", userId, reason),
    from: aiSignIns,
    where: theirs,
    writes: [drizzle(env.DB).delete(aiSignIns).where(theirs)],
  };
};

/**
 * Signs the person out: their tokens are deleted, and a sign-in of theirs
 * still under way is spent with them. The vendor is told nothing: it has no
 * endpoint to revoke at that connect knows of.
 */
export const signOutOfAi = async (
  env: Env,
  request: unknown
): Promise<{ signedOut: boolean }> => {
  const { person } = aiSignInErrors.parse(
    "ai_sign_in.invalid",
    aiSignInRequestSchema,
    request
  );
  await refuseStaff(env, person);
  // First, so no finish under way keeps anything after the row is gone.
  await drizzle(env.DB)
    .delete(oauthFlows)
    .where(and(eq(oauthFlows.userId, person.userId), aiFlow));
  const [signedOut = false] = await recordEventsIf(env, [
    signingOut(env, actorOf(person), person.userId),
  ]);
  return { signedOut };
};

/**
 * Ends the sign-ins of the people `userIds`, who were removed, for `by`,
 * the admin who removed them, or core itself (oauth.ts
 * `disconnectPersonal`, once it spent their flows: no finish under way
 * keeps one after this).
 */
export const endAiSignIns = async (
  env: Env,
  by: ConnectionPerson | null,
  userIds: readonly string[]
): Promise<void> => {
  const rows = await drizzle(env.DB)
    .select({ userId: aiSignIns.userId })
    .from(aiSignIns)
    .where(
      sql`${aiSignIns.userId} IN (SELECT value FROM json_each(${JSON.stringify(userIds)}))`
    );
  const actor: AuditActor = by === null ? { type: "system" } : actorOf(by);
  const [first, ...rest] = rows.map(({ userId }) =>
    signingOut(env, actor, userId, "person.removed")
  );
  if (first !== undefined) {
    await recordEventsIf(env, [first, ...rest]);
  }
};

/** `userId`'s sign-in; none once their erasure began. */
const readRow = async (
  db: D1Database,
  userId: string
): Promise<SignInRow | undefined> =>
  await drizzle(db)
    .select()
    .from(aiSignIns)
    .where(and(eq(aiSignIns.userId, userId), not(erasureBegan(userId))))
    .get();

/** Whether the person is signed in, and nothing else. */
export const aiSignIn = async (
  env: Env,
  request: unknown
): Promise<{ signedIn: boolean }> => {
  const { person } = aiSignInErrors.parse(
    "ai_sign_in.invalid",
    aiSignInRequestSchema,
    request
  );
  return { signedIn: (await readRow(env.DB, person.userId)) !== undefined };
};

/** The row as read, still at this generation, and its person not being erased. */
const unchanged = ({ userId, generation }: SignInRow): SQL =>
  sql`${aiSignIns.userId} = ${userId} AND ${aiSignIns.generation} = ${generation} AND NOT ${erasureBegan(userId)}`;

/**
 * How long one refresh holds its lease: past the token request's own
 * timeout, so a lease only lapses when its holder is gone.
 */
const refreshLeaseMs = 15_000;
/** How often a call waiting for another's refresh looks again. */
const refreshPollMs = 100;

/** Takes the refresh lease on `row`, unless someone holds it: `row`, leased. */
const takeLease = async (
  db: D1Database,
  row: SignInRow,
  now: number
): Promise<SignInRow | undefined> => {
  const [leased] = await drizzle(db)
    .update(aiSignIns)
    .set({ refreshUntil: new Date(now + refreshLeaseMs) })
    .where(
      and(
        unchanged(row),
        or(
          isNull(aiSignIns.refreshUntil),
          lte(aiSignIns.refreshUntil, new Date(now))
        )
      )
    )
    .returning();
  return leased;
};

/**
 * `row` unchanged, and the lease on it still the one it was read with. One
 * that lapsed may be another refresh's by now, with the same refresh token:
 * what becomes of the row is then that one's to say.
 */
const stillLeased = (row: SignInRow): SQL =>
  sql`${unchanged(row)} AND ${
    row.refreshUntil === null
      ? isNull(aiSignIns.refreshUntil)
      : eq(aiSignIns.refreshUntil, row.refreshUntil)
  }`;

/**
 * Deletes a sign-in that is no use any more, recorded, only if `row` is
 * still what is stored (`stillLeased`): a refresh whose lease lapsed may
 * hear `invalid_grant` for a token another already sent. Whether it did.
 */
const endSignIn = async (
  env: Env,
  row: SignInRow,
  reason: "invalid_grant" | "answer_incomplete" | "unreadable"
): Promise<boolean> =>
  await recordEventIf(
    env,
    signInEvent({ type: "system" }, "ended", row.userId, reason),
    { from: aiSignIns, where: stillLeased(row) },
    [drizzle(env.DB).delete(aiSignIns).where(stillLeased(row))]
  );

/**
 * Refreshes under the lease just taken, with which `row` was read; the new
 * access token. `undefined` when it lost to a change meanwhile, and what it
 * got is dropped: the caller looks at what is stored now. Its lease is let
 * go whatever goes wrong, and never another's.
 */
const refreshUnderLease = async (
  env: Env,
  vault: Vault,
  row: SignInRow
): Promise<string | undefined> => {
  const db = drizzle(env.DB);
  try {
    const held = await open(vault, row);
    let minted: TokenSet | undefined;
    try {
      minted = await refreshTokens(
        tokenEndpoint,
        clientOf(held.clientId),
        "",
        held.refreshToken
      );
    } catch (error) {
      if (!isInvalidGrant(error)) {
        log.warn("ai_sign_in.refresh_failed", errorFields(error));
        throw aiSignInErrors.create("ai_sign_in.refresh_failed");
      }
    }
    const next =
      minted === undefined ? undefined : signInOf(minted, held.clientId);
    if (minted === undefined || next === undefined) {
      // The grant is gone, or the vendor renewed it as one that is no use,
      // and asking again with a token it has answered to can't mend that.
      const reason =
        minted === undefined ? "invalid_grant" : "answer_incomplete";
      if (!(await endSignIn(env, row, reason))) {
        return undefined;
      }
      throw aiSignInErrors.create("ai_sign_in.signed_out");
    }
    const stored = await db
      .update(aiSignIns)
      .set({
        sealed: await seal(vault, row.userId, next),
        accessExpiresAt: new Date(minted.expiresAt),
        generation: row.generation + 1,
        refreshUntil: null,
      })
      .where(unchanged(row))
      .returning({ userId: aiSignIns.userId });
    return stored.length > 0 ? next.accessToken : undefined;
  } catch (error) {
    await db
      .update(aiSignIns)
      .set({ refreshUntil: null })
      .where(stillLeased(row));
    throw error;
  }
};

/**
 * The access token of `userId`'s own account, good for at least a minute:
 * the bearer of a request to `resource`, and all one needs. Refreshed first
 * when it is about to run out, one refresh at a time across isolates, as
 * tokens.ts does it. Only for connect itself, to send a model call of that
 * person's own: never to be answered over RPC. `ai_sign_in.signed_out` when
 * they aren't signed in, or the vendor ended their grant or renewed it as no
 * use; `ai_sign_in.refresh_failed` when it couldn't say.
 */
export const tokenForPerson = async (
  env: Env,
  userId: string
): Promise<string> => {
  const vault = await requireVault(env);
  const deadline = Date.now() + refreshLeaseMs + refreshPollMs;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- waits for the lease holder
    const row = await readRow(env.DB, userId);
    if (row === undefined) {
      throw aiSignInErrors.create("ai_sign_in.signed_out");
    }
    const now = Date.now();
    if (row.accessExpiresAt.getTime() - expirySkewMs > now) {
      // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
      const { accessToken } = await open(vault, row);
      return accessToken;
    }
    // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
    const leased = await takeLease(env.DB, row, now);
    if (leased !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one of the loop's exits
      const token = await refreshUnderLease(env, vault, leased);
      if (token !== undefined) {
        return token;
      }
      // Lost to a change: what is stored now decides.
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- waits for the lease holder
    await scheduler.wait(refreshPollMs);
  }
  throw aiSignInErrors.create("ai_sign_in.refresh_failed");
};

/**
 * Seals sign-ins still under the previous key again with the current one, a
 * batch per clock run (tokens.ts `resealTokens`). One that doesn't open was
 * changed at rest and can never be used: it ends, so its person signs in
 * again and it doesn't hold up the rest.
 */
export const resealAiSignIns = async (env: Env): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(aiSignIns)
    .where(like(aiSignIns.sealed, vault.sealedWithPrevious))
    .limit(resealBatchSize);
  for (const row of rows) {
    let signIn: SignIn;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      signIn = await open(vault, row);
    } catch (error) {
      log.error("vault.open_failed", errorFields(error));
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      await endSignIn(env, row, "unreadable");
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    const sealed = await seal(vault, row.userId, signIn);
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    await db
      .update(aiSignIns)
      .set({ sealed })
      .where(and(unchanged(row), eq(aiSignIns.sealed, row.sealed)));
  }
};
