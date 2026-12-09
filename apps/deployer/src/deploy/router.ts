/**
 * The last steps of a deploy: checking that the client's core runs the
 * version this deploy made live, as the router reaches it, then pointing
 * the client's hostname at it in the router's map.
 *
 * The check comes first, so the router never sends a client's people to a
 * core that doesn't answer: a first deploy's hostname appears only once
 * its core works.
 */
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import {
  routerHostKey,
  routerHostSchema,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import type { RouterHost } from "@grasp-os/shared/router";
import { z } from "zod";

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
 * (src/core-address.ts).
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
 * How long a wait (`waitFor`: the probe's for the version just installed
 * to answer, and for its static files, `assetsReady`) goes on trying:
 * well past the 72 s an earlier version of
 * staging's core went on answering after an upload landed (December
 * 2026). A try that starts just before the end may take its whole
 * `defaultAttemptTimeoutMs` after it.
 */
const defaultWindowMs = 120_000;
const defaultSmokeDelayMs = 5000;
const defaultAttemptTimeoutMs = 10_000;

/** What core's `/health` answers: the version answering (core's src/routes.ts). */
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
 * Asks `ask` until what it answers `settles`, or until `windowMs` from
 * the first try has passed: each try with its own deadline,
 * `retryDelayMs` apart (a new version still starting, another one still
 * answering, or its static files still on their way, can take a while).
 * What it answered last, settled or not, and how many tries it took.
 */
export const waitFor = async <T>(
  ask: (timeoutMs: number) => Promise<T>,
  settles: (answer: T) => boolean,
  {
    windowMs = defaultWindowMs,
    now = Date.now,
    retryDelayMs = defaultSmokeDelayMs,
    attemptTimeoutMs = defaultAttemptTimeoutMs,
  }: SmokeOptions = {}
): Promise<{ last: T; attempts: number }> => {
  const until = now() + windowMs;
  let attempts = 1;
  let last = await ask(attemptTimeoutMs);
  // oxlint-disable no-await-in-loop -- tries in turn, waiting between
  while (!settles(last) && now() + retryDelayMs < until) {
    await scheduler.wait(retryDelayMs);
    attempts += 1;
    last = await ask(attemptTimeoutMs);
  }
  // oxlint-enable no-await-in-loop
  return { last, attempts };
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
 * Whether `core` serves its frontend's static files, waited for
 * (`waitFor`): a new version's files can reach Cloudflare's edge a moment
 * after its code does, and until then `/` answers Cloudflare's stub.
 * False once it still does when the time is up.
 */
export const assetsReady = async (
  core: CoreAddress,
  routerSecret: string,
  options: SmokeOptions = {}
): Promise<boolean> => {
  const { last } = await waitFor(
    async (timeoutMs) =>
      await frontendServed(core.fetch, core.origin, routerSecret, timeoutMs),
    (served) => served === true,
    options
  );
  return last === true;
};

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
