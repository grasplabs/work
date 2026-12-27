import type { AppAddressKind } from "@grasp-os/shared/app-addresses";
import {
  appFilesPath,
  fileLimits,
  fileSavePart,
} from "@grasp-os/shared/app-file-limits";
import { appErrors } from "@grasp-os/shared/apps";
import {
  fromBase64Url,
  sha256Hex,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import {
  authErrors,
  isExpectedError,
  requestErrors,
} from "@grasp-os/shared/errors";
import { sha256Schema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  appFunctionPath,
  pageBuildHeader,
  pageLiveProtocol,
  pageEnterPath,
  pageEnteredPath,
  pageFrameForgotten,
  pageKitPath,
  pageModulePath,
  pageLivePath,
  pageErrors,
  pageOpenPath,
  pageProblemsPath,
  pageRenewPath,
  pageSignedOutPath,
  rateLimited,
  streamCallActions,
} from "@grasp-os/shared/pages";
import type { PageFrameOpen, StreamCallAction } from "@grasp-os/shared/pages";
import { boundedText, jsonOf } from "@grasp-os/shared/request-body";
import type { Identity } from "@grasp-os/shared/rpc";
import { parseCookies } from "better-auth/cookies";
import { and, eq, gt, sql } from "drizzle-orm";
import type { BatchResponse } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { signInConfig } from "../../auth/config.ts";
import { memberFrom, memberReads, sessionPerson } from "../../auth/identity.ts";
import { guestNow } from "../../auth/membership-sql.ts";
import { apps, sessions, users } from "../../db/core/schema.ts";
import { errorResponse } from "../../http/errors.ts";
import {
  inertAppPolicy,
  savedFilePolicy,
} from "../../http/security-headers.ts";
import { derivedHmacKey } from "../../platform/derived-keys.ts";
import { appObject } from "../../platform/durable-objects.ts";
import { RecentChecks } from "../../platform/recent-checks.ts";
import { decidedFunctionRoles, functionRoleReads } from "../access.ts";
import { fileStatusOf, fileStatusRead } from "../versions/release-in-force.ts";
import type { FileStatus, ServedFrom } from "../versions/release-in-force.ts";
import { sealedPages } from "../versions/releases.ts";
import { appAddress, appAtHost } from "./addresses.ts";
import type { FrameBuild, FrameRun } from "./delivery.ts";
import {
  bindFrameKey,
  dropFrameKey,
  frameSecret,
  keepFrameCodes,
  keepFrameRenewal,
  keepFrameSeal,
  takeFrameKey,
  takeFrameOpen,
  takeFrameRenewal,
} from "./frame-codes.ts";
import {
  forgetDocument,
  kitFileResponse,
  pageFrameResponse,
  publishedFrameResponse,
  pageModuleResponse,
} from "./frame.ts";
import type { FrameDocument, ModuleGate } from "./frame.ts";

// What core answers on an App's own address (addresses.ts): the
// document a frame of the App runs in, its modules and the kit's files,
// and everything the frame asks of its App: its calls and live queries
// over its socket (`pageLivePath`, frame-rpc.ts), its streams, files
// and problems. Grasp's page only opens the frame, follows the App's
// versions, and answers what must never be the frame's to answer: a
// decision's confirmation, a link out, a renewal's key.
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
// out of Grasp ends it on every App's address at once. A socket checks
// again as a connection to Grasp does (src/rpc.ts `connectionAuthority`):
// before each call, on a session's sign-out or revocation as it is told,
// and once its session expires; each call then checks the App's release
// as an open does (delivery.ts). Once the session is gone the frame
// is told so (a socket's close code, a request's `auth.unauthenticated`),
// asks its page for a renewal's key (`renewalFor`), which the page's own
// connection hands only for the person it is signed in as, and renews
// its cookie with it (`renewResponse`) without forgetting anything.
//
// Which build is calling. The document core served for an open is handed
// core's mark of the build it runs (`frameMarkOf`): a MAC with the
// cookie's key over the host, the build and its version. The runtime
// sends it with its socket and each request. On a published address only
// a release's mark counts, on a draft's only a draft's. No mark is code
// core didn't serve: it reaches nothing (delivery.ts). The mark is a
// label, not a secret: the App's code can read it, it holds nothing of
// the person or the session, so every person of the App gets the same mark for
// one version, and code of an older or newer version at the same address can
// present another version's. It names a build; it is no defence between
// versions. What stops a revoked version is Grasp's page, which empties its
// frame (the frontend's page-host.ts). Each call is still the cookie's
// person's, on the App, checked as the named build's.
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
//   App has no address at all (apps/removal.ts), which its modules may
//   find for up to `moduleCheckMs` more (`appAsked`).
// - Another App's frame, or a page of another site, asking this address:
//   every request but a document's and a saved file's must be the
//   address's own (`Sec-Fetch-Site: same-origin`); a document only
//   through a code, and only as a frame (`Sec-Fetch-Dest: iframe`), whose
//   policy lets only Grasp's own address frame it; a saved file only
//   through an address core signed for the person a cookie of a session
//   signed in now names, within 30 s (`saveResponse`).
// - The App's frame saving a file nobody asked for: its sandbox lets it
//   download nothing; Grasp's page saves, on the person's click in the
//   frame, through a hidden frame of its own (`saveResponse`).
// - This address opened in a tab: sent to the App in Grasp
//   (`topLevelAnswer`), where the person signs in if they must; nothing
//   of the App runs outside Grasp's frame.
// - A frame of this App asking for another App's module, calling another
//   App's function or reading its files: its address answers only for its
//   own App, whatever the request names (`appAtHost`).
// - A page of another site opening a socket to this address with its
//   cookie: a socket is only for an upgrade the address's own document
//   asked for (`Origin`, `liveResponse`).
// - A draft's address reaching the published App's data, or the reverse:
//   each address takes only its own kind of mark, and a draft's frame's
//   calls run on the draft (apps/drafts/runs.ts), a release's on its release.
// - A mark from another address, or made up: its MAC is over the host,
//   and only core makes one.
// - A worker that would keep serving its own code after the App changed:
//   no script is answered to a service worker's request.
// - Script setting a cookie for the whole domain the Apps share: the
//   frame's bootstrap locks `document.cookie` (frame/bootstrap.ts), and core
//   writes only this host's.

/** What a frame's one-time code opens, kept in core's database (frame-codes.ts). */
export interface FrameGrant {
  userId: string;
  sessionId: string;
  /** The App's host it opens on. */
  host: string;
  /** What the build is staged under (frame.ts). */
  frame: string;
  /** What the page knows the build by. */
  artifact: string;
  /** Whether the frame takes the draft's updates. */
  updates: boolean;
  /**
   * What the build's calls run on (delivery.ts), which its document
   * is handed core's mark of (`frameMarkOf`); none for a build that calls
   * nothing (a read-only preview, a card picture).
   */
  run: FrameRun | null;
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

/** What a save's address's MAC key is for (`saveAddressOf`). */
const savePurpose = "grasp-os app address save";

/** What a tab's mark's MAC key is for (`tabMarkOf`). */
const tabMarkPurpose = "grasp-os app address tab mark";

/**
 * Core's MAC over `parts` with the key for `purpose`, in base64url: what
 * only core makes. The cookie's key makes the cookie (an address, a
 * person and a session) and a build's mark (an address, a build and its
 * version, and a word of its own: `frameMarkOf`), so neither ever passes
 * for the other; a save's address has a key of its own (`savePurpose`).
 */
const macOf = async (
  env: Env,
  purpose: string,
  parts: readonly Json[]
): Promise<string> => {
  const key = await derivedHmacKey(env, purpose, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(canonicalJson(parts))
  );
  return toBase64Url(new Uint8Array(mac));
};

/**
 * The mark of `session` at the App's address `host`: what a frame's
 * start-up script keeps in its tab's `sessionStorage` once that tab forgot
 * what it kept there for anyone else (frame.ts). A MAC of core's
 * over the host, the person and the session: the same for each open of
 * theirs there, another for anyone else's, and nothing any code at the
 * address can make, or learn anything of the session from.
 */
const tabMarkOf = async (
  env: Env,
  host: string,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">
): Promise<string> =>
  await macOf(env, tabMarkPurpose, [host, userId, sessionId]);

/** Whether `mac` is core's over `parts` with the key for `purpose` (`macOf`). */
const macHolds = async (
  env: Env,
  purpose: string,
  mac: string,
  parts: readonly Json[]
): Promise<boolean> => {
  try {
    const key = await derivedHmacKey(env, purpose, ["verify"]);
    return await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(mac),
      encoder.encode(canonicalJson(parts))
    );
  } catch {
    return false;
  }
};

/** Whose `session` a frame on `host` runs for, signed (`cookieName`'s value). */
const cookieValue = async (
  env: Env,
  host: string,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">
): Promise<string> =>
  `${toBase64Url(encoder.encode(canonicalJson([userId, sessionId])))}.${await macOf(env, cookiePurpose, [host, userId, sessionId])}`;

/** What the cookie names: the person, and their session. */
const cookiePayload = z.tuple([z.string(), z.string()]);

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
  let named: z.infer<typeof cookiePayload> | undefined;
  try {
    named = cookiePayload.safeParse(
      JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)))
    ).data;
  } catch {
    return undefined;
  }
  if (named === undefined) {
    return undefined;
  }
  const [userId, sessionId] = named;
  return (await macHolds(env, cookiePurpose, mac, [host, userId, sessionId]))
    ? { userId, sessionId }
    : undefined;
};

