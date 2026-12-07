import { clientDomain } from "@grasp-os/shared/names";
import { loopbackHosts, newClientIdSchema } from "@grasp-os/shared/router";

import { authFor, mayNotAct } from "../auth/auth.ts";
import { signInConfig } from "../auth/config.ts";
import type { LinkCaller } from "./store.ts";

/**
 * The most one model call on someone's interview may write, its thinking
 * included: whoever holds the interview asks for each one, a turn's line
 * and notes or a part's story, up to the store's calls a minute, the
 * threat model's "run up the bill". Well below a model's maximum, with
 * room for a short think before six short lines, a turn's facts or a
 * short story.
 */
export const linkAnswerTokens = 4000;

// Who calls a route of someone's interview (GRA-1790): `/api/interview`,
// its turns, stories and recordings, a line said on it, and its live
// transcription. Every one of them needs a session from the company's
// sign-in, and the store opens an interview only to the account it belongs
// to, or, the first time, to an account whose verified address the link
// went to (the store's `#heldAt`). From the threat model:
//
// - Someone else holding the link (forwarded, or handed out by the admin):
//   their session's account isn't the interview's, nor their address the
//   one it went to; the store answers as for a link that never was.
// - Another site making a signed-in person's browser drive their
//   interview: a request another site sent is refused before anything is
//   read. The browser says where it comes from (`Sec-Fetch-Site`); one
//   that doesn't (a browser from before 2023, a tool) must name the
//   deployment's own origin (`Origin`, which every browser sends with a
//   POST and a WebSocket upgrade), or it is refused as from elsewhere:
//   the session's cookie being `SameSite=Lax` is not all that holds.
// - Grasp's staff: a staff session opens no interview here. Staff read
//   interviews only through their own audited views.
// - A session for someone's interview alone reaching anything else: this
//   is the only place it is read (identity.ts `sessionIdentity` answers
//   nobody for it).
// - A guest (roles.ts `guestRole`), or anyone else who may no longer act
//   (removed, suspended): no interview opens for them, whatever address
//   their account holds. Someone signed in for their interview alone is
//   no member, and may act (membership-sql.ts `mayAct`).
// - A staging test company whose testers have no account at its sign-in:
//   only there, and only where `INTERVIEW_LINK_OPEN` is set to "true"
//   (`linkOpenEnabled`), a link's secret alone opens its interview, as
//   the account `link:<the secret's hash>` (`linkCallerFor`). Locked to a
//   client of staging, or this machine, by the deployment's own origin, so
//   the switch set on production opens nothing. Everything else holds: a
//   request another site sent is still refused first, and the store still
//   answers an unknown, erased, paused or closed link, a call past its
//   limit, and a save before they took part as it would for anyone.

/** Where a request may come from: the page itself, or a navigation typed in. */
const sameSiteFetches = new Set(["same-origin", "none"]);

/**
 * Whether `headers` are of a request this deployment's own pages made: by
 * `Sec-Fetch-Site` where the browser sends it, else by an `Origin` that is
 * the deployment's own. A request with neither is from nowhere we know.
 */
export const fromOwnSite = (
  headers: Headers,
  origin: string | undefined
): boolean => {
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite !== null) {
    return sameSiteFetches.has(fetchSite);
  }
  return origin !== undefined && headers.get("origin") === origin;
};

/** Why a request names nobody who may open an interview. */
export type NoCaller = "cross_site" | "sign_in";

/** Whether `caller` is nobody who may open an interview, and why. */
export const isNoCaller = (
  caller: LinkCaller | NoCaller | "link_open"
): caller is NoCaller => caller === "cross_site" || caller === "sign_in";

/**
 * Whether a link's secret alone opens its interview here: only where
 * `INTERVIEW_LINK_OPEN` is "true" and the deployment's own origin
 * (`SIGN_IN.origin`, exactly as an origin reads) is this machine, or one
 * client of staging: `https://<id>.<staging's domain>`, on the default
 * port, its id one a client may have (`newClientIdSchema`), so never the
 * admin's or the auth relay's host. Production's clients, a custom domain,
 * and a deployment without sign-in never are.
 */
export const linkOpenEnabled = (
  env: Pick<Env, "INTERVIEW_LINK_OPEN" | "SIGN_IN">,
  config = signInConfig(env)
): boolean => {
  if (
    env.INTERVIEW_LINK_OPEN !== "true" ||
    config === undefined ||
    !URL.canParse(config.origin)
  ) {
    return false;
  }
  const url = new URL(config.origin);
  if (url.origin !== config.origin) {
    return false;
  }
  if (loopbackHosts.has(url.hostname)) {
    return true;
  }
  const suffix = `.${clientDomain("staging")}`;
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.hostname.endsWith(suffix) &&
    newClientIdSchema.safeParse(url.hostname.slice(0, -suffix.length)).success
  );
};

/** What every account a link's secret alone names starts with. */
export const linkAccountPrefix = "link:";

/**
 * Whether `account` is one a link's secret alone names (`linkCallerFor`),
 * never a person's: no account core's sign-in makes starts so.
 */
export const isLinkAccount = (account: string | null): boolean =>
  account?.startsWith(linkAccountPrefix) === true;

/** Who opens a link by its secret alone: the link itself, by the secret's hash. */
export const linkCallerFor = (secretMark: string): LinkCaller => ({
  account: `${linkAccountPrefix}${secretMark}`,
  address: "",
});

/** Who holds the link whose secret's hash is `secretMark`, as `caller` asks. */
export const linkHolder = (
  caller: LinkCaller | "link_open",
  secretMark: string
): LinkCaller => (caller === "link_open" ? linkCallerFor(secretMark) : caller);

/**
 * Who calls: the account behind the request's session cookie and the
 * address the company's sign-in verified for it; `cross_site` for a request
 * another site sent; `sign_in` with no session, Grasp staff's, or one of
 * someone who may not act. For a call on a link (`allowLinkOpen`), where
 * its secret alone opens it (`linkOpenEnabled`), `link_open` instead of
 * any session: the link's secret then names who holds it (`linkHolder`).
 */
export const interviewCaller = async (
  env: Env,
  headers: Headers,
  { allowLinkOpen = false }: { allowLinkOpen?: boolean } = {}
): Promise<LinkCaller | NoCaller | "link_open"> => {
  const config = signInConfig(env);
  if (!fromOwnSite(headers, config?.origin)) {
    return "cross_site";
  }
  if (allowLinkOpen && linkOpenEnabled(env, config)) {
    return "link_open";
  }
  const auth = await authFor(env, config);
  const found = await auth?.api.getSession({ headers });
  if (!found || found.session.staff || (await mayNotAct(env, found.user.id))) {
    return "sign_in";
  }
  return { account: found.user.id, address: found.user.email };
};
