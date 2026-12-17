/**
 * A stand-in for ChatGPT's sign-in. `authorize` is the person signing in
 * there: the vendor registers a client for that one sign-in, and their
 * browser ends on an address that names it, which they paste. The token
 * endpoint redeems a code once, only for that client and with the verifier
 * whose challenge the authorization carried, and rotates the refresh token
 * at every refresh. A test reads back every request, and chooses how the
 * endpoint answers the next.
 */
import { toBase64Url } from "@grasp-os/shared/encoding";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { pkceChallenge } from "../src/oauth-flows.ts";
import { json } from "./internet.ts";

const tokenUrl = "https://auth.openai.com/api/accounts/oauth/token";
const resource = "https://api.openai.com/v1";
const grantedScope =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

/** How long the fake's access tokens last, in seconds. */
export const accessLifetimeSeconds = 3600;

/** How the endpoint answers a request, in place of its own answer. */
type Answer = (form: URLSearchParams) => Promise<Response>;

/** What a person agreed to: whose account, through which client. */
interface Grant {
  account: string;
  clientId: string;
}

const idToken = (email: string): string =>
  [{ alg: "none" }, { email }, { signed: crypto.randomUUID() }]
    .map((part) => toBase64Url(new TextEncoder().encode(JSON.stringify(part))))
    .join(".");

export const fakeChatGPT = () => {
  /** Each code not redeemed yet. */
  const codes = new Map<
    string,
    { challenge: string; redirectUri: string; grant: Grant }
  >();
  /** Each refresh token that still works. */
  const grants = new Map<string, Grant>();
  /** Whose account each access token is of. */
  const accounts = new Map<string, string>();
  /** Everything a person or the vendor gave: none may be read anywhere. */
  const secrets: string[] = [];
  let answers: (
    | Answer
    | (() => Promise<Response | undefined>)
    | (() => Promise<void>)
  )[] = [];
  /** What the next tokens' answer says otherwise. */
  let changes: Record<string, unknown> = {};
  beforeEach(() => {
    codes.clear();
    grants.clear();
    accounts.clear();
    secrets.length = 0;
    answers = [];
    changes = {};
  });

  const issue = (grant: Grant): Response => {
    const refreshToken = `refresh-${crypto.randomUUID()}`;
    const accessToken = `access-${crypto.randomUUID()}`;
    const email = `${crypto.randomUUID()}@person.test`;
    const identity = idToken(email);
    grants.set(refreshToken, grant);
    accounts.set(accessToken, grant.account);
    secrets.push(refreshToken, accessToken, identity, email);
    const answer = {
      access_token: accessToken,
      refresh_token: refreshToken,
      id_token: identity,
      expires_in: accessLifetimeSeconds,
      scope: grantedScope,
      token_type: "Bearer",
      ...changes,
    };
    changes = {};
    return json(answer);
  };

  const redeem = async (form: URLSearchParams): Promise<Response> => {
    const code = form.get("code") ?? "";
    const held = codes.get(code);
    codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    secrets.push(verifier);
    return held !== undefined &&
      held.grant.clientId === form.get("client_id") &&
      held.challenge === (await pkceChallenge(verifier)) &&
      held.redirectUri === form.get("redirect_uri")
      ? issue(held.grant)
      : json({ error: "invalid_grant" }, 400);
  };

  const refresh = (form: URLSearchParams): Response => {
    const token = form.get("refresh_token") ?? "";
    const grant = grants.get(token);
    if (grant === undefined || grant.clientId !== form.get("client_id")) {
      return json({ error: "invalid_grant" }, 400);
    }
    grants.delete(token);
    return issue(grant);
  };

  /** Every request that left connect: where to, and its form. */
  const sent: { url: string; form: URLSearchParams }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const form = new URLSearchParams(
        init?.body instanceof URLSearchParams ? init.body : undefined
      );
      sent.push({ url: request.url, form });
      if (request.url !== tokenUrl || request.method !== "POST") {
        return json({ error: "server_error" }, 404);
      }
      const planned = await answers.shift()?.(form);
      if (planned instanceof Response) {
        return planned;
      }
      if (form.get("resource") !== resource) {
        return json({ error: "invalid_request" }, 400);
      }
      return form.get("grant_type") === "refresh_token"
        ? refresh(form)
        : await redeem(form);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  return {
    tokenUrl,
    sent,
    secrets,
    /** The token requests of `grant` connect sent. */
    tokenRequests: (grant: "authorization_code" | "refresh_token") =>
      sent
        .map(({ form }) => form)
        .filter((form) => form.get("grant_type") === grant),
    /** Whose account the vendor takes `accessToken` for. */
    accountOf: (accessToken: string): string | undefined =>
      accounts.get(accessToken),
    /** Answers the next token request with `answer`. */
    next: (answer: Answer): void => {
      answers.push(answer);
    },
    /** Grants the next tokens as ever, in an answer with these fields changed. */
    granting: (changed: Record<string, unknown>): void => {
      changes = changed;
    },
    /** Does `work` while the next token request is at the vendor, which then answers as it would. */
    meanwhile: (work: () => Promise<void>): void => {
      answers.push(work);
    },
    /**
     * Holds the next token request at the vendor, once it `arrived`, until
     * `answer` is called: with how it answers, or none for as it would.
     */
    hold: () => {
      const arrived = Promise.withResolvers<null>();
      const answered = Promise.withResolvers<Response | undefined>();
      answers.push(async () => {
        arrived.resolve(null);
        return await answered.promise;
      });
      return {
        arrived: arrived.promise,
        answer: (response?: Response): void => {
          answered.resolve(response);
        },
      };
    },
    /** The vendor ends every grant, as a person does in their settings. */
    revokeAll: (): void => {
      grants.clear();
    },
    /**
     * Signs in at the vendor's address `url` to `account`, and agrees: the
     * address the browser ends on.
     */
    authorize: (url: string, account = "some account"): string => {
      const asked = new URL(url).searchParams;
      const code = `code-${crypto.randomUUID()}`;
      const clientId = `client-${crypto.randomUUID()}`;
      const redirectUri = asked.get("redirect_uri") ?? "";
      codes.set(code, {
        challenge: asked.get("code_challenge") ?? "",
        redirectUri,
        grant: { account, clientId },
      });
      const state = asked.get("state") ?? "";
      secrets.push(code, state, clientId, asked.get("nonce") ?? "");
      const back = new URL(redirectUri);
      back.search = new URLSearchParams({
        code,
        scope: grantedScope,
        state,
        client_id: clientId,
      }).toString();
      return back.href;
    },
  };
};
