import { authFor } from "../auth/auth.ts";
import { signInConfig } from "../auth/config.ts";
import { mayNotAct } from "../auth/membership-sql.ts";
import type { LinkCaller } from "./store.ts";

// Who calls on someone's interview (GRA-1790): its calls on core's
// connection (interview-rpc.ts), a line said on it, and its live
// transcription. Every one of them needs a session from
// the company's sign-in, and the store opens an interview only to the
// account it belongs to, or, the first time, to an account whose verified
// address the interview went to (the store's `#heldAt`). From the threat
// model:
//
// - Someone else signed in (handed the address by a colleague, or the
//   admin): their session's account isn't the interview's, nor their
//   address the one it went to; the store answers that they have none.
// - Another site making a signed-in person's browser drive their
//   interview: a request another site sent is refused before anything is
//   read. The connection's upgrade must name the deployment's own origin
//   (rpc.ts `isOwnOrigin`); a plain request must say where it comes from
//   (`Sec-Fetch-Site`), or, from a browser that doesn't (one from before
//   2023, a tool), name the deployment's own origin (`Origin`, which every
//   browser sends with a POST and a WebSocket upgrade), or it is refused as
//   from elsewhere: the session's cookie being `SameSite=Lax` is not all
//   that holds.
// - Grasp's staff: a staff session opens no interview here. Staff read
//   interviews only through their own audited views.
// - A session for someone's interview alone reaching anything else: this
//   is the only place it is read (identity.ts `sessionIdentity` answers
//   nobody for it), and its connection reaches no member's API (rpc.ts).
// - A guest (roles.ts `guestRole`), or anyone else who may no longer act
//   (removed, suspended): no interview opens for them, whatever address
//   their account holds. Someone signed in for their interview alone is
//   no member, and may act (membership-sql.ts `mayAct`).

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

/**
 * Who calls, for a request whose site was checked already (a connection's
 * upgrade, rpc.ts): the account behind the session `headers` carry and the
 * address the company's sign-in verified for it. Undefined with no
 * session, Grasp staff's, a guest's, or one of someone who may not act.
 */
export const sessionCaller = async (
  env: Env,
  headers: Headers
): Promise<LinkCaller | undefined> => {
  // No cookie, no session: nothing to look up.
  if (!headers.has("cookie")) {
    return undefined;
  }
  const auth = await authFor(env, signInConfig(env));
  const found = await auth?.api.getSession({ headers });
  if (
    !found ||
    found.session.staff ||
    found.session.guest ||
    (await mayNotAct(env, found.user.id))
  ) {
    return undefined;
  }
  return { account: found.user.id, address: found.user.email };
};

/**
 * Who calls, for a plain request: as `sessionCaller` says, once the
 * request is of the deployment's own pages (`fromOwnSite`); `cross_site`
 * for one another site sent, `sign_in` for one that names nobody.
 */
export const interviewCaller = async (
  env: Env,
  headers: Headers
): Promise<LinkCaller | NoCaller> => {
  if (!fromOwnSite(headers, signInConfig(env)?.origin)) {
    return "cross_site";
  }
  return (await sessionCaller(env, headers)) ?? "sign_in";
};
