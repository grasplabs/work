import type { AppAddressKind } from "@grasp-os/shared/app-addresses";
import {
  fromBase64Url,
  sha256Hex,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  pageEnterPath,
  pageEnteredPath,
  pageFrameForgotten,
  pageKitPath,
  pageModulePath,
  pageOpenPath,
  pageSignedOutPath,
} from "@grasp-os/shared/pages";
import type { PageFrameOpen } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { parseCookies } from "better-auth/cookies";
import { and, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { decidedFunctionRoles, functionRoleReads } from "./app-access.ts";
import { appAddress, appAtHost } from "./app-addresses.ts";
import { signInConfig } from "./auth/config.ts";
import { memberFrom, memberReads } from "./auth/identity.ts";
import { guestNow } from "./auth/membership-sql.ts";
import { apps, sessions } from "./db/core/schema.ts";
import { derivedHmacKey } from "./derived-keys.ts";
import {
  bindFrameKey,
  dropFrameKey,
  frameSecret,
  keepFrameCodes,
  keepFrameSeal,
  takeFrameKey,
  takeFrameOpen,
} from "./frame-codes.ts";
import {
  forgetDocument,
  kitFileResponse,
  pageFrameResponse,
  pageModuleResponse,
} from "./page-frame.ts";
import { boundedText, jsonOf } from "./request-body.ts";
import { inertAppPolicy } from "./security-headers.ts";

// What core answers on an App's own address (app-addresses.ts): the
// document a frame of the App runs in, its modules and the kit's files.
// Each App's address is an origin of its own, apart from Grasp's and every
// other App's, so what one App keeps in the browser no other reaches.
//
// Who is calling. The page (Grasp's own address, the person signed in
// there) opens a build of the App over its connection, with every check
// an open makes, and core hands it the App's address, a one-time code and
// a one-time key for it (`openFrame`): 96 random bits each, kept by their
// hash in core's database for a minute (frame-codes.ts), bound to the
// person, their Grasp session, the App's host and the build. The key
// enters only for the document its own open served, with a value that
// open handed that document's start-up script alone. The frame loads
// `/_grasp/open?code=…`, the only way to a document; core takes the code
// (once) and answers the build's document, which sets nothing and wipes
// nothing. The document then waits for the page's start, a message only
// Grasp's page sends it (the page posts to the App's exact origin, and the
// bootstrap takes it only from its parent, from Grasp's origin, for its
// own load), which carries the key; the bootstrap posts the key to
// `/_grasp/enter`, its own address's, and core takes the key (once),
// checks the person as an open does, has the browser clear the address's
// storage, and answers a seal. The bootstrap forgets what the address
// kept itself as well, and only then posts the seal to `/_grasp/entered`,
// where core sets the cookie, `__Host-grasp-app`: host-only, `Secure`,
// `HttpOnly`, `SameSite=None` and `Partitioned`, so browsers that block
// third-party cookies keep it for this App's address under Grasp's site
// alone, and no script reads it. The cookie is so proof that the address
// forgot what it kept before: a frame closed on the way sets none, and the
// next open forgets again. Then the frame runs the App. Where the open
// already carries the cookie of the session its code is for, the
// document says so (`entered`) and the frame doesn't enter again; it
// forgets only what its own tab kept (`sessionStorage`), which an entry
// in another tab never reached, unless the tab holds this session's mark
// at this address (`tabMarkOf`), kept as the tab last forgot.
//
// The cookie names the person and the session, under core's MAC over
// those and the host, and has no time of its own: every request it
// carries is checked again as an open is (`mayUse`): the session still
// signed in, its person still a member (or a guest, on a published
// address), the App neither archived nor removed, and their role in it
// still a user's on its published address or a builder's on its draft's.
// So it holds exactly as long as the session and the role, and signing
// out of Grasp ends it on every App's address at once.
//
// The ways in, and what closes each:
//
// - A code or key seen twice, or late: taken as it is used, a minute at
//   most, only on its own host, only for its own session, whose person
//   must still be let in (`mayUse`).
// - Another App's frame opening this address with someone's code (a
//   colluding member's, to plant their cookie here and have the address
//   forget what it kept): it gets the document, which sets and wipes
//   nothing, and never the page's start, which goes to its own App's
//   address: nothing enters. This holds whatever site the browser counts
//   the two addresses of, on every install.
// - A key without the page: only the address's own script posts it
//   (`Sec-Fetch-Site: same-origin`), and only the page's start hands it
//   over, in a message no other window can read.
// - Another App's frame sending this address's frame to its page that
//   forgets, to wipe it under a person still signed in: that page forgets
//   only once the session its cookie names has ended.
// - A person unshared, demoted, or the App archived or removed, with a
//   cookie from before: refused at the next request (`mayUse`); a removed
//   App has no address at all (app-removal.ts).
// - Another App's frame, or a page of another site, asking this address:
//   every request but a document's must be the address's own
//   (`Sec-Fetch-Site: same-origin`); a document only through a code,
//   and only as a frame (`Sec-Fetch-Dest: iframe`), whose policy lets
//   only Grasp's own address frame it.
// - This address opened in a tab: sent to the App in Grasp
//   (`topLevelAnswer`), where the person signs in if they must; nothing
//   of the App runs outside Grasp's frame.
// - A frame of this App asking for another App's module: core serves a
//   module only to its own App's address (page-frame.ts
//   `pageModuleResponse`).
// - A worker that would keep serving its own code after the App changed:
//   no script is answered to a service worker's request.
// - Script setting a cookie for the whole domain the Apps share: the
//   frame's bootstrap locks `document.cookie` (page-frame.ts), and core
//   writes only this host's.

/** What a frame's one-time code opens, kept in the App's object (app.ts). */
export interface FrameGrant {
  userId: string;
  sessionId: string;
  /** The App's host it opens on. */
  host: string;
  /** What the build is staged under (page-frame.ts). */
  frame: string;
  /** What the page knows the build by. */
  artifact: string;
  /** Whether the frame takes the draft's updates. */
  updates: boolean;
  /** Until when it opens (ms since the epoch). */
  until: number;
}

/** How long a frame's code may wait to be used: the page loads it at once. */
const codeMs = 60_000;

/** The cookie a frame's code turns into, on its App's address alone. */
const cookieName = "__Host-grasp-app";

/** What the cookie's MAC key is for: no other MAC of core's passes for one. */
const cookiePurpose = "grasp-os app address cookie";

const encoder = new TextEncoder();

/** What a tab's mark's MAC key is for (`tabMarkOf`). */
const tabMarkPurpose = "grasp-os app address tab mark";

/**
 * The mark of `session` at the App's address `host`: what a frame's
 * start-up script keeps in its tab's `sessionStorage` once that tab forgot
 * what it kept there for anyone else (page-frame.ts). A MAC of core's
 * over the host, the person and the session: the same for each open of
 * theirs there, another for anyone else's, and nothing any code at the
 * address can make, or learn anything of the session from.
 */
const tabMarkOf = async (
  env: Env,
  host: string,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">
): Promise<string> => {
  const key = await derivedHmacKey(env, tabMarkPurpose, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(canonicalJson([host, userId, sessionId]))
  );
  return toBase64Url(new Uint8Array(mac));
};

/** Whose `session` a frame on `host` runs for, signed (`cookieName`'s value). */
const cookieValue = async (
  env: Env,
  host: string,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">
): Promise<string> => {
  const key = await derivedHmacKey(env, cookiePurpose, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(canonicalJson([host, userId, sessionId]))
  );
  return `${toBase64Url(encoder.encode(canonicalJson([userId, sessionId])))}.${toBase64Url(new Uint8Array(mac))}`;
};

/** What the cookie names: the person, and their session. */
const cookieNamed = z.tuple([z.string(), z.string()]);

/** The person and session `request`'s cookie names on `host`, when core signed it for that host. */
const cookieSession = async (
  env: Env,
  request: Request,
  host: string
): Promise<Pick<FrameGrant, "userId" | "sessionId"> | undefined> => {
  const value = parseCookies(request.headers.get("cookie") ?? "").get(
    cookieName
  );
  const [encoded, mac, ...rest] = (value ?? "").split(".");
  if (encoded === undefined || mac === undefined || rest.length > 0) {
    return undefined;
  }
  try {
    const named = cookieNamed.safeParse(
      JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)))
    );
    if (!named.success) {
      return undefined;
    }
    const [userId, sessionId] = named.data;
    const key = await derivedHmacKey(env, cookiePurpose, ["verify"]);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(mac),
      encoder.encode(canonicalJson([host, userId, sessionId]))
    );
    return valid ? { userId, sessionId } : undefined;
  } catch {
    return undefined;
  }
};

