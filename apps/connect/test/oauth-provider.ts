/**
 * Stand-ins for the OAuth providers connect talks to: Entra ID and Google's
 * token and revocation endpoints, answering connect's own outbound
 * requests. They check PKCE as the real ones do (a code only redeems with
 * the verifier whose challenge the authorization carried) and issue tokens
 * with an ID token for the account the test chose. Tests read back every
 * request, and choose how refreshes and revocations fare.
 */
import { toBase64Url } from "@grasp-os/shared/encoding";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { acmeTenant, clients } from "./provider-config.ts";

export type ProviderName = Exclude<
  keyof typeof clients,
  | "microsoftDirectory"
  | "googleDirectory"
  | "microsoftDocuments"
  | "googleDocuments"
>;

/** The account a code is for, as its ID token will say. */
export interface Account {
  provider: ProviderName;
  /** Microsoft: the tenant ID. Google: the Workspace domain, if any. */
  tenant?: string;
  subject: string;
  email: string;
  /** Google only. */
  emailVerified?: boolean;
  /** Who the ID token is for; Grasp's app unless a test says otherwise. */
  audience?: string;
  /** Microsoft only: a B2B guest, signed in by this other identity provider. */
  guestFrom?: string;
  /**
   * Microsoft only: a sign-in name (UPN) that isn't the account's email
   * address, which the ID token then names as its `email`.
   */
  signInName?: string;
  /**
   * The account's other addresses: Microsoft's `smtp:` proxy addresses, or
   * Google's send-as addresses, verified unless `unverified` names them.
   */
  aliases?: string[];
  /** Google only: send-as addresses Google hasn't verified. */
  unverified?: string[];
  /**
   * The scopes the token answer says it granted (its `scope`): what the
   * consent asked for unless set, as Entra and Google list them; null for
   * an answer that says nothing of them.
   */
  granted?: string | null;
}

/** One request connect sent to a provider. */
export interface ProviderRequest {
  url: string;
  form: URLSearchParams;
}

/** How a refresh or revocation fares: an answer, or a promise of one. */
export type Answer = () => Response | Promise<Response>;

interface ProviderState {
  requests: ProviderRequest[];
  /** Every token issued, access and refresh, so tests can look for them. */
  issued: string[];
  codes: Map<string, { challenge: string; account: Account }>;
  /** Runs before a code is redeemed; a failure is sent instead. */
  exchange: Answer | undefined;
  /** Runs before a refresh is answered; a failure is sent instead. */
  refresh: Answer | undefined;
  revoke: Answer | undefined;
  /**
   * Whether a refresh sends a new refresh token back: by default Entra
   * does and Google doesn't.
   */
  rotate: boolean | undefined;
  /** Refresh token → the account it was issued for. */
  grants: Map<string, Account>;
  /** Every token issued (access and refresh) → its account. */
  holders: Map<string, Account>;
  /** Answers the account's profile lookup instead, when set. */
  profile: Answer | undefined;
  /**
   * The scopes a refresh says it granted, instead of the account's; null
   * for an answer that says nothing of them.
   */
  refreshGranted: string | null | undefined;
  /** The `expires_in` of the tokens it issues, instead of an hour. */
  expiresIn: number | undefined;
}

const sameGrant = (a: Account, b: Account): boolean =>
  a.provider === b.provider && a.subject === b.subject;

const unsignedJwt = (claims: Record<string, unknown>): string =>
  [
    toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256" }))),
    toBase64Url(new TextEncoder().encode(JSON.stringify(claims))),
    "signature",
  ].join(".");

const idTokenFor = (account: Account): string => {
  const audience = account.audience ?? clients[account.provider].id;
  if (account.provider === "microsoft") {
    const tenant = account.tenant ?? acmeTenant;
    return unsignedJwt({
      iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
      aud: audience,
      tid: tenant,
      oid: account.subject,
      preferred_username: account.signInName ?? account.email,
      ...(account.signInName === undefined ? {} : { email: account.email }),
      idp: account.guestFrom,
    });
  }
  return unsignedJwt({
    iss: "https://accounts.google.com",
    aud: audience,
    sub: account.subject,
    hd: account.tenant,
    email: account.email,
    email_verified: account.emailVerified ?? true,
  });
};

