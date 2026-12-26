/// <reference types="vite-plus/client" />
/**
 * Who a Cloudflare Access JWT says a request comes from, verified with
 * the team's keys for one of the admin's Access applications (threat
 * model R19, CO1, CO5): what the admin's gate checks every request with
 * (apps/admin's src/access.ts), and what the deployer checks every
 * forwarded token with where it reads and acts (apps/deployer's
 * src/deployer.ts). One check, so a fix to it is made once. Interview Lab also verifies
 * the pages audience at its private staff entrypoint.
 *
 * The admin has two applications, each with its own tag (`aud`): its
 * pages', on its whole hostname, and its MCP's, on `/mcp` alone, which
 * outside MCP clients sign in to through Access's Managed OAuth. Such a
 * client, a host outside Grasp, holds an opaque OAuth access token, which
 * Access turns into a JWT for the MCP's application on each request. A
 * JWT is taken only where its application is: the MCP's reaches the MCP
 * and the deployer's grid read, never a server function, a page, an act,
 * another read or a live socket.
 */
import { createLocalJWKSet, errors, jwtVerify } from "jose";
import type { JSONWebKeySet } from "jose";
import { z } from "zod";

/** The staff member a request comes from, as Access vouches for them. */
export interface Staff {
  email: string;
}

/** What the check reads from the admin's or the deployer's env. */
export interface AccessEnv {
  /** The AUD tag of the admin's pages' Access application (its hostname). */
  CF_ACCESS_AUD?: string;
  /**
   * The AUD tag of the admin's MCP's Access application (its `/mcp`),
   * whose tokens only read.
   */
  CF_ACCESS_MCP_AUD?: string;
  /** The team's URL, i.e. `https://<team>.cloudflareaccess.com`. */
  CF_ACCESS_ISS?: string;
  /**
   * Local dev only: the staff member every request to this machine comes
   * from, without Access. Read only in a development build (`vp dev`):
   * behind the build-time `import.meta.env.DEV`, so neither deployed
   * Worker holds code that reads it (CI's admin-build checks).
   */
  DEV_ACCESS_EMAIL?: string;
}

/** How long a team's keys are kept before they are fetched again. */
const keysMaxAgeMs = 10 * 60 * 1000;

/** How long a key set's fetch may take. */
const keysTimeoutMs = 5000;

/**
 * How long after a refetch for a key id the kept keys didn't have the next
 * such refetch waits: a forged JWT naming a made-up key id, sent past
 * Access, is refused at once rather than fetching the keys each time.
 */
const missCooldownMs = 30 * 1000;

/**
 * Each team's keys as last fetched, per isolate: plain data only. Never a
 * fetch in flight, a response or a remote key set holding one: those
 * belong to the request that made them, and another request awaiting them
 * fails ("Cannot perform I/O on behalf of a different request") or hangs.
 * Each request that finds no fresh keys fetches them itself.
 * `lastMissFetchAt` is when a JWT's unknown key id last made a request
 * try to fetch them again (`missCooldownMs`), recorded before that fetch
 * starts, whether it then succeeds or not; null before any.
 */
const keyCache = new Map<
  string,
  { keys: JSONWebKeySet; fetchedAt: number; lastMissFetchAt: number | null }
>();

const keySetSchema = z.object({
  keys: z.array(z.object({ kty: z.string() }).loose()),
});

/**
 * The team's keys, fetched now, in the asking request, and kept, with the
 * last miss refetch as it was recorded (`lastMissFetchAt`).
 */