/** How a mark names the App's draft, where a release's names its version. */
const draftMark = "d";

/** A version as a mark writes it: a positive integer, in decimal. */
const markedVersion = /^[1-9]\d{0,9}$/u;

/** The longest a mark is: a hash, a version or the draft, two dots and a MAC. */
const markMaxLength = 256;

/** What a mark of `run` on `host` signs (`macOf`). */
const markParts = (host: string, run: FrameRun): Json[] =>
  run.kind === "release"
    ? [host, run.build.artifact, run.build.version, "build"]
    : [host, run.artifact, draftMark, "build"];

/**
 * Core's mark of `run` at the App's address `host`: the build a frame's
 * document runs and what its calls run on, named to core with each of
 * them (`frameRunOf`). Handed only to the document core serves that build
 * in (frame.ts), whose start-up script hands it to the runtime alone
 * before any of the App's code runs. It names nobody: who calls is the
 * cookie's to say. Code that learns it learns only what it runs itself,
 * so a document of an older build of the App, or another document of the
 * same address, gains nothing from one: what it could name is a build of
 * the same App at the same address, for the same person the cookie
 * names, and every call is checked on that build's standing anyway.
 */
const frameMarkOf = async (
  env: Env,
  host: string,
  run: FrameRun
): Promise<string> => {
  const [artifact, target] =
    run.kind === "release"
      ? [run.build.artifact, String(run.build.version)]
      : [run.artifact, draftMark];
  return `${artifact}.${target}.${await macOf(env, cookiePurpose, markParts(host, run))}`;
};

/** What the mark `mark` names (`frameMarkOf`), unless core didn't make it for `host`. */
const frameRunOf = async (
  env: Env,
  host: string,
  mark: string | null
): Promise<FrameRun | undefined> => {
  if (mark === null || mark.length > markMaxLength) {
    return undefined;
  }
  const [artifact, target, mac, ...more] = mark.split(".");
  if (
    artifact === undefined ||
    target === undefined ||
    mac === undefined ||
    more.length > 0 ||
    !sha256Schema.safeParse(artifact).success
  ) {
    return undefined;
  }
  let run: FrameRun | undefined;
  if (markedVersion.test(target)) {
    run = { kind: "release", build: { artifact, version: Number(target) } };
  } else if (target === draftMark) {
    run = { kind: "draft", artifact };
  }
  return run !== undefined &&
    (await macHolds(env, cookiePurpose, mac, markParts(host, run)))
    ? run
    : undefined;
};

/** Whether `userId`'s session `sessionId` is signed in now: for the page that forgets, once it has ended. */
const isSignedIn = async (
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
 * The reads `callerAt` decides from, for `userId`'s session `sessionId` in
 * App `app`, to batch, so of one snapshot and one round trip: the
 * session and its person, if signed in now; their membership
 * (identity.ts); whether they are a guest now and whether the App is
 * removed; and what their role in the App is decided from
 * (apps/access.ts).
 */
const callerReads = (
  env: Env,
  db: DrizzleD1Database,
  { userId, sessionId }: Pick<FrameGrant, "userId" | "sessionId">,
  app: AppId
) =>
  [
    db
      .select({
        email: users.email,
        name: users.name,
        expiresAt: sessions.expiresAt,
        staff: sessions.staff,
        interview: sessions.interview,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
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
  ] as const;

/** What `callerReads` read, in its order. */
type CallerRows = BatchResponse<ReturnType<typeof callerReads>>;

/** Who calls at an App's address (`callerAt`): the person, and when their session ends. */
interface AppCaller {
  readonly person: Identity;
  readonly expiresAt: Date;
}

/** `callerAt`, decided from what `callerReads` read. */
const callerFrom = async (
  env: Env,
  caller: Pick<FrameGrant, "userId" | "sessionId">,
  { app, draft, role = true }: { app: AppId; draft: boolean; role?: boolean },
  [session, membership, appRows, ...roleRows]: CallerRows
): Promise<AppCaller | "signed-out" | "refused"> => {
  const [signedIn] = session;
  if (signedIn === undefined) {
    return "signed-out";
  }
  const [row] = appRows;
  if (row === undefined || row.removedAt !== null) {
    return "refused";
  }
  const person = sessionPerson(
    { userId: caller.userId, ...signedIn },
    memberFrom(caller.userId, membership, roleRows[1]),
    row.guest === 1 && !draft
  );
  if (person === undefined) {
    return "refused";
  }
  if (!role) {
    return { person, expiresAt: signedIn.expiresAt };
  }
  try {
    const roles = await decidedFunctionRoles(env, person, app, roleRows);
    return !draft || roles.appBuilder
      ? { person, expiresAt: signedIn.expiresAt }
      : "refused";
  } catch (error) {
    if (isExpectedError(error)) {
      return "refused";
    }
    throw error;
  }
};

/**
 * Who `caller`'s session is at App `app`'s address (its draft's,
 * `draft`), as an open of it decides (rpc.ts, apps/drafts/preview-rpc.ts),
 * on what `callerReads` read: `signed-out` once the session isn't signed
 * in (ended, expired, or never this person's); `refused` unless its person
 * is still who it was signed in as, a member (Grasp's staff while they
 * may be here) or, at the published address alone, a guest (identity.ts
 * `sessionPerson`), the App neither removed nor archived, and their role
 * in it a user's at least (apps/access.ts, which also refuses one it was
 * shared with while it read what they can't), a builder's at its draft's
 * address. Read on every request on the App's address; a connection's
 * later readings (`role: false`) leave the role to each of its calls.
 */
const callerAt = async (
  env: Env,
  caller: Pick<FrameGrant, "userId" | "sessionId">,
  at: { app: AppId; draft: boolean; role?: boolean }
): Promise<AppCaller | "signed-out" | "refused"> => {
  const db = drizzle(env.DB);
  return await callerFrom(
    env,
    caller,
    at,
    await db.batch(callerReads(env, db, caller, at.app))
  );
};

/** Whether `caller`'s session may still use App `app` at its address (`callerAt`). */
const mayUse = async (
  env: Env,
  caller: Pick<FrameGrant, "userId" | "sessionId">,
  at: { app: AppId; draft: boolean }
): Promise<boolean> => typeof (await callerAt(env, caller, at)) === "object";

/**
 * How long a browser keeps the cookie: as long as browsers keep any (400
 * days), so it outlives the browser's restarts as the person's Grasp
 * session does, which, with the person's role, decides whether it holds
 * (`mayUse`).
 */
const cookieMaxAgeS = 400 * 24 * 60 * 60;

/** The `Set-Cookie` that gives a frame on its App's address `value`, or takes it back (`maxAge` 0). */
const setCookie = (value: string, maxAge = cookieMaxAgeS): string =>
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
 * (addresses.ts), a code that opens the build staged as `frame`,
 * which the page knows as `artifact`, taking the draft's updates
 * (`updates`) or not, whose calls run on `run` (none: it calls nothing),
 * and a key that enters the address for them. Called by an open that has
 * checked everything an open checks.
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
    run,
  }: {
    app: AppId;
    kind: AppAddressKind;
    frame: string;
    artifact: string;
    updates: boolean;
    run?: FrameRun;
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
      run: run ?? null,
      until: Date.now() + codeMs,
    }
  );
  return { address: address.origin, code, key };
};

