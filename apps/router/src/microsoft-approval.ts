import { accountDomainSchema } from "@grasp-os/shared/directory";
import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import { microsoftOrigin } from "@grasp-os/shared/identity-providers";
import { log } from "@grasp-os/shared/log";
import type { Stage } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";

import { approvalWords, languageOf } from "./microsoft-approval-words.ts";
import type { Language } from "./microsoft-approval-words.ts";
import { relayHeaders } from "./relay-pages.ts";
import { cookieOf } from "./sign-in-broker.ts";

// The Microsoft approval link, on the relay host: one address Grasp's
// staff send to a company's IT admin before its onboarding, which leads
// them through Microsoft's admin consent for each of Grasp's four apps.
// The admin has no Grasp account, so nothing here asks who they are, and
// nothing is stored or told to a deployment or the admin: the pass rides
// in `state`.
//
// How it could fail, and what holds it:
// - An open redirect: every address it sends a browser to is Microsoft's
//   consent endpoint on `microsoftOrigin`, with the router's own callback
//   as redirect URI. Only the tenant and the state in it vary.
// - A forged, changed or borrowed `state`: it is signed with a random
//   secret only this browser's cookie holds (`__Host-`, HttpOnly), so one
//   made up, changed, or taken from another browser's pass goes nowhere.
//   A replay in the same browser shows that step again, and no more. The
//   browser's own user could sign a state, and would change only what
//   their own screen says; its tenant is checked again all the same.
// - A tenant that breaks out of the address or the page: only a domain or
//   a tenant id passes (`tenantSchema`), neither of which holds a
//   character that means anything in a path or in HTML, and every address
//   is escaped in the page.
// - An admin tricked into starting: no other site frames the page, and
//   a link to it, or straight to Microsoft, gains its sender nothing but
//   a company that allows Grasp's own apps: only the four ids of this
//   Worker's config are ever asked for, and Microsoft shows the admin
//   what each may do.
// - Words an attacker puts in Microsoft's answer: `error`,
//   `error_description` and `tenant` are never shown, logged or believed.
// - A forged "all approved" page: it changes nothing anywhere, and says
//   only that Microsoft reported four approvals. The router can't check a
//   tenant without the apps' secrets, which it must not have.
// - Bots, link previews and indexing: nothing is fetched or stored, the
//   pages ask not to be indexed, and they count against the sign-in
//   limit of the caller's address (src/index.ts).

/** Grasp's apps at Microsoft, in the order the admin approves them. */
export const approvalApps = [
  "signIn",
  "suite",
  "directory",
  "documents",
] as const;
export type ApprovalApp = (typeof approvalApps)[number];

/** Where staff send the admin: `?tenant=` names the company's tenant, when they know it. */
export const approvalPath = "/microsoft/approve";

/** Where the page's button leads: starts a pass. */
const startPath = `${approvalPath}/start`;

/** Where Microsoft sends the admin back, registered with each of the four apps. */
const callbackPath = `${approvalPath}/callback`;

const approvalPaths: ReadonlySet<string> = new Set([
  approvalPath,
  startPath,
  callbackPath,
]);

/** Whether `url` is one of the approval link's. */
export const isApprovalPath = (url: URL): boolean =>
  approvalPaths.has(url.pathname);

/** The apps' ids, as the Worker's config has them: empty until someone fills one in. */
const appIdsSchema = z.object({
  signIn: z.guid(),
  suite: z.guid(),
  directory: z.guid(),
  documents: z.guid(),
});
type AppIds = z.infer<typeof appIdsSchema>;

/** A tenant as Microsoft's address names one: a domain of it, or its id. */
const tenantSchema = z.union([accountDomainSchema, z.guid()]);

/** Microsoft's name for the tenant of whoever signs in, when the link names none. */
const anyTenant = "organizations";

/** A pass through the apps, as `state` carries it. */
const passSchema = z.object({
  tenant: z.union([z.literal(anyTenant), tenantSchema]),
  /** The app the admin is at Microsoft for. */
  asked: z.enum(approvalApps),
  approved: z.array(z.enum(approvalApps)),
  refused: z.array(z.enum(approvalApps)),
});
type Pass = z.infer<typeof passSchema>;

/** The cookie that holds the secret a browser's pass is signed with: one pass per browser. */
const passCookieName = "__Host-microsoft-approval";

/** How long a pass may take: a day, so an admin can stop to ask someone. */
const passLifetimeS = 24 * 60 * 60;

/** 32 random bytes, as base64url. */
const passSecretPattern = /^[A-Za-z0-9_-]{43}$/u;

