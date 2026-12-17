/**
 * A stand-in for ChatGPT's sign-in: the token endpoint connect posts to,
 * which redeems a code once, only with the verifier whose challenge the
 * authorization carried, and rotates the refresh token at every refresh.
 * `authorize` is the person signing in there: the address their browser
 * ends on, which they paste. A test reads back every request, and chooses
 * how the endpoint answers the next.
 */
import { toBase64Url } from "@grasp-os/shared/encoding";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { pkceChallenge } from "../src/oauth-flows.ts";
import { json } from "./internet.ts";

const tokenUrl = "https://auth.openai.com/oauth/token";

/** How long the fake's access tokens last, in seconds. */
export const accessLifetimeSeconds = 3600;

/** How the endpoint answers a request, in place of its own answer. */
type Answer = (form: URLSearchParams) => Promise<Response | undefined>;

const jwt = (claims: unknown): string =>
  [{ alg: "none" }, claims, { signed: crypto.randomUUID() }]
    .map((part) => toBase64Url(new TextEncoder().encode(JSON.stringify(part))))
    .join(".");

export const fakeChatGPT = () => {
  /** Each code not redeemed yet, with its challenge and redirect address. */
  const codes = new Map<
    string,
    { challenge: string; redirectUri: string; accountId: string | undefined }
  >();
  /** Each refresh token that still works, with its account. */
  const grants = new Map<string, string | undefined>();
  /** Every secret a person or the vendor gave: none may be read anywhere. */
  const secrets: string[] = [];
  let answers: Answer[] = [];
  beforeEach(() => {
    codes.clear();
    grants.clear();
    secrets.length = 0;
    answers = [];
  });

  const issue = (accountId: string | undefined): Response => {
    const refreshToken = `refresh-${crypto.randomUUID()}`;
    const accessToken = jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: accountId },
    });
    grants.set(refreshToken, accountId);
    secrets.push(refreshToken, accessToken);
    return json({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: accessLifetimeSeconds,
      token_type: "Bearer",
    });
  };

  const redeem = async (form: URLSearchParams): Promise<Response> => {
    const code = form.get("code") ?? "";
    const held = codes.get(code);
    codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    secrets.push(verifier);
    return held !== undefined &&
      held.challenge === (await pkceChallenge(verifier)) &&
      held.redirectUri === form.get("redirect_uri")
      ? issue(held.accountId)
      : json({ error: "invalid_grant" }, 400);
  };

  const refresh = (form: URLSearchParams): Response => {
    const token = form.get("refresh_token") ?? "";
    const held = grants.has(token);
    const accountId = grants.get(token);
    grants.delete(token);
    return held ? issue(accountId) : json({ error: "invalid_grant" }, 400);
  };

  /** Every request that left connect: where to, and its form. */
  const sent: { host: string; form: URLSearchParams }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const form = new URLSearchParams(
        init?.body instanceof URLSearchParams ? init.body : undefined
      );
      sent.push({ host: url.hostname, form });
      if (url.href !== tokenUrl || request.method !== "POST") {
        return json({ error: "server_error" }, 404);
      }
      const planned = await answers.shift()?.(form);
      if (planned !== undefined) {
        return planned;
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
    sent,
    secrets,
    /** The token requests of `grant` connect sent. */
    tokenRequests: (grant: "authorization_code" | "refresh_token") =>
      sent
        .map(({ form }) => form)
        .filter((form) => form.get("grant_type") === grant),
    /** Answers the next token request with `answer`. */
    next: (answer: Answer): void => {
      answers.push(answer);
    },
    /** Does `work` while the next token request is at the vendor, which then answers as it would. */
    meanwhile: (work: () => Promise<void>): void => {
      answers.push(async () => {
        await work();
        return;
      });
    },
    /** The vendor ends every grant, as a person does in their settings. */
    revokeAll: (): void => {
      grants.clear();
    },
    /**
     * Signs in at the vendor's address `url`, and agrees: the address the
     * browser ends on. `accountId` is the account's, none for a token that
     * names none.
     */
    authorize: (
      url: string,
      accountId: string | undefined = `account-${crypto.randomUUID()}`
    ): string => {
      const asked = new URL(url).searchParams;
      const code = `code-${crypto.randomUUID()}`;
      const redirectUri = asked.get("redirect_uri") ?? "";
      codes.set(code, {
        challenge: asked.get("code_challenge") ?? "",
        redirectUri,
        accountId,
      });
      const state = asked.get("state") ?? "";
      secrets.push(code, state);
      if (accountId !== undefined) {
        secrets.push(accountId);
      }
      const back = new URL(redirectUri);
      back.search = new URLSearchParams({
        code,
        scope: "openid profile email offline_access",
        state,
      }).toString();
      return back.href;
    },
  };
};
