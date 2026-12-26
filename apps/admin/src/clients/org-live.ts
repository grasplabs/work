/**
 * Each active client's live columns on the grid, read after it shows:
 * what the deployer reads of its account (drift, shared secrets), and what
 * the admin reads of its core itself, through the router: whether its
 * health check answers, and where its onboarding stands (onboarding.ts).
 * A few clients at a time, each within a deadline. Each client's answer is
 * kept for a minute, so reloading the page doesn't read them again.
 * Whatever doesn't answer in time shows as unknown, and is read again the
 * next time: only an answer with nothing unknown in it is kept. Nothing
 * live fails the grid.
 */
import "@tanstack/react-start/server-only";
import type { DeployedLive } from "@grasp-os/shared/deployer";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import {
  defaultLiveReadLimits,
  within,
} from "@grasp-os/shared/deployer/live-reads";
import type { LiveReadLimits } from "@grasp-os/shared/deployer/live-reads";
import { log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { onboardingSummarySchema } from "@grasp-os/shared/onboarding-summary";
import { z } from "zod";

import { pipelineRead } from "../admin/pipeline-read.ts";
import { adminCaller } from "./admin-call.ts";
import type { AdminCaller } from "./admin-call.ts";
import { answeredByCore } from "./core-address.ts";
import { directoryOf } from "./directory.ts";
import { onboardingSummaryOf } from "./onboarding.ts";
import type { OnboardingCell } from "./onboarding.ts";

/** Whether the router reaches a client's core, as its health check answers. */
export type Reach = "reachable" | "unreachable" | "no_route" | "unknown";

/** What a client's account and core show now, read after the grid shows. */
const liveStatusSchema = z.object({
  drift: z.enum(["in_sync", "drifted", "split", "off_pin", "unknown"]),
  /** Whether it runs the shared secrets in Secrets Store now; null when that can't be told. */
  sharedSecretsCurrent: z.boolean().nullable(),
  reach: z.enum(["reachable", "unreachable", "no_route", "unknown"]),
  /** Its onboarding, numbers only (`OnboardingCell`); null when unknown. */
  onboarding: z
    .union([onboardingSummarySchema, z.literal("unreachable")])
    .nullable(),
});
export type LiveStatus = z.infer<typeof liveStatusSchema>;

/** How long a client's health check, or another request to its core, may take. */
export const healthTimeoutMs = 5000;

/**
 * How reading live columns may go: how many clients at once and how long
 * one client may take all told (`LiveReadLimits`), and whether answers are
 * kept a minute.
 */
export interface LiveOptions extends LiveReadLimits {
  cache: boolean;
}

export const defaultLiveOptions: LiveOptions = {
  ...defaultLiveReadLimits,
  cache: true,
};

/** The cache clients' live answers are kept in. */
const cacheName = "grid-live";

/** How long a client's live answer is kept. */
const cacheSeconds = 60;

/** Where a client's live answer is kept: a URL only the admin uses. */
const cacheKey = (clientId: string): string =>
  `https://grid-live.admin.invalid/${encodeURIComponent(clientId)}`;

/** What the admin reads of a client's core, unknown: its reads failed or ran out of time. */
const unknownCore = { reach: "unknown", onboarding: null } as const;

/** What the deployer reads of a client's account, unknown: it didn't say. */
const unknownAccount: DeployedLive = {
  drift: "unknown",
  sharedSecretsCurrent: null,
};

/**
 * Whether every column of `live` was read. Only such an answer is kept:
 * an unknown is an account, the store or a core not answering, and kept,
 * it would still show as unknown a minute after they answer again.
 */
const allKnown = (live: LiveStatus): boolean =>
  live.drift !== "unknown" &&
  live.sharedSecretsCurrent !== null &&
  live.reach !== "unknown" &&
  live.onboarding !== null;

/**
 * Whether the router reaches client `clientId`'s core, as everyone's
 * request does: its health check answering through the router
 * (`adminCaller`) within `healthTimeoutMs`; `no_route` when the router
 * answers itself that its map doesn't route the hostname; `unreachable`
 * for any other answer, one that doesn't come in time, or one that can't
 * be read; `unknown` only when the client can't be asked from here.
 */
const reachOf = async (
  coreOf: AdminCaller | null,
  clientId: string,
  signal: AbortSignal
): Promise<Reach> => {
  const call = coreOf === null ? null : await coreOf(clientId);
  if (call === null) {
    return "unknown";
  }
  try {
    const response = await call.address.fetch(`${call.address.origin}/health`, {
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(healthTimeoutMs)]),
    });
    if (response.status === 404 && !answeredByCore(response)) {
      await response.body?.cancel();
      return "no_route";
    }
    const health = z
      .object({ ok: z.literal(true), version: z.string() })
      .safeParse(response.ok ? await response.json() : null);
    return health.success ? "reachable" : "unreachable";
  } catch {
    return "unreachable";
  }
};