const passSecretOf = (request: Request): string | undefined => {
  const value = cookieOf(request, passCookieName);
  return value !== undefined && passSecretPattern.test(value)
    ? value
    : undefined;
};

const htmlEscapes: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** `text`, safe in HTML text and in a quoted attribute. */
const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>"']/gu, (char) => htmlEscapes[char] ?? char);

/** System colours, so the page follows the browser's light or dark scheme. */
const style = `
:root { color-scheme: light dark; }
body { font: 1rem/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 36rem; padding: 2rem 1rem; }
h1 { font-size: 1.5rem; line-height: 1.25; }
ol { padding-left: 1.5rem; }
li { margin: 0.75rem 0; }
li span { display: block; }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.5rem; }
nav a { border: 1px solid; border-radius: 0.5rem; color: CanvasText; padding: 0.5rem 1rem; text-decoration: none; }
nav a:first-child { background: CanvasText; color: Canvas; }
`;

interface Page {
  status: number;
  title: string;
  /** Paragraphs above the list of apps. */
  lines: readonly string[];
  /** What stands under each app's name, when the page lists them. */
  apps?: (app: ApprovalApp) => string;
  /** Paragraphs below the list. */
  after?: readonly string[];
  /** The first is the one to take. */
  links?: readonly { label: string; href: string }[];
}

