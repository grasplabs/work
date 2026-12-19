import { accountDomainSchema } from "@grasp-os/shared/directory";
import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import { microsoftOrigin } from "@grasp-os/shared/identity-providers";
import { log } from "@grasp-os/shared/log";
import { microsoftApprovalPath } from "@grasp-os/shared/microsoft-approval";
import type { Stage } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";

import { approvalPage } from "./microsoft-approval-page.ts";
import type { ApprovalStatus } from "./microsoft-approval-page.ts";
import {
  approvalApps,
  approvalWords,
  languageOf,
} from "./microsoft-approval-words.ts";
import type { ApprovalApp, Language } from "./microsoft-approval-words.ts";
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
//   It runs out a day after its pass started, however many steps came
//   since. A replay in the same browser before then shows that step
//   again, and no more. The browser's own user could sign a state, and
//   would change only what their own screen says; its tenant is checked
//   again all the same.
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
// - A return no pass of this browser's started, such as from a consent
//   link an admin built themselves, or one anyone can write: its page
//   says only, in its own words, whether Microsoft's answer reports an
//   approval, that Grasp can't tell how the other apps stand, and to open
//   the link from Grasp. It shows nothing the address carries, sets or
//   clears no cookie, sends nowhere and links nowhere.
// - Bots, link previews and indexing: nothing is fetched or stored, the
//   pages ask not to be indexed, and they count against the sign-in
//   limit of the caller's address (src/index.ts).

/** Where the page's button leads: starts a pass. */
const startPath = `${microsoftApprovalPath}/start`;

/**
 * Where Microsoft sends the admin back: one address on the stage's auth
 * host for every company, registered once with each of the four apps, as
 * Microsoft matches it exactly.
 */
const callbackPath = `${microsoftApprovalPath}/callback`;

const approvalPaths: ReadonlySet<string> = new Set([
  microsoftApprovalPath,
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

/** A pass through the apps, as `state` carries it. */
const passSchema = z.object({
  tenant: tenantSchema,
  /** The app the admin is at Microsoft for. */
  asked: z.enum(approvalApps),
  approved: z.array(z.enum(approvalApps)),
  refused: z.array(z.enum(approvalApps)),
  /** When the pass runs out, in seconds: set as it starts, and the same at every step. */
  exp: z.int(),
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

/** The tenant the link names, undefined when it names none, or no tenant. */
const tenantOf = (url: URL): string | undefined => {
  const values = url.searchParams.getAll("tenant");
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
      requiredClaims: ["exp"],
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
const startPage = (url: URL, language: Language, tenant: string): Response => {
  const words = approvalWords[language];
  return approvalPage(url, language, {
    status: 200,
    title: words.start.title,
    lines: words.start.lines,
    apps: "purposes",
    after: words.start.after,
    links: [
      {
        label: words.start.button,
        href: `${startPath}?${new URLSearchParams({ tenant }).toString()}`,
      },
    ],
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
      exp: Math.floor(Date.now() / 1000) + passLifetimeS,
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
 * A return without a pass of this browser's: what Microsoft's answer
 * reports, when it reports anything, else that the approval can't go on.
 */
const unstartedReturn = (url: URL, language: Language): Response => {
  const words = approvalWords[language];
  if (url.searchParams.has("error")) {
    log.info("router.approval_refused", {
      reason: "not_started",
      outcome: "refused",
    });
    return approvalPage(url, language, {
      status: 200,
      ...words.unstarted.refused,
    });
  }
  if (isApproval(url)) {
    log.info("router.approval_refused", {
      reason: "not_started",
      outcome: "approved",
    });
    return approvalPage(url, language, {
      status: 200,
      ...words.unstarted.approved,
    });
  }
  log.info("router.approval_refused", { reason: "no_pass" });
  return approvalPage(url, language, { status: 400, ...words.invalid });
};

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
    return unstartedReturn(url, language);
  }
  const { asked } = pass;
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
      ...pass,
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
  const statusOf = (app: ApprovalApp): ApprovalStatus => {
    if (approved.includes(app)) {
      return "approved";
    }
    return refused.includes(app) ? "refused" : "open";
  };
  // The app just refused, or, with every app asked for, the first left.
  const current = isApproved ? refused[0] : asked;
  if (current === undefined) {
    return approvalPage(url, language, {
      status: 200,
      title: words.done.title,
      lines: words.done.lines,
      apps: statusOf,
    });
  }
  const next = unasked ?? refused.find((app) => app !== current);
  return approvalPage(url, language, {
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
    return approvalPage(url, language, { status: 503, ...words.unconfigured });
  }
  if (url.pathname === callbackPath) {
    return await returnFromMicrosoft(request, url, stage, ids, language);
  }
  const tenant = tenantOf(url);
  if (tenant === undefined) {
    return approvalPage(url, language, { status: 400, ...words.incomplete });
  }
  return url.pathname === startPath
    ? await start(url, stage, ids, tenant)
    : startPage(url, language, tenant);
};