/** What each refusal of `refusal` says. */
const refusalTexts = {
  403: "Not allowed",
  404: "Not found",
  405: "Method not allowed",
  429: "Too many requests",
} as const;

/** A plain refusal on an App's address: nothing runs, nothing is kept. */
const refusal = (status: keyof typeof refusalTexts): Response =>
  new Response(refusalTexts[status], {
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
const topLevelAnswer = (graspOrigin: string, app: AppId): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: `${graspOrigin}/apps/${app}`,
      "cache-control": "no-store",
    },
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
  { app, draft, graspOrigin }: AppAt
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
  const document: FrameDocument = {
    app,
    origin: url.origin,
    host: graspOrigin,
    frame: grant.frame,
    artifact: grant.artifact,
    updates: grant.updates,
    draft,
    entered,
    ...(binding === undefined ? {} : { binding }),
    mark: await tabMarkOf(env, url.host, grant),
    ...(grant.run === null
      ? {}
      : { build: await frameMarkOf(env, url.host, grant.run) }),
    language: url.searchParams.get("lang") ?? "",
  };
  const { run } = grant;
  // A published build's document is made from its release, as its version
  // is now (apps/versions/releases.ts `sealedPages`); a preview's from its
  // staging.
  const response = draft
    ? await pageFrameResponse(env, document)
    : await publishedFrameResponse(env, document, async () => {
        const sealed =
          run?.kind === "release"
            ? await sealedPages(env, app, run.build.version)
            : undefined;
        if (sealed === undefined) {
          throw pageErrors.create("page.not_found");
        }
        return sealed;
      });
  if (!response.ok) {
    // No document: nothing enters with its key.
    await dropFrameKey(env, key);
  }
  if (response.ok) {
    // Chromium holds the document to its own origin and to `https:`
    // (`"https://*"`, a URL pattern of any host and path on its default
    // port), which the frame's policy narrows to the images and media its
    // `img-src` and `media-src` allow: `connect-src 'self'` and
    // `frame-src 'none'` still keep `fetch`, XHR, beacons, event streams
    // and frames at home, and `style-src` and `font-src` stylesheets and
    // fonts. Nothing over `http:`, `ws:` or `wss:` elsewhere, and no
    // WebRTC, which the header allows only when it says `webrtc=allow`.
    response.headers.set(
      "connection-allowlist",
      '(response-origin "https://*")'
    );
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
const takeGrant = async (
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
  const taken = await takeGrant(env, request, "enter");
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

// A module GET's checks, kept a moment in this isolate (`moduleGate`).
// A frame's open loads its build's modules all at once, each a request of
// its own: each would read who asks, and where its file stands, again,
// though nothing changed between them. So what passed is kept for
// `moduleCheckMs`, by exactly what it decided: who asks (their session,
// person, the App's host, App and address) and, apart, where a file
// stands (its App, address, graph and, for a release's, its SHA-256 and
// generation, or the page build and paths of a published build's
// asset). Invariant: a module or package file of the App, which never
// changes at its address and which the gate let this very session load
// at most `moduleCheckMs` before, may be served once more for up to that
// long after the session signed out, its role in the App went, or its
// graph or release was revoked. Nothing else: a refusal never decides an
// answer, so the next ask reads again; no other session, person, App or
// address ever finds a check another passed; and nothing but module GETs
// reads these (the open, the entry, the renewal, the socket and every call
// of the frame's still read everything each time, as `mayUse` does; the
// entry and the renewal, having just read who asks, keep that it passed,
// so the modules their frame loads at once find it). Bounded at
// `moduleChecksMax`, the oldest let go first: a busy isolate reads again,
// never keeps more.
//
// What a read costs: a frame's open asks for all its modules at once (an
// App with charts, tables and PDFs: 35 and more), each MAC-signed by core,
// before the first read of who asks is kept, and across isolates. Were
// each counted as one of the person's requests of the App's pages
// (`App.admitRequest`, a burst of `browserRequestBurst`), those past
// it would be refused as asking too much, and the App break as it opens.
// So a user not known to be refused on this host reads who asks uncounted,
// up to `callerCheckConcurrency` concurrent reads in this isolate (without
// cross-request promise coalescing in workerd, a single cold burst with a
// valid saved module URL can run up to `callerCheckConcurrency` reads
// before the first D1 refusal returns). Once a user is found refused at an
// address, that refusal is kept in its own store (`callerRefusals`) for
// `callerRefusalMs` (60 s, matching `browserRequestsPerMinute`), across
// every session cookie of that user on that host, and counted: from then
// each of their uncached asks is counted before anything is read, and one
// past their requests reads nothing. Unrecognized `/_app/*` paths
// (`admittedNotFound`) always charge up front. A file found gone letting
// go of its build's manifest counts as a request too. A published build's
// asset is named with no MAC, so uncached asset reads are bounded in
// concurrency per caller and any unserved miss charges `admitRequest` and
// gates further uncached asset reads for that caller up front for the next
// check window, while a frame's valid asset loads spend no request budget.

/** How long a module GET's check that passed stands in this isolate. */
export const moduleCheckMs = 10_000;

/**
 * How long a refused caller's upfront-throttle marker stands in this
 * isolate (matches `browserRequestsPerMinute`, never denies access by
 * itself, cleared immediately once a check passes).
 */
const callerRefusalMs = 60_000;

/** The most checks kept: about as many as a few hundred people's opens at once. */
const moduleChecksMax = 2000;

const moduleChecks = new RecentChecks(moduleChecksMax, moduleCheckMs);

/**
 * Users recently found refused at an App's address, apart from
 * `moduleChecks` so normal module traffic can't evict them and a 10 s
 * pause can't reset them.
 */
const callerRefusals = new RecentChecks(moduleChecksMax, callerRefusalMs);

/** Max concurrent uncached published-asset D1 checks per `(app, userId)` without upfront throttling. */
const assetCheckConcurrency = 6;

/**
 * Max concurrent uncounted reads of who asks per user at an address,
 * in this isolate: above the modules any frame asks for at once. Past it,
 * each is counted first, as for a user found refused.
 */
const callerCheckConcurrency = 64;

/** Uncached published-asset checks running in this isolate, by `assetProbeKey`. */
const assetInFlight = new Map<string, number>();

/** Uncounted reads of who asks running in this isolate, by `callerRefusedKeyOf`. */
const callerInFlight = new Map<string, number>();

/**
 * `work`, counted in `inFlight` under `key` while it runs (nothing for no
 * key). A count, never a promise another request awaits: workerd refuses
 * one request waiting on another's I/O.
 */
const withInFlight = async <T>(
  inFlight: Map<string, number>,
  key: string | undefined,
  work: () => Promise<T>
): Promise<T> => {
  if (key === undefined) {
    return await work();
  }
  inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
  try {
    return await work();
  } finally {
    const left = (inFlight.get(key) ?? 1) - 1;
    if (left <= 0) {
      inFlight.delete(key);
    } else {
      inFlight.set(key, left);
    }
  }
};

/** Whether `inFlight` runs `most` or more under `key` (never for no key). */
const isFull = (
  inFlight: Map<string, number>,
  key: string | undefined,
  most: number
): boolean => key !== undefined && (inFlight.get(key) ?? 0) >= most;

/** The session a frame's modules are asked for by (`moduleGate`). */
type ModuleCaller = Pick<FrameGrant, "userId" | "sessionId">;

/** Where a passed read of `caller` at App `app`'s address `host` is kept (`moduleChecks`). */
const callerKeyOf = (
  host: string,
  app: AppId,
  draft: boolean,
  caller: ModuleCaller
): string =>
  canonicalJson(["caller", host, app, draft, caller.userId, caller.sessionId]);

/**
 * Where that `userId` was found refused at App `app`'s address `host` is
 * kept (`callerRefusals`): keyed per user (not per session) so multiple
 * signed-out cookies share one refused flag and one concurrency cap; never
 * an answer, only that their next uncached asks are counted before D1.
 */
const callerRefusedKeyOf = (
  host: string,
  app: AppId,
  draft: boolean,
  userId: string
): string => canonicalJson(["caller-refused", host, app, draft, userId]);

/**
 * Keeps that `caller` was let in at App `app`'s address `host` as of
 * `now`, by a read as `mayUse`'s, for the frame's modules (`moduleGate`).
 */
const keepCallerCheck = (
  now: number,
  host: string,
  { app, draft }: { app: AppId; draft: boolean },
  caller: ModuleCaller
): void => {
  moduleChecks.passed(callerKeyOf(host, app, draft, caller), now);
  callerRefusals.delete(callerRefusedKeyOf(host, app, draft, caller.userId));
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
  const taken = await takeGrant(env, request, "seal");
  const grant = taken?.grant;
  const checkedAt = Date.now();
  if (
    grant === undefined ||
    grant.host !== url.host ||
    !(await mayUse(env, grant, { app, draft }))
  ) {
    log.info("app_host.entered_refused", { appId: app });
    return refusal(403);
  }
  // The frame loads its modules next, all at once: who asks was just read.
  keepCallerCheck(checkedAt, url.host, { app, draft }, grant);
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
 * lock of it in place first (frame.ts `forgetDocument`: no other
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
  { app, graspOrigin }: AppAt
): Promise<Response> => {
  const session = await cookieSession(env, request, url.host);
  if (session === undefined) {
    return await scriptDocument(
      `parent.postMessage("${pageFrameForgotten}", ${JSON.stringify(graspOrigin)});`,
      graspOrigin
    );
  }
  // Counted before the session is read: another App's frame sent here
  // over and over reads nothing past what the person may ask.
  if (!(await appObject(env, app).admitRequest(session.userId))) {
    return refusal(429);
  }
  if (await isSignedIn(env, session)) {
    return refusal(403);
  }
  const forgetting = await forgetDocument(graspOrigin);
  forgetting.headers.append("set-cookie", setCookie("", 0));
  forgetting.headers.set("clear-site-data", '"storage"');
  frameDocuments.add(forgetting);
  return forgetting;
};

/**
 * A key that gives `by`'s frame at `address`, one of an App's own
 * addresses, the cookie of their session now, in place of one of theirs
 * from before (`renewResponse`): `app.not_found` unless they may use the
 * App there now, `page.rate_limited` past their requests of its pages,
 * counted before who may is read. Which App has the address is read
 * first: the count is the App's. Kept a minute, once (frame-codes.ts).
 */
export const renewalFor = async (
  env: Env,
  by: Pick<FrameGrant, "userId" | "sessionId">,
  address: string
): Promise<string> => {
  const host = URL.parse(address)?.host ?? "";
  const found = host === "" ? undefined : await appAtHost(env, host);
  if (found === undefined) {
    throw appErrors.create("app.not_found");
  }
  if (!(await appObject(env, found.app).admitRequest(by.userId))) {
    throw rateLimited();
  }
  if (
    !(await mayUse(env, by, {
      app: found.app,
      draft: found.kind !== "published",
    }))
  ) {
    throw appErrors.create("app.not_found");
  }
  const key = frameSecret();
  await keepFrameRenewal(env, found.app, await sha256Hex(key), {
    ...by,
    host,
    frame: "",
    artifact: "",
    updates: false,
    run: null,
    until: Date.now() + codeMs,
  });
  return key;
};

/** What a frame's document posts to renew its cookie: the key the page handed it. */
const renewSchema = z.strictObject({ key: z.string().max(64) });

/**
 * Renews the cookie of a frame that entered for its person before, once
 * the session that cookie named ended (`pageRenewPath`): its own
 * address's request alone, with the key the page handed it
 * (`renewalFor`), taken once, for the same person the cookie it carries
 * names, who may use the App here now, counted against their requests
 * of the App's pages before the key is read. The address keeps what it
 * kept, as it kept it for that same person: nothing is wiped, so the App
 * goes on as it was. Anyone else needs the entry, which forgets first.
 */
const renewResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft }: { app: AppId; draft: boolean }
): Promise<Response> => {
  const session = await cookieSession(env, request, url.host);
  if (session === undefined) {
    return refusal(403);
  }
  if (!(await appObject(env, app).admitRequest(session.userId))) {
    return refusal(429);
  }
  const text = await boundedText(request.body, enterBytes);
  const asked = renewSchema.safeParse(
    text === undefined ? undefined : jsonOf(text)
  ).data;
  const grant =
    asked === undefined
      ? undefined
      : await takeFrameRenewal(env, await sha256Hex(asked.key), url.host);
  const checkedAt = Date.now();
  if (
    grant === undefined ||
    session.userId !== grant.userId ||
    !(await mayUse(env, grant, { app, draft }))
  ) {
    log.info("app_host.renew_refused", { appId: app });
    return refusal(403);
  }
  // As at the entry: the modules the frame asks for next find who asks read.
  keepCallerCheck(checkedAt, url.host, { app, draft }, grant);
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

/** The App's own object, which counts what each person asks of it. */
type AppObjectStub = ReturnType<typeof appObject>;

/** Counts one ask of `userId`'s of the App: whether it may go on. */
type Admit = (object: AppObjectStub, userId: string) => Promise<boolean>;

/** A request of the person's of the App's pages (`App.admitRequest`). */
const admitRequest: Admit = async (object, userId) =>
  await object.admitRequest(userId);

/**
 * `frameCaller` once the cookie named `session` at `host`: counted
 * (`admit`), then who it is and whether they may use the App here.
 */
const sessionCaller = async (
  env: Env,
  host: string,
  session: Pick<FrameGrant, "userId" | "sessionId">,
  {
    app,
    draft,
    admit,
    run,
  }: { app: AppId; draft: boolean; admit: Admit; run: FrameRun | undefined }
): Promise<FrameCaller | "signed-out" | "refused" | "rate-limited"> => {
  if (!(await admit(appObject(env, app), session.userId))) {
    return "rate-limited";
  }
  const caller = await callerAt(env, session, { app, draft });
  if (typeof caller !== "object") {
    return caller;
  }
  return {
    ...caller,
    app,
    host,
    session,
    run,
    read: async () => {
      const now = await callerAt(env, session, { app, draft, role: false });
      return typeof now === "object" ? now.person : undefined;
    },
  };
};

/**
 * Who `request`'s cookie names at App `app`'s address `url` (its draft's,
 * `draft`), with the build its mark names (`frameRunOf`): at the published
 * address only a release's (none: code core didn't serve), at a draft's
 * only the draft's (none: it calls nothing). Counted against what that
 * person may ask of the App (`admit`) before anything of theirs is read.
 * `signed-out` when there is no cookie of core's for this address, or its
 * session isn't signed in; `rate-limited` past what they may ask;
 * `refused` when its person may not use the App here (`callerAt`).
 */
const frameCaller = async (
  env: Env,
  request: Request,
  url: URL,
  {
    app,
    draft,
    mark,
    admit,
  }: {
    app: AppId;
    draft: boolean;
    mark: string | null;
    admit: Admit;
  }
): Promise<FrameCaller | "signed-out" | "refused" | "rate-limited"> => {
  const [session, run] = await Promise.all([
    cookieSession(env, request, url.host),
    frameRunOf(env, url.host, mark),
  ]);
  if (session === undefined) {
    return "signed-out";
  }
  return await sessionCaller(env, url.host, session, {
    app,
    draft,
    admit,
    run: run?.kind === (draft ? "draft" : "release") ? run : undefined,
  });
};

/** Who calls at an App's address, and on what (`frameCaller`). */
export interface FrameCaller extends AppCaller {
  readonly app: AppId;
  /** The App's host the frame asks at. */
  readonly host: string;
  /** The session the address's cookie names. */
  readonly session: Pick<FrameGrant, "userId" | "sessionId">;
  /** What the frame's calls run on, as core marked its build. */
  readonly run: FrameRun | undefined;
  /**
   * Who the cookie's session's person is now; `undefined` once it isn't
   * signed in. Their role is each call's to check.
   */
  readonly read: () => Promise<Identity | undefined>;
}

/**
 * A frame's socket to its App (`pageLivePath`, frame-rpc.ts): only
 * an upgrade its own address's document asked for (`Origin`, which every
 * browser sends with one, where `Sec-Fetch-Site` some don't), with the
 * address's cookie for someone who may use the App here now, and the
 * mark of the build its document runs. A browser sees no status of a
 * refused upgrade, so a refusal past the origin is a socket closed at
 * once with a code the runtime reads: the session gone (it renews its
 * cookie, then connects again), the App not theirs here, or, at a
 * draft's address, no draft's build.
 */
const liveResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft, requestId }: { app: AppId; draft: boolean; requestId: string }
): Promise<Response> => {
  const offered = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((protocol) => protocol.trim());
  if (
    request.method !== "GET" ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
    request.headers.get("origin") !== url.origin ||
    !offered.includes(pageLiveProtocol)
  ) {
    return refusal(403);
  }
  const [{ frameLiveResponse }, caller] = await Promise.all([
    import("./frame-rpc.ts"),
    frameCaller(env, request, url, {
      app,
      draft,
      // The mark, offered beside the socket's own subprotocol.
      mark: offered.find((protocol) => protocol !== pageLiveProtocol) ?? null,
      // Each connection is one of the person's requests of the App.
      admit: admitRequest,
    }),
  ]);
  return frameLiveResponse(env, caller, draft, requestId);
};

/**
 * A frame's own request of its App at its address, past its socket
 * (`frameRequestResponse`): a streaming action's call, a file channel's
 * request, a problem.
 */
type FrameRequest =
  | { readonly kind: "stream"; readonly action: StreamCallAction }
  | { readonly kind: "file" }
  | { readonly kind: "problem" };

/** What `pathname` asks, if it is a frame's own request (`FrameRequest`). */
const frameRequestOf = (
  pathname: string,
  method: string
): FrameRequest | undefined => {
  if (pathname === pageProblemsPath && method === "POST") {
    return { kind: "problem" };
  }
  const action = pathname.startsWith(`${appFunctionPath}/`)
    ? pathname.slice(appFunctionPath.length + 1)
    : undefined;
  if (action !== undefined && method === "POST") {
    const named = streamCallActions.find((one) => one === action);
    return named === undefined ? undefined : { kind: "stream", action: named };
  }
  return pathname.startsWith(`${appFilesPath}/`) ? { kind: "file" } : undefined;
};

/**
 * What a frame's own request (`asked`) counts against: a problem against
 * what the person's pages and the App's may report, a file's chunk
 * against its own budget, anything else as one of the person's requests
 * of the App's pages.
 */
const admitOf = async (
  asked: FrameRequest,
  url: URL,
  method: string
): Promise<Admit> => {
  if (asked.kind === "problem") {
    return async (object, userId) => await object.admitReport(userId);
  }
  if (asked.kind === "file") {
    const { isFileChunk } = await import("./file-route.ts");
    if (isFileChunk(url, method)) {
      return async (object, userId) => await object.admitChunk(userId);
    }
  }
  return admitRequest;
};

/**
 * Answers a frame's own request (`FrameRequest`) for whom its cookie
 * names, as a call over its socket is: `auth.unauthenticated` once its
 * session is gone, which the runtime renews and asks again; refused
 * unless they may use the App here now; at a draft's address, only for a
 * draft's build (a read-only preview calls nothing:
 * `app.preview_outdated`). Each then checks what its own route checks.
 */
const frameRequestResponse = async (
  env: Env,
  request: Request,
  url: URL,
  asked: FrameRequest,
  { app, draft, requestId }: { app: AppId; draft: boolean; requestId: string }
): Promise<Response> => {
  const caller = await frameCaller(env, request, url, {
    app,
    draft,
    mark: request.headers.get(pageBuildHeader),
    admit: await admitOf(asked, url, request.method),
  });
  if (caller === "signed-out") {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  if (caller === "rate-limited") {
    return errorResponse(429, rateLimited(), requestId);
  }
  if (caller === "refused") {
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  if (draft && caller.run === undefined) {
    return errorResponse(
      403,
      appErrors.create("app.preview_outdated"),
      requestId
    );
  }
  if (asked.kind === "stream") {
    const { appStreamResponse } = await import("./calls.ts");
    return await appStreamResponse(
      request,
      env,
      caller,
      asked.action,
      requestId
    );
  }
  if (asked.kind === "file") {
    const { appFileResponse } = await import("./file-route.ts");
    return await appFileResponse(request, env, caller, requestId);
  }
  const { frameProblemResponse } = await import("./frame-rpc.ts");
  return await frameProblemResponse(request, env, caller, requestId);
};

/** A file of an App's files resource, as its address names it. */
interface NamedFile {
  readonly resource: string;
  readonly file: string;
}

/**
 * What the address that saves `named` signs (`macOf`, with a key of its
 * own), so neither a cookie nor a build's mark passes for one.
 */
const saveParts = (
  host: string,
  userId: string,
  build: FrameBuild,
  { resource, file }: NamedFile,
  until: number
): Json[] => [
  host,
  userId,
  build.artifact,
  build.version,
  resource,
  file,
  until,
];

/**
 * Where Grasp's page saves `named`, a file of App `app` the person
 * `userId` may read now (rpc.ts `saveFile`), from the build the
 * page opened: the file's own address on the App's published address
 * (`saveResponse`), with the build, until when it holds
 * (`fileLimits.saveAddressMs`), and core's MAC over those, the host and
 * the person. The person, not a session: what follows it presents the
 * frame's cookie, whose session needn't be the one the page asked on (the
 * person signed in again elsewhere), so it saves for any session of
 * theirs signed in now at that address. Stored nowhere: it saves nothing without that person's
 * cookie there, and nothing after its time.
 */
export const saveAddressOf = async (
  env: Env,
  app: AppId,
  userId: string,
  build: FrameBuild,
  named: NamedFile
): Promise<string> => {
  const { origin, host } = await appAddress(env, app, "published");
  const until = Date.now() + fileLimits.saveAddressMs;
  const address = new URL(
    `${appFilesPath}/${encodeURIComponent(named.resource)}/files/${encodeURIComponent(named.file)}/${fileSavePart}`,
    origin
  );
  address.search = new URLSearchParams({
    artifact: build.artifact,
    version: String(build.version),
    until: String(until),
    mac: await macOf(
      env,
      savePurpose,
      saveParts(host, userId, build, named, until)
    ),
  }).toString();
  return address.href;
};

/** A time as a save's address writes it: ms since the epoch, in decimal. */
const savedUntil = /^[1-9]\d{0,15}$/u;

/**
 * The build the address `url` saves `named` from (`saveAddressOf`), when
 * core signed it for this host and `userId`, and its time hasn't passed.
 */
const savedBuildOf = async (
  env: Env,
  url: URL,
  userId: string,
  named: NamedFile
): Promise<FrameBuild | undefined> => {
  const artifact = url.searchParams.get("artifact") ?? "";
  const version = url.searchParams.get("version") ?? "";
  const until = url.searchParams.get("until") ?? "";
  const mac = url.searchParams.get("mac") ?? "";
  if (
    !sha256Schema.safeParse(artifact).success ||
    !markedVersion.test(version) ||
    !savedUntil.test(until) ||
    Number(until) < Date.now()
  ) {
    return undefined;
  }
  const build = { artifact, version: Number(version) };
  return (await macHolds(
    env,
    savePurpose,
    mac,
    saveParts(url.host, userId, build, named, Number(until))
  ))
    ? build
    : undefined;
};

/** Who an App's address answers, and for what. */
interface AppAt {
  app: AppId;
  draft: boolean;
  /** Grasp's own origin, which the address sends a tab to. */
  graspOrigin: string;
  requestId: string;
}

/**
 * A save refused at its address (`saveResponse`): what an address no App
 * has answers, but framed by Grasp's own address (`graspOrigin`) as the hidden
 * frame that follows it is, so the frame loads it, and the page learns
 * of the refusal with no error of a refused frame in its console.
 */
const saveRefusal = (graspOrigin: string): Response => {
  const refused = refusal(404);
  refused.headers.set("content-security-policy", savedFilePolicy(graspOrigin));
  return refused;
};

/**
 * File `named`, which Grasp's page saves (`saveAddressOf`), at the App's
 * published address alone: only for a frame's navigation from another
 * site's or this site's other origin (the page's hidden frame, which
 * `frameNavigationAnswer` checked) that is one (`Sec-Fetch-Mode:
 * navigate`), with the address's cookie of a session signed in now of
 * the person the address was signed for, within its time. The cookie is
 * read once, and it and the address's MAC are checked in memory before
 * the request is counted and anything is read or logged. The answer is
 * the file as an attachment, read as any download is
 * (file-route.ts), which only Grasp's page may frame
 * (`savedFilePolicy`: WebKit saves no attachment whose policy refuses
 * the frame's ancestors). Anything else is a refusal (`saveRefusal`), a
 * document, which the hidden frame loads: an attachment loads nothing,
 * so the page knows the save was refused (page-saves.ts).
 */
const saveResponse = async (
  env: Env,
  request: Request,
  url: URL,
  named: NamedFile,
  { app, draft, graspOrigin, requestId }: AppAt
): Promise<Response> => {
  if (draft || request.headers.get("sec-fetch-mode") !== "navigate") {
    return refusal(404);
  }
  // The cookie and the address, read in memory alone: one core didn't
  // sign is refused before anything is counted, read or logged.
  const session = await cookieSession(env, request, url.host);
  const build =
    session === undefined
      ? undefined
      : await savedBuildOf(env, url, session.userId, named);
  if (session === undefined || build === undefined) {
    return saveRefusal(graspOrigin);
  }
  const caller = await sessionCaller(env, url.host, session, {
    app,
    draft,
    admit: admitRequest,
    run: undefined,
  });
  if (typeof caller !== "object") {
    log.info("app_host.save_refused", { appId: app });
    return saveRefusal(graspOrigin);
  }
  const { appFileResponse } = await import("./file-route.ts");
  const answered = await appFileResponse(
    request,
    env,
    { ...caller, run: { kind: "release", build } },
    requestId,
    true
  );
  if (!answered.ok) {
    await answered.body?.cancel();
    return saveRefusal(graspOrigin);
  }
  const attachment = new Response(answered.body, answered);
  attachment.headers.set(
    "content-security-policy",
    savedFilePolicy(graspOrigin)
  );
  return attachment;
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

/** Where a module check of App `app`'s file served as of `from` is kept (`moduleChecks`). */
const fileCheckKeyOf = (app: AppId, draft: boolean, from: ServedFrom): string =>
  canonicalJson([
    "standing",
    app,
    draft,
    from.graph ?? null,
    from.released?.sha256 ?? null,
    from.released?.generation ?? null,
    from.released?.pages ?? null,
    from.asset?.sha256 ?? null,
    from.asset?.pages ?? null,
    from.asset?.paths ?? null,
  ]);

/** Reads caller and/or file status in one D1 batch, returning `"refused"` if the caller may not act. */
const readGateStatus = async (
  env: Env,
  caller: Pick<FrameGrant, "userId" | "sessionId">,
  at: { app: AppId; draft: boolean },
  from: ServedFrom | undefined,
  known: { caller: boolean; file: boolean }
): Promise<FileStatus | "refused"> => {
  const db = drizzle(env.DB);
  if (from === undefined || known.file) {
    const rows = await db.batch(callerReads(env, db, caller, at.app));
    return typeof (await callerFrom(env, caller, at, rows)) === "object"
      ? "served"
      : "refused";
  }
  if (known.caller) {
    return fileStatusOf(await fileStatusRead(db, at.app, from));
  }
  const [read, ...rows] = await db.batch([
    fileStatusRead(db, at.app, from),
    ...callerReads(env, db, caller, at.app),
  ]);
  if (typeof (await callerFrom(env, caller, at, rows)) !== "object") {
    return "refused";
  }
  return fileStatusOf(read);
};

/** Records passing caller/file checks, clears any caller refusal marker, and flags unserved published-asset probes. */
const recordGateChecks = (
  now: number,
  keys: {
    caller?: string;
    callerRefused?: string;
    file?: string;
    assetProbe?: string;
  },
  status: FileStatus
): boolean => {
  if (keys.caller !== undefined) {
    moduleChecks.passed(keys.caller, now);
  }
  if (keys.callerRefused !== undefined) {
    callerRefusals.delete(keys.callerRefused);
  }
  if (keys.file !== undefined && status === "served") {
    moduleChecks.passed(keys.file, now);
  }
  if (keys.assetProbe !== undefined && status !== "served") {
    moduleChecks.passed(keys.assetProbe, now);
    return true;
  }
  return false;
};

/**
 * Whether an uncached check must charge `App.admitRequest` before
 * reading D1: `admitFirst` (unrecognized `/_app/*` path), this user was
 * found refused on this host recently, its asker probed an unserved asset,
 * or either reads too many at once. `refresh` extends any held refusal or
 * probe marker when the caller is rate-limited.
 */
const upfrontAdmit = (
  callerRefusedKey: string | undefined,
  assetProbeKey: string | undefined,
  admitFirst: boolean,
  now: number
): { admitting: boolean; refresh: () => void } => {
  const refused =
    callerRefusedKey !== undefined &&
    callerRefusals.holds(callerRefusedKey, now);
  const probed =
    assetProbeKey !== undefined && moduleChecks.holds(assetProbeKey, now);
  const busy =
    isFull(callerInFlight, callerRefusedKey, callerCheckConcurrency) ||
    isFull(assetInFlight, assetProbeKey, assetCheckConcurrency);
  return {
    admitting: admitFirst || refused || probed || busy,
    refresh: () => {
      if (refused) {
        callerRefusals.passed(callerRefusedKey, now);
      }
      if (probed) {
        moduleChecks.passed(assetProbeKey, now);
      }
    },
  };
};

/**
 * Who asks for App `app`'s modules on its address `host` (its draft's,
 * `draft`), as `caller`'s session, decided with where the file asked for
 * stands (`ModuleGate`), each kept a moment once it passed
 * (`moduleChecks`): read in one batch, so one round trip at most, as
 * `callerAt` decides it and as `fileStatusRead` says. A read of who
 * asks is counted (`App.admitRequest`) only for a user found
 * refused recently, for unrecognized `/_app/*` paths (`admitFirst`), or
 * once it is found refused; each drop, and an unserved asset, always.
 */
const moduleGate = (
  env: Env,
  caller: ModuleCaller,
  { app, draft, host }: { app: AppId; draft: boolean; host: string }
): ModuleGate => {
  const admit = async (): Promise<boolean> =>
    await appObject(env, app).admitRequest(caller.userId);
  return {
    mayDrop: admit,
    ask: async (from, options) => {
      const now = Date.now();
      const callerKey = callerKeyOf(host, app, draft, caller);
      const fileKey =
        from === undefined ? undefined : fileCheckKeyOf(app, draft, from);
      const callerKnown = moduleChecks.holds(callerKey, now);
      const fileKnown =
        fileKey === undefined || moduleChecks.holds(fileKey, now);
      if (callerKnown && fileKnown) {
        return "served";
      }
      // A published build's asset is named by its SHA-256 alone, with no MAC
      // of core's. Legitimate Apps load many fonts/images on open, so uncached
      // asset hits spend no request budget up to `assetCheckConcurrency`; once
      // a caller hits an unserved asset (or exceeds the concurrency cap),
      // subsequent uncached asset checks are charged up front before D1.
      const assetProbeKey =
        from?.asset !== undefined && !fileKnown
          ? canonicalJson(["asset-probe", app, caller.userId])
          : undefined;
      // Who asks is read uncounted unless this user was found refused on
      // this host recently (`callerRefusedKeyOf`): a frame's modules, all
      // asked at once before any read of who asks is kept, spend none of
      // the person's requests of the App's pages.
      const callerRefusedKey = callerKnown
        ? undefined
        : callerRefusedKeyOf(host, app, draft, caller.userId);
      const { admitting, refresh } = upfrontAdmit(
        callerRefusedKey,
        assetProbeKey,
        options?.admitFirst === true,
        now
      );
      if (admitting && !(await admit())) {
        // Kept refused, or probing, while it goes on asking past its requests.
        refresh();
        return "limited";
      }
      const status = await withInFlight(
        callerInFlight,
        callerRefusedKey,
        async () =>
          await withInFlight(
            assetInFlight,
            assetProbeKey,
            async () =>
              await readGateStatus(env, caller, { app, draft }, from, {
                caller: callerKnown,
                file: fileKnown,
              })
          )
      );
      if (status === "refused") {
        // Counted, if it wasn't before the read: its next asks are counted
        // first, and one past its requests reads nothing.
        callerRefusals.passed(
          callerRefusedKeyOf(host, app, draft, caller.userId),
          now
        );
        return admitting || (await admit()) ? "refused" : "limited";
      }
      // Each kept from when it was read, never from a pass of the other: a
      // check kept and not read again here is not renewed, so a revocation
      // or a sign-out reaches every ask within `moduleCheckMs`, however busy.
      const missedAsset = recordGateChecks(
        now,
        {
          caller: callerKnown ? undefined : callerKey,
          callerRefused: callerRefusedKey,
          file: fileKnown ? undefined : fileKey,
          assetProbe: assetProbeKey,
        },
        status
      );
      if (missedAsset && !admitting && !(await admit())) {
        return "limited";
      }
      return status;
    },
  };
};

/**
 * One of the App's modules, for someone its cookie names who may use it
 * here (`moduleGate`): nothing is deleted or served for anyone else
 * (`pageModuleResponse`).
 */
const moduleResponse = async (
  env: Env,
  request: Request,
  url: URL,
  { app, draft }: { app: AppId; draft: boolean }
): Promise<Response> => {
  // Read only: anything else is no module's ask, and counts nothing.
  if (request.method !== "GET" && request.method !== "HEAD") {
    return refusal(405);
  }
  const session = await cookieSession(env, request, url.host);
  if (session === undefined) {
    return refusal(403);
  }
  return (
    (await pageModuleResponse(
      env,
      { app, draft },
      url,
      moduleGate(env, session, { app, draft, host: url.host })
    )) ?? refusal(404)
  );
};

/** The sites a save's navigation comes from: Grasp's page's (`Sec-Fetch-Site`), never none. */
const savingSites = new Set(["cross-site", "same-site"]);

/**
 * What App `app`'s address answers a frame's navigation (`Sec-Fetch-Dest:
 * iframe`): the document a frame opens with its code, the forgetting at
 * sign-out, and a file Grasp's page saves through its hidden frame, the
 * one navigation from another origin answered, and only at a save's own
 * address. Every other navigation from another origin (an App's frame
 * sent to another App's address) gets what an address no App has gets,
 * so whether an App is there can't be read, and the frame, loaded,
 * stops as one that left. Undefined for anything else, which is the
 * frame's own.
 */
const frameNavigationAnswer = async (
  env: Env,
  request: Request,
  url: URL,
  at: AppAt
): Promise<Response | undefined> => {
  if (request.headers.get("sec-fetch-dest") !== "iframe") {
    return undefined;
  }
  if (url.pathname === pageOpenPath) {
    return request.method === "GET"
      ? await openResponse(env, request, url, at)
      : refusal(403);
  }
  if (request.method !== "GET") {
    return undefined;
  }
  if (url.pathname === pageSignedOutPath) {
    return await forgetResponse(env, request, url, at);
  }
  if (isOwn(request)) {
    return undefined;
  }
  const { savedFileOf } = await import("./file-route.ts");
  const named = savedFileOf(url, request.method);
  return named !== undefined &&
    savingSites.has(request.headers.get("sec-fetch-site") ?? "")
    ? await saveResponse(env, request, url, named, at)
    : refusal(404);
};

/** Whether `url` is under the address an App's modules are served at. */
const isModule = (url: URL): boolean =>
  url.pathname.startsWith(`${pageModulePath}/`);

/** Whether a tab asked for `request`'s address, rather than a frame. */
const isTab = (request: Request): boolean =>
  request.headers.get("sec-fetch-dest") === "document";

/**
 * What App `app`'s address answers `request` for `url` (`graspOrigin`: Grasp's
 * own origin): a tab sent to Grasp, a frame's navigations
 * (`frameNavigationAnswer`), and the frame's own requests: its modules,
 * its socket, its streams, files and problems, and its cookie renewed.
 */
const ownAnswer = async (
  env: Env,
  request: Request,
  url: URL,
  at: AppAt
): Promise<Response> => {
  const { app, draft, graspOrigin, requestId } = at;
  if (isTab(request)) {
    return topLevelAnswer(graspOrigin, app);
  }
  const navigated = await frameNavigationAnswer(env, request, url, at);
  if (navigated !== undefined) {
    return navigated;
  }
  if (url.pathname === pageEnterPath || url.pathname === pageEnteredPath) {
    if (request.method !== "POST" || !isOwn(request)) {
      return refusal(403);
    }
    return url.pathname === pageEnterPath
      ? await enterResponse(env, request, url, { app, draft })
      : await enteredResponse(env, request, url, { app, draft });
  }
  if (url.pathname === pageLivePath) {
    return await liveResponse(env, request, url, { app, draft, requestId });
  }
  // Everything else is the frame's own: never another origin's request.
  if (!isOwn(request)) {
    return refusal(403);
  }
  if (url.pathname === pageRenewPath) {
    return request.method === "POST"
      ? await renewResponse(env, request, url, { app, draft })
      : refusal(404);
  }
  const frameRequest = frameRequestOf(url.pathname, request.method);
  if (frameRequest !== undefined) {
    return await frameRequestResponse(env, request, url, frameRequest, {
      app,
      draft,
      requestId,
    });
  }
  return isModule(url)
    ? await moduleResponse(env, request, url, { app, draft })
    : refusal(404);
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
  // A frame's socket can't be copied, and runs nothing a frame could be
  // sent to.
  if (frameDocuments.has(response) || response.webSocket !== null) {
    return response;
  }
  const answer = new Response(response.body, response);
  if (!isOfNoOrigin(answer.headers.get("content-security-policy"))) {
    answer.headers.set("content-security-policy", inertAppPolicy);
  }
  answer.headers.set("x-content-type-options", "nosniff");
  return answer;
};

/**
 * The Apps at the addresses this isolate was asked for lately, each kept
 * `moduleCheckMs`, so a frame that loads its modules looks its host up
 * once: the frame's document, asked first, leaves it for them. Only
 * modules are answered from it: whatever else is asked reads again. An
 * address is one App's for good (addresses.ts), so what is kept can
 * only be of an App removed since, whose modules are then served by their
 * own kept checks (above) or refused. A host with none is asked for again.
 */
const hostsFound = new Map<
  string,
  { found: NonNullable<Awaited<ReturnType<typeof appAtHost>>>; at: number }
>();

/**
 * The App `request` asks at `url` (`appAtHost`): for a module a frame
 * loads, as found within `moduleCheckMs`.
 */
const appAsked = async (
  env: Env,
  request: Request,
  url: URL
): ReturnType<typeof appAtHost> => {
  const { host } = url;
  const now = Date.now();
  const kept = hostsFound.get(host);
  if (
    isModule(url) &&
    !isTab(request) &&
    kept !== undefined &&
    now >= kept.at &&
    now - kept.at < moduleCheckMs
  ) {
    return kept.found;
  }
  hostsFound.delete(host);
  const found = await appAtHost(env, host);
  if (found !== undefined) {
    hostsFound.set(host, { found, at: now });
    // The oldest let go first, as `RecentChecks` does.
    for (const oldest of hostsFound.keys()) {
      if (hostsFound.size <= moduleChecksMax) {
        break;
      }
      hostsFound.delete(oldest);
    }
  }
  return found;
};

/** What `appAddressResponse` answers before it is made inert. */
const answerAt = async (
  env: Env,
  request: Request,
  url: URL,
  requestId: string
): Promise<Response> => {
  const graspOrigin = signInConfig(env)?.origin;
  if (graspOrigin === undefined || request.headers.has("service-worker")) {
    return refusal(403);
  }
  const answer = await kitAnswer(env, request, url);
  if (answer !== undefined) {
    return answer;
  }
  const found = await appAsked(env, request, url);
  return found === undefined
    ? refusal(404)
    : await ownAnswer(env, request, url, {
        app: found.app,
        // A draft's preview and its card picture run the draft's builds,
        // for those who build the App alone.
        draft: found.kind !== "published",
        graspOrigin,
        requestId,
      });
};

/**
 * Every answer on an App's address (`url`, which `isAppHost` said is
 * one), as the top of this file says: the kit's files at any of them;
 * at one an App has, the open, the entry, the forgetting at sign-out, the
 * App's modules, the frame's own requests of its App and a tab sent to
 * Grasp; nothing else; and each of them inert but a frame's own document
 * (`atAppAddress`).
 */
export const appAddressResponse = async (
  env: Env,
  request: Request,
  url: URL,
  requestId: string
): Promise<Response> =>
  atAppAddress(await answerAt(env, request, url, requestId));
