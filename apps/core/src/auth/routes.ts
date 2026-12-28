import { requestErrors } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { emailMissing } from "@grasp-os/shared/sign-in";
import { z } from "zod";

import { errorResponse } from "../http/errors.ts";
import { mailSends } from "../platform/mail.ts";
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
 * (`organization/members.ts`), which keeps the organization an admin: no route
 * here may change a membership or a role. Nor are Better Auth's own session
 * routes (`/list-sessions`,
 * `/revoke-session(s)`, `/revoke-other-sessions`): they name sessions by
 * their tokens, which are what the cookie holds. A person lists and ends
 * their own sessions over `/rpc` instead (organization/own-sessions.ts). Nor
 * are its member lists (`/get-full-organization`, `/list-members`), which would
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
 * Better Auth's SSO plugin's own refusal of a verified ID token with no
 * email address: `invalid_provider`, the code it also sends for a
 * provider it can't use, told apart only by its description. Core's
 * providers name no UserInfo endpoint and the plugin refuses a token
 * without a subject before (`id_token_subject_missing`), so it means the
 * email alone here.
 */
const noEmail = { error: "invalid_provider", description: "missing_user_info" };

/**
 * The callback's redirect as the sign-in page reads it: without
 * `error_description`, the IdP's, the broker's or Better Auth's own words
 * for a refusal, which would stay in the address bar and the history; the
 * page shows a fixed message for the `error` code alone (apps/web
 * sign-in/sign-in-errors.ts). A token with no email address comes back as
 * core's own `email_missing` (`noEmail`), so the person is told what to do
 * about it. Only for the plugin's own refusal: when the IdP itself sent an
 * `error` (`returned`), the code is its, passed on as it is. The code is
 * decided from the person's own token, before any account is looked up,
 * and says only what that token lacked, nothing of who has an account.
 */
const callbackAnswer = (
  response: Response,
  returned: URL,
  origin: string
): Response => {
  const location = response.headers.get("location");
  if (location === null) {
    return response;
  }
  const target = new URL(location, origin);
  if (!target.searchParams.has("error_description")) {
    return response;
  }
  if (
    !returned.searchParams.has("error") &&
    target.searchParams.get("error") === noEmail.error &&
    target.searchParams.get("error_description") === noEmail.description
  ) {
    target.searchParams.set("error", emailMissing);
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
    let response: Response;
    try {
      response = await auth.handler(request);
    } catch (error) {
      // A browser on its way back from signing in: the sign-in page tells
      // them it didn't work, by the code Better Auth sends for a failure of
      // the database it caught itself.
      log.error("auth.callback_failed", { requestId, ...errorFields(error) });
      return new Response(null, {
        status: 302,
        headers: { location: "/?error=internal_server_error" },
      });
    }
    return callbackAnswer(response, new URL(request.url), config.origin);
  }
  return await auth.handler(request);
};