/** Whether `userId`'s session `sessionId` is signed in now: for the page that forgets, once it has ended. */
const sessionStands = async (
  env: Env,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">
): Promise<boolean> => {
  const [found] = await drizzle(env.DB)
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        gt(sessions.expiresAt, new Date())
      )
    );
  return found !== undefined;
};

/**
 * The reads `mayUse` decides from, for `userId`'s session `sessionId` in
 * App `app`, in one batch, so of one snapshot and one round trip: the
 * session, if signed in now; their membership (identity.ts); whether
 * they are a guest now and whether the App is removed; and what their
 * role in the App is decided from (app-access.ts).
 */
const callerReads = async (
  env: Env,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">,
  app: AppId
) => {
  const db = drizzle(env.DB);
  return await db.batch([
    db
      .select({ staff: sessions.staff, interview: sessions.interview })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.userId, userId),
          gt(sessions.expiresAt, new Date())
        )
      ),
    memberReads(env, db, userId)[0],
    db
      .select({
        removedAt: apps.removedAt,
        guest: sql<number>`${guestNow(userId)}`,
      })
      .from(apps)
      .where(eq(apps.id, app)),
    ...functionRoleReads(env, db, userId, app),
  ]);
};

/**
 * Whether `caller`'s session may still use App `app` at its address (its
 * draft's, `draft`), as an open of it decides (pages-rpc.ts,
 * app-preview-rpc.ts), on what `callerReads` read: the session signed in
 * and its person still who it was signed in as, a member (Grasp's staff
 * while they may be here) or, at the published address alone, a guest
 * (identity.ts `sessionPerson`); the App not removed nor archived; and
 * their role in it a user's at least (app-access.ts, which also refuses
 * one it was shared with while it read what they can't), a builder's at
 * its draft's address. Checked on every request on the App's address.
 */
