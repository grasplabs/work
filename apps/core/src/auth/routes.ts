import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import { requestErrors } from "@grasp-os/shared/errors";
import { z } from "zod";

import { errorResponse } from "../errors.ts";
import { mailSends } from "../mail.ts";
import { relayedAuthorizationUrl } from "../oauth-relay.ts";
import { authBasePath, authFor, notOpenYet } from "./auth.ts";
import { signInConfig } from "./config.ts";
import {
  guestCodeAsked,
  guestCodePath,
  guestSignInPath,
} from "./guest-codes.ts";

/**
 * The Better Auth routes core serves; everything else under `/api/auth` is
 * not found. Better Auth and its plugins bring many more (password sign-up,
 * registering SSO providers, creating organizations, invitations, the
 * admin plugin's user management, bans and impersonation), and an
 * allowlist keeps each one off until we choose it. Core writes a ban
 * itself (bans.ts), with no route. Team changes go through
 * the organization plugin's own permission checks (`auth.ts`); teams are
 * read through core's own API alone (`members.teams()`,
 * `organization.teams()`), which checks the role. Removing
 * members and changing roles go only through core's own API
 * (`members.ts`), which keeps the organization an admin: no route here
 * may change a membership or a role. Nor are Better Auth's own session
 * routes (`/list-sessions`,
 * `/revoke-session(s)`, `/revoke-other-sessions`): they name sessions by
 * their tokens, which are what the cookie holds. A person lists and ends
 * their own sessions over `/rpc` instead (own-sessions.ts). Nor are its
 * member lists (`/get-full-organization`, `/list-members`), which would
 * name guests to every member: who is in the company comes from core's
 * own reads, which leave guests out (membership-sql.ts `mayAct`).
 * A guest signs in with a code mailed to them (guest-codes.ts): asking
 * for one is answered by core itself (`guestCodeAsked`), never by the
 * plugin's route, and signing in with it is the plugin's, for guests
 * alone (auth.ts); neither is a route where the deployment sends no
 * mail. None of the plugin's other routes (verifying an
 * address, passwords, changing an address) is on.
 */
const allowedRoutes = new Set([
  "POST /sign-in/sso",
  `POST ${guestSignInPath}`,
  "GET /get-session",
  "POST /sign-out",
  "POST /organization/create-team",
  "POST /organization/update-team",
  "POST /organization/remove-team",
  "POST /organization/add-team-member",
  "POST /organization/remove-team-member",
]);

/**
 * The IdP redirects back here, one path per provider: straight, or through
 * the OAuth relay.
 */
const callbackPath = /^\/sso\/callback\/[a-z-]+$/u;

const isAllowed = (method: string, path: string): boolean =>
  allowedRoutes.has(`${method} ${path}`) ||
  (method === "GET" && callbackPath.test(path));

/** What `POST /sign-in/sso` asks for: the provider to sign in through. */
const startSchema = z.looseObject({ providerId: z.string() });

/** Better Auth's answer to it: the IdP's URL to send the browser to. */
const startedSchema = z.looseObject({ url: z.url() });

/**
 * A sign-in's start in relay mode: its IdP URL's state put through the
 * relay for the provider asked for (../oauth-relay.ts), so the relay
 * knows whose callback, and which, to send the browser back to; the
 * relay takes it off again, and Better Auth gets back the state it made.
 * Any answer but a started sign-in goes as it is; a started one that
 * can't be relayed throws, as it could never come back.
 */
const relayed = async (
  env: Env,
  request: Request,
  response: Response,
  config: SignInConfig
): Promise<Response> => {
  if (config.callbackOrigin === undefined || !response.ok) {
    return response;
  }
  const start = startSchema.safeParse(await request.json().catch(() => null));
  const started = startedSchema.safeParse(
    await response
      .clone()
      .json()
      .catch(() => null)
  );
  if (!(start.success && started.success)) {
    return response;
  }
  const url = await relayedAuthorizationUrl(env, config, started.data.url, {
    kind: "sign-in",
    provider: start.data.providerId,
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json(
    { ...started.data, url },
    { status: response.status, headers }
  );
};

/** How Better Auth refuses: its code. */
const refusedSchema = z.looseObject({ code: z.string() });

/**
 * What signing in with a code (`guestSignInPath`) answers when it signs
 * nobody in: one answer for every refusal (a wrong code, one tried too
 * often, one run out, no code at all, an address that is no guest's), so
 * none tells anyone who is a guest. Only the gate's refusal, the same for
 * everyone, says what it is.
 */
const codeRefusal = async (response: Response): Promise<Response> => {
  if (response.ok) {
    return response;
  }
  const refused = refusedSchema.safeParse(
    await response
      .clone()
      .json()
      .catch(() => null)
  );
  if (refused.success && refused.data.code === notOpenYet) {
    return response;
  }
  return Response.json(
    { code: "INVALID_OTP", message: "Invalid OTP" },
    { status: 400 }
  );
};

/** Serves `/api/auth/*`. */
export const handleAuthRequest = async (
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  const path = new URL(request.url).pathname.slice(authBasePath.length);
  const config = signInConfig(env);
  const auth = await authFor(env, config);
  // A guest signs in with a mailed code alone: where the deployment sends
  // no mail, neither asking for one nor signing in with one is a route.
  const guestRoute = path === guestCodePath || path === guestSignInPath;
  if (guestRoute && !mailSends(env)) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  // Asking for a guest's code: core's own answer, the plugin's call after.
  if (auth && config && request.method === "POST" && path === guestCodePath) {
    return await guestCodeAsked(request, env, ctx, async (email) => {
      await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
    });
  }
  if (!(auth && config && isAllowed(request.method, path))) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  if (request.method === "POST" && path === guestSignInPath) {
    return await codeRefusal(await auth.handler(request));
  }
  const starting = request.method === "POST" && path === "/sign-in/sso";
  // Read again once Better Auth has, for the provider it was asked for.
  const asked = starting ? request.clone() : request;
  const response = await auth.handler(request);
  return starting ? await relayed(env, asked, response, config) : response;
};