const fetchKeys = async (issuer: string): Promise<JSONWebKeySet> => {
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, {
    // Only the team's own address says which keys are its own.
    redirect: "manual",
    signal: AbortSignal.timeout(keysTimeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Access keys answered ${String(response.status)}`);
  }
  const keys: JSONWebKeySet = keySetSchema.parse(await response.json());
  keyCache.set(issuer, {
    keys,
    fetchedAt: Date.now(),
    lastMissFetchAt: keyCache.get(issuer)?.lastMissFetchAt ?? null,
  });
  return keys;
};

/**
 * Verifies `token` with the team's keys: those kept while fresh, else
 * fetched; kept keys that have no key for it are fetched again once, as
 * Access rotates its keys, at most once every `missCooldownMs`: within
 * it, a JWT naming an unknown key id is refused without a fetch.
 */
const verifyAccessToken = async (
  token: string,
  issuer: string,
  audience: string[]
) => {
  const options = {
    issuer,
    audience,
    // Access signs with RS256; nothing else is accepted.
    algorithms: ["RS256"],
  };
  const kept = keyCache.get(issuer);
  if (kept === undefined || Date.now() - kept.fetchedAt >= keysMaxAgeMs) {
    return await jwtVerify(
      token,
      createLocalJWKSet(await fetchKeys(issuer)),
      options
    );
  }
  try {
    return await jwtVerify(token, createLocalJWKSet(kept.keys), options);
  } catch (error) {
    if (!(error instanceof errors.JWKSNoMatchingKey)) {
      throw error;
    }
    // Read, checked and recorded with nothing awaited in between, before
    // the fetch: concurrent misses after this one refuse at once, and a
    // fetch that fails still starts the cooldown.
    const now = Date.now();
    const current = keyCache.get(issuer) ?? kept;
    if (
      current.lastMissFetchAt !== null &&
      now - current.lastMissFetchAt < missCooldownMs
    ) {
      throw error;
    }
    keyCache.set(issuer, { ...current, lastMissFetchAt: now });
    return await jwtVerify(
      token,
      createLocalJWKSet(await fetchKeys(issuer)),
      options
    );
  }
};

/**
 * The development identity: who every request comes from in a
 * development build (`vp dev`) with its staff email set (`AccessEnv`);
 * null in a deployed build, which holds no code that reads it (CI's
 * admin-build checks).
 */
export const devStaff = (env: AccessEnv): Staff | null => {
  // A build drops this branch whole, the read of the variable with it.
  if (import.meta.env.DEV) {
    const email = env.DEV_ACCESS_EMAIL ?? "";
    if (email !== "") {
      return { email };
    }
  }
  return null;
};

/**
 * The admin's Access applications: `pages`, on its whole hostname, for
 * staff's browsers, and `mcp`, on its `/mcp` alone, for outside MCP
 * clients, whose tokens only read.
 */
export type AccessApplication = "pages" | "mcp";

/**
 * The AUD tag of `application`, or "" when its stage names none. An MCP
 * tag that is the pages' one names none: the two applications' tokens
 * would then be one, and an MCP client's could act.
 */
const audienceOf = (env: AccessEnv, application: AccessApplication): string => {
  const pages = env.CF_ACCESS_AUD ?? "";
  if (application === "pages") {
    return pages;
  }
  const mcp = env.CF_ACCESS_MCP_AUD ?? "";
  return mcp === pages ? "" : mcp;
};

/**
 * The staff member Access JWT `token` names, verified here, wherever it
 * was forwarded from: the admin gate's own request (`withAccess`), or a
 * read or act of the deployer's. It must be for one of `applications`.
 * The development identity, in a development build, whatever the token.
 * Null when there is no JWT, it doesn't verify (signature, `aud`, `iss`,
 * expiry), it is for another application or one whose tag the stage
 * doesn't name, or it names no person (a service token has no email).
 */
export const staffOfToken = async (
  token: string,
  env: AccessEnv,
  applications: readonly AccessApplication[]
): Promise<Staff | null> => {
  const dev = devStaff(env);
  if (dev !== null) {
    return dev;
  }
  const audiences = applications
    .map((application) => audienceOf(env, application))
    .filter((audience) => audience !== "");
  const issuer = env.CF_ACCESS_ISS ?? "";
  if (token === "" || audiences.length === 0 || issuer === "") {
    return null;
  }
  try {
    const { payload } = await verifyAccessToken(token, issuer, audiences);
    if (typeof payload.email !== "string" || payload.email === "") {
      return null;
    }
    return { email: payload.email };
  } catch {
    return null;
  }
};