const mayUse = async (
  env: Env,
  caller: Pick<FrameGrant, "userId" | "sessionId">,
  { app, draft }: { app: AppId; draft: boolean }
): Promise<boolean> => {
  const [session, membership, kept, ...read] = await callerReads(
    env,
    caller,
    app
  );
  const [signedIn] = session;
  const [row] = kept;
  if (
    signedIn === undefined ||
    signedIn.interview ||
    row === undefined ||
    row.removedAt !== null
  ) {
    return false;
  }
  const member = memberFrom(caller.userId, membership, read[1]);
  let person: Pick<Identity, "userId" | "role" | "guest"> | undefined;
  if (member !== undefined) {
    person = member.staff === signedIn.staff ? member : undefined;
  } else if (row.guest === 1 && !signedIn.staff && !draft) {
    person = { userId: caller.userId, role: "user", guest: true };
  }
  if (person === undefined) {
    return false;
  }
  try {
    const roles = await decidedFunctionRoles(env, person, app, read);
    return !draft || roles.appBuilder;
  } catch (error) {
    if (isExpectedError(error)) {
      return false;
    }
    throw error;
  }
};

/**
 * How long a browser keeps the cookie: as long as browsers keep any (400
 * days), so it outlives the browser's restarts as the person's Grasp
 * session does, which, with the person's role, decides whether it holds
 * (`mayUse`).
 */
const cookieKeptS = 400 * 24 * 60 * 60;

/** The `Set-Cookie` that gives a frame on its App's address `value`, or takes it back (`maxAge` 0). */
const setCookie = (value: string, maxAge = cookieKeptS): string =>
  [
    `${cookieName}=${value}`,
    "Path=/",
    "Secure",
    "HttpOnly",
    "SameSite=None",
    "Partitioned",
    `Max-Age=${maxAge}`,
  ].join("; ");

/**
 * Where App `app`'s frame opens a build, for `by` and their session: the
 * App's address of `kind`, recorded as it is first asked for
 * (app-addresses.ts), a code that opens the build staged as `frame`,
 * which the page knows as `artifact`, taking the draft's updates
 * (`updates`) or not, and a key that enters the address for them. Called
 * by an open that has checked everything an open checks.
 */
export const openFrame = async (
  env: Env,
  by: { userId: string; sessionId: string },
  {
    app,
    kind,
    frame,
    artifact,
    updates,
  }: {
    app: AppId;
    kind: AppAddressKind;
    frame: string;
    artifact: string;
    updates: boolean;
  }
): Promise<PageFrameOpen> => {
  const address = await appAddress(env, app, kind);
  const code = frameSecret();
  const key = frameSecret();
  await keepFrameCodes(
    env,
    app,
    { code: await sha256Hex(code), key: await sha256Hex(key) },
    {
      userId: by.userId,
      sessionId: by.sessionId,
      host: address.host,
      frame,
      artifact,
      updates,
      until: Date.now() + codeMs,
    }
  );
  return { address: address.origin, code, key };
};