/** Client `clientId`'s onboarding, as its core answers the admin through the router. */
const onboardingOf = async (
  coreOf: AdminCaller | null,
  clientId: string,
  signal: AbortSignal
): Promise<OnboardingCell> => {
  const call = coreOf === null ? null : await coreOf(clientId);
  return call === null
    ? null
    : await onboardingSummaryOf({
        core: call.address,
        callSecret: call.callSecret,
        signal: AbortSignal.any([signal, AbortSignal.timeout(healthTimeoutMs)]),
      });
};

/** What `task` answers, or `fallback` when it throws, logged as `event`. */
const orElse = async <T>(
  task: () => Promise<T>,
  fallback: T,
  event: string,
  clientId: string
): Promise<T> => {
  try {
    return await task();
  } catch (error) {
    log.warn(event, { clientId, error: failureCode(error) });
    return fallback;
  }
};

/** What the admin reads of client `clientId`'s core now, never throwing. */
const coreLiveOf = async (
  coreOf: AdminCaller | null,
  clientId: string,
  signal: AbortSignal
): Promise<Pick<LiveStatus, "reach" | "onboarding">> => {
  const [reach, onboarding] = await Promise.all([
    orElse(
      async () => await reachOf(coreOf, clientId, signal),
      "unknown" as const,
      "grid.health_unread",
      clientId
    ),
    orElse(
      async () => await onboardingOf(coreOf, clientId, signal),
      null,
      "grid.onboarding_unread",
      clientId
    ),
  ]);
  return { reach, onboarding };
};

/**
 * Client `clientId`'s live answer kept within the last minute, if any. A
 * cache that fails to answer is a miss, and so is a kept answer with
 * anything unknown in it (`allKnown`): the answer is read again.
 */
const cached = async (clientId: string): Promise<LiveStatus | undefined> => {
  try {
    const cache = await caches.open(cacheName);
    const hit = await cache.match(cacheKey(clientId));
    if (hit === undefined) {
      return undefined;
    }
    const parsed = liveStatusSchema.safeParse(await hit.json());
    return parsed.success && allKnown(parsed.data) ? parsed.data : undefined;
  } catch (error) {
    log.warn("grid.cache_unread", { clientId, error: failureCode(error) });
    return undefined;
  }
};

/**
 * Keeps client `clientId`'s live answer for a minute: one with nothing
 * unknown in it (`allKnown`). A cache that fails to keep it is logged,
 * and the answer stands.
 */
const keep = async (clientId: string, live: LiveStatus): Promise<void> => {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(
      cacheKey(clientId),
      Response.json(live, {
        headers: { "cache-control": `max-age=${cacheSeconds}` },
      })
    );
  } catch (error) {
    log.warn("grid.cache_unkept", { clientId, error: failureCode(error) });
  }
};

/**
 * Each active client's live status, by id, as the staff member Access
 * token `token` names reads it: kept answers from the last minute, and
 * the rest read `options.concurrency` clients at a time, each within
 * `options.rowDeadlineMs`, its account by the deployer and its core by
 * the admin at once. An answer with anything unknown in it isn't kept, so
 * the next call reads that client again. With `only`, that one client
 * alone, for its own page in the admin.
 */
export const gridLive = async (
  env: Env,
  token: string,
  options: LiveOptions = defaultLiveOptions,
  only?: string
): Promise<Record<string, LiveStatus>> => {
  const organizations = await directoryOf(env);
  const active = organizations.filter(
    ({ id, status }) =>
      status === "active" && (only === undefined || id === only)
  );
  const answers = new Map<string, LiveStatus>();
  if (options.cache) {
    const kept = await Promise.all(
      active.map(async ({ id }) => [id, await cached(id)] as const)
    );
    for (const [id, live] of kept) {
      if (live !== undefined) {
        answers.set(id, live);
      }
    }
  }
  const toRead = active.map(({ id }) => id).filter((id) => !answers.has(id));
  if (toRead.length > 0) {
    const coreOf = await adminCaller(env, active);
    // Each settles on its own: what one can't read never blanks the other.
    const [accounts, cores] = await Promise.all([
      orElse(
        async () =>
          await pipelineRead(env, token, {
            kind: "live",
            clientIds: toRead,
            concurrency: options.concurrency,
            rowDeadlineMs: options.rowDeadlineMs,
          }),
        {},
        "grid.accounts_unread",
        only ?? "all"
      ),
      mapConcurrently(
        toRead,
        options.concurrency,
        async (clientId) =>
          [
            clientId,
            await within(
              options.rowDeadlineMs,
              async (signal) => await coreLiveOf(coreOf, clientId, signal),
              unknownCore
            ),
          ] as const
      ),
    ]);
    const read = cores.map(
      ([clientId, core]) =>
        [
          clientId,
          { ...(accounts[clientId] ?? unknownAccount), ...core },
        ] as const
    );
    for (const [id, live] of read) {
      answers.set(id, live);
    }
    if (options.cache) {
      await Promise.all(
        read
          .filter(([, live]) => allKnown(live))
          .map(async ([id, live]) => {
            await keep(id, live);
          })
      );
    }
  }
  return Object.fromEntries(answers);
};
