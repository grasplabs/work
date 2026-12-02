import "@tanstack/react-start/server-only";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
/**
 * The last steps of a deploy: checking that the client's core runs the
 * version this deploy made live, as the router reaches it, then pointing
 * the client's hostname at it in the router's map.
 *
 * The check comes first, so the router never sends a client's people to a
 * core that doesn't answer: a first deploy's hostname appears only once
 * its core works.
 */
import {
  routerHostKey,
  routerHostSchema,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import type { RouterHost } from "@grasp-os/shared/router";
import { z } from "zod";

import type { CoreAddress } from "../clients/core-address.ts";
import { DeployError } from "./errors.ts";

/** The router's hostname map, as the admin uses it (the router's `HOSTS`, a KV namespace). */
export interface RouterHosts {
  get: (key: string, type: "json") => Promise<unknown>;
  put: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<void>;
}

/**
 * How long the smoke check goes on trying, how long it waits between
 * tries, and how long each may take. Core itself is reached only as its
 * `CoreAddress` says: through the dispatch namespace
 * (src/clients/core-address.ts).
 */
export interface SmokeOptions {
  /** How long it goes on trying; tests pass less. */
  windowMs?: number;
  /** The time now, in ms: `Date.now` unless a test passes its own clock. */
  now?: () => number;
  /** The wait between tries; tests pass less. */
  retryDelayMs?: number;
  /** How long one try may take, its body included; tests pass less. */
  attemptTimeoutMs?: number;
}

/**
 * How long the smoke check, and the wait for a new version's static files
 * (`assetsReady`), go on trying: well past the 72 s an earlier version of
 * staging's core went on answering after an upload landed (December
 * 2026). A try that starts just before the end may take its whole
 * `defaultAttemptTimeoutMs` after it.
 */
const defaultWindowMs = 120_000;
const defaultSmokeDelayMs = 5000;
const defaultAttemptTimeoutMs = 10_000;

/** What core's `/health` answers: the version answering (core's src/entry.ts). */
const healthSchema = z.object({ ok: z.literal(true), version: z.string() });

/**
 * The version core's `/health` at `origin` names, to a request carrying
 * `routerSecret` as the router sends it; undefined when it doesn't
 * answer, answers otherwise, or takes longer than `timeoutMs` (its body
 * included): a stalled connection ends this try, not the check.
 */
export const answeringVersion = async (
  fetchCore: typeof fetch,
  origin: string,
  routerSecret: string,
  timeoutMs: number
): Promise<string | undefined> => {
  const limit = deadline(timeoutMs);
  try {
    const answer = async () => {
      const response = await fetchCore(`${origin}/health`, {
        headers: { [routerSecretHeader]: routerSecret },
        redirect: "manual",
        signal: limit.signal,
      });
      return response.ok ? await response.json() : undefined;
    };
    const body: unknown = await Promise.race([
      answer(),
      whenAborted(limit.signal),
    ]);
    const health = healthSchema.safeParse(body);
    return health.success ? health.data.version : undefined;
  } catch {
    return undefined;
  } finally {
    limit.clear();
  }
};

/**
 * Asks `ask` until it answers something `accepts` takes, or until
 * `windowMs` from the first try has passed: each try with its own
 * deadline, `retryDelayMs` apart (a new hostname, the old version still
 * answering, or a new version's static files still on their way, can take
 * a while). What it answered and how many tries it took, or undefined
 * once the time is up.
 */
const tries = async <T>(
  ask: (timeoutMs: number) => Promise<T | undefined>,
  accepts: (answer: T) => boolean,
  {
    windowMs = defaultWindowMs,
    now = Date.now,
    retryDelayMs = defaultSmokeDelayMs,
    attemptTimeoutMs = defaultAttemptTimeoutMs,
  }: SmokeOptions
): Promise<{ answer: T; attempts: number } | undefined> => {
  const until = now() + windowMs;
  const taken = (answer: T | undefined): answer is T =>
    answer !== undefined && accepts(answer);
  let attempts = 1;
  let answer = await ask(attemptTimeoutMs);
  // oxlint-disable no-await-in-loop -- tries in turn, waiting between
  while (!taken(answer) && now() + retryDelayMs < until) {
    await scheduler.wait(retryDelayMs);
    attempts += 1;
    answer = await ask(attemptTimeoutMs);
  }
  // oxlint-enable no-await-in-loop
  return taken(answer) ? { answer, attempts } : undefined;
};

/**
 * Checks that `core` answers its health check at all, to a
 * request carrying the client's router secret: for a core whose live
 * version the admin can't read beforehand (a user Worker in a dispatch
 * namespace, whose upload is live at once and whose versions the
 * documented API doesn't list), so the version answering is the one to
 * hold the rest of the probe to, never `refuses` (the version it ran before,
 * which an isolate of it still answering names). Its version and how many
 * tries it took.
 */
export const smokeAnswering = async (
  core: CoreAddress,
  routerSecret: string,
  { refuses, ...options }: SmokeOptions & { refuses?: string } = {}
): Promise<{ version: string; attempts: number }> => {
  const answered = await tries(
    async (timeoutMs) =>
      await answeringVersion(core.fetch, core.origin, routerSecret, timeoutMs),
    (version) => version !== refuses,
    options
  );
  if (answered === undefined) {
    throw new DeployError(
      "smoke_check_failed",
      `Core at ${core.origin} didn't answer its health check`
    );
  }
  return { version: answered.answer, attempts: answered.attempts };
};

/**
 * What Cloudflare answers in place of a Worker's static files while they
 * aren't deployed yet: plain text, "Assets have not yet been deployed..."
 * (Void's platform reads it so: voidzero-dev/void, `deploy/migrations.ts`).
 */
const assetsStub = "Assets have";

/**
 * Whether core's frontend at `origin` answers `/`, to a request carrying
 * `routerSecret`, with anything but Cloudflare's stub for static files not
 * deployed yet (`assetsStub`); undefined when it doesn't answer within
 * `timeoutMs`, its body included. Only the stub counts as not ready: what
 * the page is otherwise is core's, and the probe checks the rest.
 */
const frontendServed = async (
  fetchCore: typeof fetch,
  origin: string,
  routerSecret: string,
  timeoutMs: number
): Promise<boolean | undefined> => {
  const limit = deadline(timeoutMs);
  try {
    const answer = async () => {
      const response = await fetchCore(`${origin}/`, {
        headers: { [routerSecretHeader]: routerSecret },
        redirect: "manual",
        signal: limit.signal,
      });
      const page = await response.text();
      return !page.startsWith(assetsStub);
    };
    return await Promise.race([answer(), whenAborted(limit.signal)]);
  } catch {
    return undefined;
  } finally {
    limit.clear();
  }
};

/**
 * Whether `core` serves its frontend's static files, tried as the health
 * check is (`tries`): a new version's files can reach Cloudflare's edge a
 * moment after its code does, and until then `/` answers Cloudflare's
 * stub. False once it still does when the time is up.
 */
export const assetsReady = async (
  core: CoreAddress,
  routerSecret: string,
  options: SmokeOptions = {}
): Promise<boolean> =>
  (await tries(
    async (timeoutMs) =>
      await frontendServed(core.fetch, core.origin, routerSecret, timeoutMs),
    (served) => served,
    options
  )) !== undefined;

/** The entry the map has for `key`: absent, or checked against the router's schema. */
const storedEntry = async (
  hosts: RouterHosts,
  key: string
): Promise<RouterHost | null> => {
  const stored: unknown = await hosts.get(key, "json");
  if (stored === null) {
    return null;
  }
  const parsed = routerHostSchema.safeParse(stored);
  if (!parsed.success) {
    throw new DeployError(
      "router_entry_invalid",
      `${key}'s entry in the router's map isn't one the router reads: fix it by hand`
    );
  }
  return parsed.data;
};

/**
 * The entry the router's map has for `hostname`: the client and core it
 * routes to, and the generation it derives the router secret from; null
 * when it has none.
 */
export const mappedRoute = async (
  hosts: RouterHosts,
  hostname: string
): Promise<RouterHost | null> =>
  await storedEntry(hosts, routerHostKey(hostname));

/**
 * The secrets generation the router's map has for `hostname`, which the
 * router derives the secret it sends core from; null when it has none.
 */
export const mappedGeneration = async (
  hosts: RouterHosts,
  hostname: string
): Promise<number | null> => {
  const entry = await storedEntry(hosts, routerHostKey(hostname));
  return entry?.generation ?? null;
};

/** Throws unless `current` may be replaced by `entry`. */
const checkReplaceable = (
  key: string,
  current: RouterHost | null,
  entry: RouterHost
): void => {
  if (current !== null && current.clientId !== entry.clientId) {
    throw new DeployError("hostname_taken", `${key} routes to another client`);
  }
  if (current !== null && current.generation > entry.generation) {
    throw new DeployError(
      "generation_behind",
      `${key} is at a later generation than this deploy`
    );
  }
};

/**
 * Points `hostname` at the client's core in the router's map. Writing the
 * same entry again changes nothing. It refuses an entry that isn't one the
 * router reads (`router_entry_invalid`, for staff to fix by hand), a
 * hostname the map gives another client (`hostname_taken`: client ids, and
 * so hostnames, are one client's each), and a generation below the one the
 * map has (`generation_behind`: the router would derive a secret core no
 * longer has). `beforeWrite` runs as the last thing before the write: the
 * deploy checks there that it's still the client's latest, and its runner.
 *
 * KV has no compare-and-set, so the write can't be made conditional: one
 * runner per client (src/runners.ts) is the precondition, as
 * for D1 migrations. After the write the entry is read back, and one at a
 * lower generation than this deploy's fails loudly (`generation_behind`)
 * rather than passing as written. Should one runner ever not be enough,
 * the map moves into a Durable Object, which can compare and set.
 */
export const registerHostname = async (
  hosts: RouterHosts,
  hostname: string,
  entry: RouterHost,
  beforeWrite: () => Promise<void>
): Promise<void> => {
  const key = routerHostKey(hostname);
  checkReplaceable(key, await storedEntry(hosts, key), entry);
  const value = JSON.stringify(routerHostSchema.parse(entry));
  await beforeWrite();
  await hosts.put(key, value);
  const written = await storedEntry(hosts, key);
  if (written === null || written.generation < entry.generation) {
    throw new DeployError(
      "generation_behind",
      `${key} reads back below this deploy's generation after the write`
    );
  }
  checkReplaceable(key, written, entry);
};

/**
 * Takes `hostname` out of the router's map, so the router sends nothing
 * on to client `clientId`'s core: what offboarding does. An entry that's
 * gone already counts as removed; one the map gives another client is
 * refused (`hostname_taken`) and left. `beforeWrite` runs as the last
 * thing before the delete, as for `registerHostname`.
 */
export const unregisterHostname = async (
  hosts: RouterHosts,
  hostname: string,
  clientId: string,
  beforeWrite: () => Promise<void>
): Promise<void> => {
  const key = routerHostKey(hostname);
  const current = await storedEntry(hosts, key);
  if (current === null) {
    return;
  }
  if (current.clientId !== clientId) {
    throw new DeployError("hostname_taken", `${key} routes to another client`);
  }
  await beforeWrite();
  await hosts.delete(key);
};