/** `page` as its answer: everything in it escaped, and no script, frame or outside file. */
const pageAnswer = (url: URL, language: Language, page: Page): Response => {
  const { status, title, lines, apps, after = [], links = [] } = page;
  const { appNames } = approvalWords[language];
  const paragraphs = (texts: readonly string[]): string =>
    texts.map((text) => `<p>${escapeHtml(text)}</p>`).join("");
  const list =
    apps === undefined
      ? ""
      : `<ol>${approvalApps
          .map(
            (app) =>
              `<li><strong>${escapeHtml(appNames[app])}</strong><span>${escapeHtml(apps(app))}</span></li>`
          )
          .join("")}</ol>`;
  const nav =
    links.length === 0
      ? ""
      : `<nav>${links
          .map(
            ({ label, href }) =>
              `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`
          )
          .join("")}</nav>`;
  const nonce = crypto.randomUUID();
  const headers = relayHeaders(url);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("x-robots-tag", "noindex");
  headers.set(
    "content-security-policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'`
  );
  return new Response(
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style nonce="${nonce}">${style}</style><main><h1>${escapeHtml(title)}</h1>${paragraphs(lines)}${list}${paragraphs(after)}${nav}</main></html>`,
    { status, headers }
  );
};

/** The tenant the link names, `anyTenant` when it names none, undefined when it isn't one. */
const tenantOf = (url: URL): string | undefined => {
  const values = url.searchParams.getAll("tenant");
  if (values.length === 0) {
    return anyTenant;
  }
  return values.length === 1
    ? tenantSchema.safeParse(values[0]).data
    : undefined;
};

/**
 * Microsoft's admin consent for the app `pass` asks for, coming back to
 * the router. The v1 endpoint, which asks for every permission the app's
 * registration lists and takes no scopes of ours.
 */
const consentAddress = async (
  stage: Stage,
  ids: AppIds,
  secret: string,
  pass: Pass
): Promise<string> => {
  const target = new URL(`${microsoftOrigin}/${pass.tenant}/adminconsent`);
  target.searchParams.set("client_id", ids[pass.asked]);
  target.searchParams.set(
    "redirect_uri",
    `${oauthRelayOrigin(stage)}${callbackPath}`
  );
  target.searchParams.set(
    "state",
    await new SignJWT({ ...pass })
      .setProtectedHeader({ alg: "HS256" })
      .sign(fromBase64Url(secret))
  );
  return target.href;
};

/** The pass `url` brings back, when `secret` signed it. */
const returnedPass = async (
  url: URL,
  secret: string
): Promise<Pass | undefined> => {
  const states = url.searchParams.getAll("state");
  const [state] = states;
  if (states.length !== 1 || state === undefined) {
    return undefined;
  }
  try {
    const { payload } = await jwtVerify(state, fromBase64Url(secret), {
      algorithms: ["HS256"],
    });
    return passSchema.safeParse(payload).data;
  } catch {
    return undefined;
  }
};

const redirectTo = (url: URL, location: string): Response => {
  const headers = relayHeaders(url);
  headers.set("location", location);
  return new Response(null, { status: 302, headers });
};

/** The page staff's link opens: what is about to happen, and the button that starts. */
const startPage = (url: URL, language: Language): Response => {
  const words = approvalWords[language];
  return pageAnswer(url, language, {
    status: 200,
    title: words.start.title,
    lines: words.start.lines,
    apps: (app) => words.purposes[app],
    after: words.start.after,
    links: [{ label: words.start.button, href: `${startPath}${url.search}` }],
  });
};

/** Starts a pass in this browser, in place of any before, at the first app. */
const start = async (
  url: URL,
  stage: Stage,
  ids: AppIds,
  tenant: string
): Promise<Response> => {
  const secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const [asked] = approvalApps;
  const answer = redirectTo(
    url,
    await consentAddress(stage, ids, secret, {
      tenant,
      asked,
      approved: [],
      refused: [],
    })
  );
  answer.headers.append(
    "set-cookie",
    `${passCookieName}=${secret}; Max-Age=${passLifetimeS}; Path=/; Secure; HttpOnly; SameSite=Lax`
  );
  return answer;
};

/**
 * Whether Microsoft's answer is an approval: it says so, and names no
 * error, which it may send beside `admin_consent=True`.
 */
const isApproval = ({ searchParams }: URL): boolean =>
  searchParams.get("admin_consent")?.toLowerCase() === "true" &&
  !searchParams.has("error");

/**
 * Microsoft's return: on to the next app after an approval, the last page
 * once all four are approved, and otherwise a page about the app that
 * isn't, to try again or leave for later.
 */
const returnFromMicrosoft = async (
  request: Request,
  url: URL,
  stage: Stage,
  ids: AppIds,
  language: Language
): Promise<Response> => {
  const words = approvalWords[language];
  const secret = passSecretOf(request);
  const pass =
    secret === undefined ? undefined : await returnedPass(url, secret);
  if (secret === undefined || pass === undefined) {
    log.info("router.approval_refused", { reason: "no_pass" });
    return pageAnswer(url, language, { status: 400, ...words.invalid });
  }
  const { tenant, asked } = pass;
  const isApproved = isApproval(url);
  log.info("router.approval_returned", {
    app: asked,
    outcome: isApproved ? "approved" : "refused",
  });
  const others = (apps: readonly ApprovalApp[]): ApprovalApp[] =>
    apps.filter((app) => app !== asked);
  const approved = isApproved
    ? [...others(pass.approved), asked]
    : others(pass.approved);
  const refused = isApproved
    ? others(pass.refused)
    : [...others(pass.refused), asked];
  const addressOf = async (app: ApprovalApp): Promise<string> =>
    await consentAddress(stage, ids, secret, {
      tenant,
      asked: app,
      approved,
      refused,
    });
  const unasked = approvalApps.find(
    (app) => !approved.includes(app) && !refused.includes(app)
  );
  if (isApproved && unasked !== undefined) {
    return redirectTo(url, await addressOf(unasked));
  }
  const statusOf = (app: ApprovalApp): string => {
    if (approved.includes(app)) {
      return words.status.approved;
    }
    return refused.includes(app) ? words.status.refused : words.status.open;
  };
  // The app just refused, or, with every app asked for, the first left.
  const current = isApproved ? refused[0] : asked;
  if (current === undefined) {
    return pageAnswer(url, language, {
      status: 200,
      title: words.done.title,
      lines: words.done.lines,
      apps: statusOf,
    });
  }
  const next = unasked ?? refused.find((app) => app !== current);
  return pageAnswer(url, language, {
    status: 200,
    title: words.refused.title(words.appNames[current]),
    lines: [
      words.refused.why,
      ...(next === undefined ? [] : [words.refused.choice]),
    ],
    apps: statusOf,
    links: [
      { label: words.refused.retry, href: await addressOf(current) },
      ...(next === undefined
        ? []
        : [{ label: words.refused.next, href: await addressOf(next) }]),
    ],
  });
};

/** Answers a GET to one of the approval link's addresses (`isApprovalPath`). */
export const answerApproval = async (
  request: Request,
  url: URL,
  stage: Stage,
  configuredIds: Readonly<Record<ApprovalApp, string>>
): Promise<Response> => {
  const language = languageOf(request.headers.get("accept-language") ?? "");
  const words = approvalWords[language];
  const ids = appIdsSchema.safeParse(configuredIds).data;
  if (ids === undefined) {
    log.warn("router.approval_unconfigured", {});
    return pageAnswer(url, language, { status: 503, ...words.unconfigured });
  }
  if (url.pathname === callbackPath) {
    return await returnFromMicrosoft(request, url, stage, ids, language);
  }
  const tenant = tenantOf(url);
  if (tenant === undefined) {
    return pageAnswer(url, language, { status: 400, ...words.badTenant });
  }
  return url.pathname === startPath
    ? await start(url, stage, ids, tenant)
    : startPage(url, language);
};
