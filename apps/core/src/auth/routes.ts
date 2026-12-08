import { requestErrors } from "@grasp-os/shared/errors";
import { z } from "zod";

import { errorResponse } from "../errors.ts";
import { mailSends } from "../mail.ts";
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
 * The IdP, or for a Grasp-hosted deployment the sign-in broker, redirects
 * back here, one path per provider.
 */
const callbackPath = /^\/sso\/callback\/[a-z-]+$/u;

const isAllowed = (method: string, path: string): boolean =>
  allowedRoutes.has(`${method} ${path}`) ||
  (method === "GET" && callbackPath.test(path));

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

/**
 * The callback's redirect without `error_description`: the IdP's, the
 * broker's or Better Auth's own words for a refusal, which would stay in
 * the address bar and the history. The sign-in page shows a fixed message
 * for the `error` code alone (apps/web sign-in-errors.ts).
 */
const withoutDescription = (response: Response, origin: string): Response => {
  const location = response.headers.get("location");
  if (location === null) {
    return response;
  }
  const target = new URL(location, origin);
  if (!target.searchParams.has("error_description")) {
    return response;
  }
  target.searchParams.delete("error_description");
  const cleaned = new Response(response.body, response);
  cleaned.headers.set(
    "location",
    location.startsWith("/")
      ? `${target.pathname}${target.search}${target.hash}`
      : target.href
  );
  return cleaned;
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
  if (callbackPath.test(path)) {
    return withoutDescription(await auth.handler(request), config.origin);
  }
  return await auth.handler(request);
};
