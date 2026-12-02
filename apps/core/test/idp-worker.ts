/**
 * The fake IdP as a Worker of its own, for local development (`vp run dev`)
 * and the end-to-end tests: core's Entra and Google sign-ins go here
 * instead of to Microsoft and Google (`DEV_IDP_ORIGIN`,
 * src/auth/config.ts). Whoever signs in is a member of the tenant they
 * sign in to, or of the Google Workspace of their address, with the email
 * they give: the `login_hint` core passes on, or else one typed into the
 * form here. Grasp's staff sign in with Google as `localStaff`.
 */
import { createIdp } from "./fake-idp.ts";
import type { Claims, Idp } from "./fake-idp.ts";
import { localAdmin } from "./sign-in-config.ts";

/** An IdP for each origin the Worker is reached at, created on first use. */
const idps = new Map<string, Idp>();

const idpAt = (origin: string): Idp => {
  const idp = idps.get(origin) ?? createIdp(origin);
  idps.set(origin, idp);
  return idp;
};

const wordBreak = /[.@+_-]/u;

/** A name from the email's first word: Ada for ada.lovelace@acme.test. */
const nameOf = (email: string): string => {
  const [word = ""] = email.split(wordBreak);
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
};

const authorizePath = /^\/(?<tenant>[^/]+)\/oauth2\/v2\.0\/authorize$/u;
const googleAuthorizePath = "/google/o/oauth2/v2/auth";

/** The ID token's claims for `email`, at Entra's `tenant` or else at Google. */
const claimsOf = (email: string, tenant: string | undefined): Claims =>
  tenant === undefined
    ? {
        sub: `sub-${email}`,
        // A member of the Google Workspace of their address.
        hd: email.slice(email.lastIndexOf("@") + 1),
        email,
        email_verified: true,
        name: nameOf(email),
      }
    : {
        sub: `sub-${email}`,
        oid: `oid-${email}`,
        tid: tenant,
        // A member of the tenant, not a B2B guest.
        acct: 0,
        email,
        name: nameOf(email),
      };

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** Asks for an email, and sends the authorization request again with it. */
const emailForm = (url: URL): Response => {
  const fields = [...url.searchParams]
    .filter(([name]) => name !== "login_hint")
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`
    )
    .join("");
  return new Response(
    `<!doctype html><title>Local sign-in</title>
<form method="get" action="${escapeHtml(url.pathname)}">${fields}
<label>Email <input name="login_hint" type="email" value="${localAdmin}" required></label>
<button>Sign in</button></form>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
};

/** What the IdP answers `request`. */
const answerOf = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const idp = idpAt(url.origin);
  const tenant = authorizePath.exec(url.pathname)?.groups?.tenant;
  const google = url.pathname === googleAuthorizePath;
  if ((tenant !== undefined || google) && request.method === "GET") {
    const email = url.searchParams.get("login_hint")?.toLowerCase();
    if (email === undefined || email === "") {
      return emailForm(url);
    }
    const callback = idp.authorize(url, claimsOf(email, tenant));
    return Response.redirect(callback.href, 302);
  }
  try {
    return await idp.fetch(request);
  } catch {
    return new Response("Not found", { status: 404 });
  }
};

export default {
  fetch: async (request: Request): Promise<Response> => {
    const answer = await answerOf(request);
    // One line per request as it is answered, which wrangler's log keeps
    // with its time (the end-to-end tests keep that log with the traces,
    // playwright.config.ts): beside core's log, it shows whether a
    // sign-in's call here was answered, and when. Never the query or the
    // body, which carry codes and tokens.
    console.log({
      event: "idp.request",
      method: request.method,
      path: new URL(request.url).pathname,
      status: answer.status,
    });
    return answer;
  },
};