/** A plain refusal on an App's address: nothing runs, nothing is kept. */
const refusal = (status: 403 | 404): Response =>
  new Response(status === 404 ? "Not found" : "Not allowed", {
    status,
    headers: { "cache-control": "no-store" },
  });

/**
 * A small document of `script` alone, which only Grasp's own address may
 * frame, in an origin of none (no `allow-same-origin`): its script may
 * post to the page, and reaches nothing of the App's address, nor does
 * any frame of it reach into the document.
 */
const scriptDocument = async (
  script: string,
  ancestor: string,
  headers: Record<string, string> = {}
): Promise<Response> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(script))
  );
  const hash = `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
  return new Response(`<!doctype html><script>${script}</script>`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `sandbox allow-scripts; default-src 'none'; script-src ${hash}; frame-ancestors ${ancestor}`,
      "cache-control": "no-store",
      ...headers,
    },
  });
};

/**
 * What a tab opened at an App's address gets: sent to the App in Grasp,
 * which signs the person in if they must, as nothing of the App runs
 * outside Grasp's frame.
 */
const topLevelAnswer = (host: string, app: AppId): Response =>
  new Response(null, {
    status: 303,
    headers: { location: `${host}/apps/${app}`, "cache-control": "no-store" },
  });

/** The documents a frame opens with its code (`openResponse`): the start-up script's own, which alone may run at the address's origin. */
const frameDocuments = new WeakSet<Response>();

/**
 * The document a frame opens with its code (`pageOpenPath`): the build
 * the code was handed for, setting nothing and wiping nothing, which
 * enters the address once the page starts it (`enterResponse`), unless
 * the cookie this request carries is the code's session's already
 * (`entered`). A code that isn't this host's, was used or is past its
 * time, or whose person may no longer use the App, opens nothing; nor
 * does its key then, nor once the open was entered.
 */
const openResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft, host }: { app: AppId; draft: boolean; host: string }
): Promise<Response> => {
  const code = url.searchParams.get("code") ?? "";
  const opened =
    code === ""
      ? undefined
      : await takeFrameOpen(
          env,
          await sha256Hex(code),
          url.host,
          await cookieSession(env, request, url.host)
        );
  if (
    opened === undefined ||
    !(await mayUse(env, opened.grant, { app, draft }))
  ) {
    if (opened !== undefined) {
      await dropFrameKey(env, opened.key);
    }
    log.info("app_host.open_refused", { appId: app });
    return refusal(403);
  }
  const { grant, key, entered } = opened;
  // The key enters for this document alone: its start-up script is handed
  // the value the entry must show, which leaves it no further.
  const binding = entered ? undefined : await bindFrameKey(env, key);
  const response = await pageFrameResponse(env, {
    origin: url.origin,
    host,
    frame: grant.frame,
    artifact: grant.artifact,
    updates: grant.updates,
    draft,
    entered,
    ...(binding === undefined ? {} : { binding }),
    mark: await tabMarkOf(env, url.host, grant),
    language: url.searchParams.get("lang") ?? "",
  });
  if (!response.ok) {
    // No document: nothing enters with its key.
    await dropFrameKey(env, key);
  }
  if (response.ok) {
    // Chromium holds the document to its own origin: no request, no
    // WebRTC, no navigation elsewhere.
    response.headers.set("connection-allowlist", "(response-origin)");
    frameDocuments.add(response);
  }
  return response;
};

/** The most bytes of an enter's body read: a key's JSON is a few dozen. */
const enterBytes = 256;

/**
 * What a frame's document posts to enter its App's address: the key the
 * page handed it, and the value its own open handed its start-up script.
 */
const enterSchema = z.strictObject({
  key: z.string().max(64),
  binding: z.string().max(64),
});

/** What it posts to finish: the seal the enter answered, and the same value. */
const enteredSchema = z.strictObject({
  seal: z.string().max(64),
  binding: z.string().max(64),
});

/** The grant `request`'s body names for `use`, read no further than a little: no session has been seen yet. */
const takenGrant = async (
  env: Env,
  request: Request,
  use: "enter" | "seal"
): Promise<{ grant: FrameGrant; binding: string } | undefined> => {
  const text = await boundedText(request.body, enterBytes);
  const json = text === undefined ? undefined : jsonOf(text);
  const asked =
    use === "enter"
      ? enterSchema.safeParse(json).data
      : enteredSchema.safeParse(json).data;
  if (asked === undefined) {
    return undefined;
  }
  const secret = "key" in asked ? asked.key : asked.seal;
  const grant = await takeFrameKey(
    env,
    use,
    await sha256Hex(secret),
    asked.binding
  );
  return grant === undefined ? undefined : { grant, binding: asked.binding };
};

/**
 * Begins entering the App's address for the frame whose document posts
 * the key the page handed it (`pageEnterPath`), its own address's request
 * alone: takes the key (once), checks its person as an open does, has the
 * browser clear the address's storage (`Clear-Site-Data`, of this origin
 * alone), and answers a seal. No cookie yet: the frame forgets what the
 * address kept itself as well (WebKit clears no `localStorage` on the
 * header), and only then posts the seal (`enteredResponse`), so a frame
 * closed on the way leaves no cookie, and the next open forgets again.
 */
const enterResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft }: { app: AppId; draft: boolean }
): Promise<Response> => {
  const taken = await takenGrant(env, request, "enter");
  if (
    taken === undefined ||
    taken.grant.host !== url.host ||
    !(await mayUse(env, taken.grant, { app, draft }))
  ) {
    log.info("app_host.enter_refused", { appId: app });
    return refusal(403);
  }
  const seal = frameSecret();
  await keepFrameSeal(
    env,
    app,
    await sha256Hex(seal),
    { ...taken.grant, until: Date.now() + codeMs },
    taken.binding
  );
  return Response.json(
    { seal },
    {
      headers: {
        "clear-site-data": '"storage"',
        "cache-control": "no-store",
      },
    }
  );
};

/**
 * Finishes the entry whose seal the frame's document posts, once it
 * forgot what the address kept (`pageEnteredPath`), its own address's
 * request alone: takes the seal (once), checks its person again, and sets
 * the cookie for its session. The cookie is so proof that this address
 * forgot what it kept before this session.
 */
const enteredResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft }: { app: AppId; draft: boolean }
): Promise<Response> => {
  const taken = await takenGrant(env, request, "seal");
  const grant = taken?.grant;
  if (
    grant === undefined ||
    grant.host !== url.host ||
    !(await mayUse(env, grant, { app, draft }))
  ) {
    log.info("app_host.entered_refused", { appId: app });
    return refusal(403);
  }
  return Response.json(
    {},
    {
      headers: {
        "set-cookie": setCookie(await cookieValue(env, url.host, grant)),
        "cache-control": "no-store",
      },
    }
  );
};

/**
 * The page that forgets, at an App's address, as the person signs out
 * (`pageSignedOutPath`): only for the cookie of a session that has ended
 * (sign-out ends it first), so another App's frame sent here forgets
 * nothing of a person still signed in. Where the address holds no cookie
 * of this browser's, it held nothing of a session (its next open forgets
 * whatever is there before it enters): the page only says so. Otherwise
 * the frame's own start-up script forgets what the address kept, every
 * lock of it in place first (page-frame.ts `forgetDocument`: no other
 * script of the address's origin, which a frame beside it could reach
 * into), with the browser's own `Clear-Site-Data: "storage"`, of this
 * origin alone, as Firefox and WebKit honour it here in part at most;
 * and the address's cookie alone is expired: never the header's
 * `"cookies"`, which clears every cookie of the whole registrable domain,
 * every other App's, and on an install sharing Grasp's, Grasp's.
 */
const forgetResponse = async (
  env: Env,
  request: Request,
  url: URL,
  host: string
): Promise<Response> => {
  const session = await cookieSession(env, request, url.host);
  if (session === undefined) {
    return await scriptDocument(
      `parent.postMessage("${pageFrameForgotten}", ${JSON.stringify(host)});`,
      host
    );
  }
  if (await sessionStands(env, session)) {
    return refusal(403);
  }
  const forgetting = await forgetDocument(host);
  forgetting.headers.append("set-cookie", setCookie("", 0));
  forgetting.headers.set("clear-site-data", '"storage"');
  frameDocuments.add(forgetting);
  return forgetting;
};

/** Whether `request` is the App's address's own (`Sec-Fetch-Site: same-origin`). */
const isOwn = (request: Request): boolean =>
  request.headers.get("sec-fetch-site") === "same-origin";

/**
 * What any App's address answers, whether an App has it or not: the kit's
 * files, public and the same on every App's address, for its own frame
 * alone to ask for. Undefined for anything else.
 */
const kitAnswer = async (
  env: Env,
  request: Request,
  url: URL
): Promise<Response | undefined> => {
  if (!url.pathname.startsWith(`${pageKitPath}/`)) {
    return undefined;
  }
  return isOwn(request)
    ? ((await kitFileResponse(env, request)) ?? refusal(404))
    : refusal(403);
};

/**
 * What App `app`'s address answers `request` for `url` (`host`: Grasp's
 * own origin): a tab sent to Grasp, the document a frame opens with its
 * code, and the frame's own requests for its modules.
 */
const ownAnswer = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft, host }: { app: AppId; draft: boolean; host: string }
): Promise<Response> => {
  const dest = request.headers.get("sec-fetch-dest");
  if (dest === "document") {
    return topLevelAnswer(host, app);
  }
  if (url.pathname === pageOpenPath && dest === "iframe") {
    return request.method === "GET"
      ? await openResponse(env, request, url, { app, draft, host })
      : refusal(403);
  }
  if (url.pathname === pageEnterPath || url.pathname === pageEnteredPath) {
    if (request.method !== "POST" || !isOwn(request)) {
      return refusal(403);
    }
    return url.pathname === pageEnterPath
      ? await enterResponse(env, request, url, { app, draft })
      : await enteredResponse(env, request, url, { app, draft });
  }
  if (
    url.pathname === pageSignedOutPath &&
    dest === "iframe" &&
    request.method === "GET"
  ) {
    return await forgetResponse(env, request, url, host);
  }
  // Everything else is the frame's own: never another origin's request.
  if (!isOwn(request) || !url.pathname.startsWith(`${pageModulePath}/`)) {
    return refusal(isOwn(request) ? 404 : 403);
  }
  const session = await cookieSession(env, request, url.host);
  if (session === undefined || !(await mayUse(env, session, { app, draft }))) {
    return refusal(403);
  }
  return (await pageModuleResponse(env, { app, draft }, url)) ?? refusal(404);
};

/** Whether `policy` makes a document of an origin of none: a `sandbox` without `allow-same-origin`. */
const isOfNoOrigin = (policy: string | null): boolean =>
  policy !== null &&
  policy.split(";").some((directive) => {
    const [name, ...values] = directive.trim().split(/\s+/u);
    return name === "sandbox" && !values.includes("allow-same-origin");
  });

/**
 * `response`, as anything at an App's address is answered: a frame's own
 * document as it is, which its start-up script locks before any of the
 * App's code runs; anything else, whatever its route, made inert should
 * a frame be sent to it (`inertAppPolicy`), unless its own policy already
 * gives it an origin of none, and never sniffed into something else.
 */
const atAppAddress = (response: Response): Response => {
  if (frameDocuments.has(response)) {
    return response;
  }
  const answer = new Response(response.body, response);
  if (!isOfNoOrigin(answer.headers.get("content-security-policy"))) {
    answer.headers.set("content-security-policy", inertAppPolicy);
  }
  answer.headers.set("x-content-type-options", "nosniff");
  return answer;
};

/** What `appHostResponse` answers before it is made inert. */
const answerAt = async (
  env: Env,
  request: Request,
  url: URL
): Promise<Response> => {
  const host = signInConfig(env)?.origin;
  if (host === undefined || request.headers.has("service-worker")) {
    return refusal(403);
  }
  const answer = await kitAnswer(env, request, url);
  if (answer !== undefined) {
    return answer;
  }
  const found = await appAtHost(env, url.host);
  return found === undefined
    ? refusal(404)
    : await ownAnswer(env, request, url, {
        app: found.app,
        // A draft's preview and its card picture run the draft's builds,
        // for those who build the App alone.
        draft: found.kind !== "published",
        host,
      });
};

/**
 * Every answer on an App's address (`url`, which `isAppHost` said is
 * one), as the top of this file says: the kit's files at any of them;
 * at one an App has, the open, the entry, the
 * forgetting at sign-out, the App's modules and a tab sent to Grasp;
 * nothing else; and each of them inert but a frame's own document
 * (`atAppAddress`).
 */
export const appHostResponse = async (
  env: Env,
  request: Request,
  url: URL
): Promise<Response> => atAppAddress(await answerAt(env, request, url));