const s256 = async (verifier: string): Promise<string> =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    )
  );

/**
 * A token endpoint's error answer, with Entra's `error_codes` when given
 * (its "STS-specific error codes").
 */
const oauthError = (
  error: string,
  status = 400,
  errorCodes?: readonly number[]
): Response =>
  Response.json(
    {
      error,
      error_description: "Refused",
      ...(errorCodes === undefined ? {} : { error_codes: errorCodes }),
    },
    { status }
  );

/** Where connect reads an account's own addresses (account-addresses.ts). */
export const profileUrls: ReadonlySet<string> = new Set([
  "https://graph.microsoft.com/v1.0/me",
  "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs",
]);

const isProviderUrl = (url: URL): boolean =>
  url.host === "login.microsoftonline.com" ||
  url.host === "oauth2.googleapis.com";

/**
 * The providers, for each test in the file. `authorize(url, account)`
 * plays the person consenting at the provider: it returns the code the
 * provider would send back, bound to that authorization's PKCE challenge.
 */
export const fakeProviders = () => {
  const state: ProviderState = {
    requests: [],
    issued: [],
    codes: new Map(),
    exchange: undefined,
    refresh: undefined,
    revoke: undefined,
    rotate: undefined,
    grants: new Map(),
    holders: new Map(),
    profile: undefined,
    refreshGranted: undefined,
    expiresIn: undefined,
  };
  let counter = 0;
  const issue = (prefix: string): string => {
    counter += 1;
    const token = `${prefix}-${counter}-${crypto.randomUUID()}`;
    state.issued.push(token);
    return token;
  };
  /** Issues an access token, then (last) a refresh token when asked. */
  const tokens = (account: Account, withRefresh: boolean): Response => {
    const accessToken = issue("access");
    const refreshToken = withRefresh ? issue("refresh") : undefined;
    state.holders.set(accessToken, account);
    if (refreshToken !== undefined) {
      state.grants.set(refreshToken, account);
      state.holders.set(refreshToken, account);
    }
    return Response.json({
      token_type: "Bearer",
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: state.expiresIn ?? 3600,
      id_token: idTokenFor(account),
      ...(typeof account.granted === "string"
        ? { scope: account.granted }
        : {}),
    });
  };

  const tokenEndpoint = async (form: URLSearchParams): Promise<Response> => {
    const clientId = form.get("client_id");
    const client =
      [
        clients.google,
        clients.microsoftDirectory,
        clients.googleDirectory,
        clients.microsoftDocuments,
        clients.googleDocuments,
      ].find(({ id }) => id === clientId) ?? clients.microsoft;
    if (form.get("client_secret") !== client.secret) {
      return oauthError("invalid_client", 401);
    }
    if (form.get("grant_type") === "authorization_code") {
      const code = form.get("code") ?? "";
      const issuedFor = state.codes.get(code);
      state.codes.delete(code);
      const verifier = form.get("code_verifier") ?? "";
      if (
        issuedFor === undefined ||
        (await s256(verifier)) !== issuedFor.challenge
      ) {
        return oauthError("invalid_grant");
      }
      if (state.exchange !== undefined) {
        const answer = await state.exchange();
        if (!answer.ok) {
          return answer;
        }
      }
      return tokens(issuedFor.account, true);
    }
    if (form.get("grant_type") === "refresh_token") {
      const account = state.grants.get(form.get("refresh_token") ?? "");
      if (account === undefined) {
        return oauthError("invalid_grant");
      }
      if (state.refresh !== undefined) {
        const answer = await state.refresh();
        if (!answer.ok) {
          return answer;
        }
      }
      const { granted: _granted, ...unsaid } = account;
      let renewed: Account = account;
      if (state.refreshGranted === null) {
        renewed = unsaid;
      } else if (state.refreshGranted !== undefined) {
        renewed = { ...account, granted: state.refreshGranted };
      }
      return tokens(renewed, state.rotate ?? account.provider === "microsoft");
    }
    return oauthError("unsupported_grant_type");
  };

  /**
   * The account's own profile, as connect reads its addresses: Graph's
   * `/me` (`mail`, `proxyAddresses`) or Gmail's send-as list, for the
   * account the bearer token was issued to.
   */
  const profileOf = async (request: Request): Promise<Response> => {
    if (state.profile !== undefined) {
      const answered = await state.profile();
      const location = answered.headers.get("location");
      // As fetch does, unless asked not to: it follows a redirect, its
      // headers (the bearer token too) along.
      return answered.status >= 300 &&
        answered.status < 400 &&
        location !== null &&
        request.redirect !== "manual"
        ? await globalThis.fetch(location, { headers: request.headers })
        : answered;
    }
    const token = (request.headers.get("authorization") ?? "").replace(
      "Bearer ",
      ""
    );
    const account = state.holders.get(token);
    if (account === undefined) {
      return Response.json(
        { error: { code: "InvalidAuthenticationToken" } },
        {
          status: 401,
        }
      );
    }
    const aliases = account.aliases ?? [];
    return account.provider === "microsoft"
      ? Response.json({
          // The account's Entra object ID, as Graph's /me answers it.
          id: account.subject,
          mail: account.email,
          proxyAddresses: [
            `SMTP:${account.email}`,
            ...aliases.map((alias) => `smtp:${alias}`),
            // A SIP address for calls, which no mail is delivered to.
            `SIP:${account.email.replace("@", "-voice@")}`,
          ],
        })
      : Response.json({
          // Each with its signature too, unless the request asks for only
          // the fields it reads, as Gmail answers.
          sendAs: [
            { sendAsEmail: account.email, isPrimary: true },
            ...aliases.map((alias) => ({
              sendAsEmail: alias,
              verificationStatus: "accepted",
            })),
            ...(account.unverified ?? []).map((alias) => ({
              sendAsEmail: alias,
              verificationStatus: "pending",
            })),
          ].map((entry) =>
            new URL(request.url).searchParams.has("fields")
              ? entry
              : { ...entry, signature: "<p>Kind regards</p>".repeat(4000) }
          ),
        });
  };

  const answer = async (url: URL, form: URLSearchParams): Promise<Response> => {
    if (url.pathname.endsWith("/token")) {
      return await tokenEndpoint(form);
    }
    if (url.href === "https://oauth2.googleapis.com/revoke") {
      if (state.revoke !== undefined) {
        return await state.revoke();
      }
      // Google revokes the whole grant of the account and client, whichever
      // of its tokens is revoked.
      const holder = state.holders.get(form.get("token") ?? "");
      for (const [token, account] of state.grants) {
        if (holder !== undefined && sameGrant(account, holder)) {
          state.grants.delete(token);
        }
      }
      return new Response(null, { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };

  beforeEach(() => {
    state.requests.length = 0;
    state.issued.length = 0;
    state.codes.clear();
    state.grants.clear();
    state.holders.clear();
    state.exchange = undefined;
    state.refresh = undefined;
    state.revoke = undefined;
    state.rotate = undefined;
    state.profile = undefined;
    state.refreshGranted = undefined;
    state.expiresIn = undefined;
    const passThrough = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (profileUrls.has(url.origin + url.pathname)) {
        return await profileOf(request);
      }
      if (!isProviderUrl(url)) {
        return await passThrough(input, init);
      }
      const body = await request.arrayBuffer();
      const form = new URLSearchParams(new TextDecoder().decode(body));
      state.requests.push({ url: url.href, form });
      return await answer(url, form);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  return {
    state,
    /** The code the provider sends back after `account` consents at `url`. */
    authorize: (authorizationUrl: string, account: Account): string => {
      const url = new URL(authorizationUrl);
      const code = `code-${crypto.randomUUID()}`;
      state.codes.set(code, {
        challenge: url.searchParams.get("code_challenge") ?? "",
        account: {
          ...account,
          granted:
            account.granted === undefined
              ? url.searchParams.get("scope")
              : account.granted,
        },
      });
      return code;
    },
    /** The token requests connect sent, by grant type. */
    tokenRequests: (grantType: string): ProviderRequest[] =>
      state.requests.filter(({ form }) => form.get("grant_type") === grantType),
    revocations: (): ProviderRequest[] =>
      state.requests.filter(({ url }) => url.endsWith("/revoke")),
    /** Whether the account's grant still holds at the provider. */
    grantHolds: (account: Account): boolean =>
      [...state.grants.values()].some((held) => sameGrant(held, account)),
    oauthError,
  };
};
