import type { McpManifest } from "@grasp-os/runtime/connector";
import { readAtMost } from "@grasp-os/shared/http";
import { isRecord } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";

// Installing Grasp's app at a vendor, as connecting leads to it. Some
// vendors' apps reach only what an owner there installed them on, and
// signing in doesn't install them: a built-in whose app is such names
// where the vendor counts the installations the person can reach
// (`mcp.installations`, runtime's manifest.ts). Right after they signed in
// with Grasp's app, connect asks that count with their new token; where
// it is none and the deployment names the app's install page (the store's
// `install`, providers.ts), the person goes there, and back through the
// OAuth relay to core's callback, where the count is asked again. Only
// that count says whether the app is installed: nothing the vendor puts
// in the address coming back (an installation's ID) is read, as anyone
// can type one. The token goes only to the URL the release pins, on its
// sign-in's issuer's host or a name under it, as a GET that follows no
// redirect; nothing of the answer is kept or logged but the count.

/** How long a count may take: past it, connecting goes on without one. */
export const installationsDeadlineMs = 5000;

/** The most of an answer read for its count: a page of installations. */
const maxAnswerBytes = 1024 * 1024;

/** The value at `pointer` (RFC 6901, names alone) in `value`, if any. */
const valueAt = (value: unknown, pointer: string): unknown => {
  let at = value;
  for (const name of pointer.split("/").slice(1)) {
    if (!isRecord(at) || !Object.hasOwn(at, name)) {
      return undefined;
    }
    at = at[name];
  }
  return at;
};

/**
 * How a count is timed: its clock, and how long it may take in all, the
 * answer's headers and body together. Tests pass their own.
 */
export interface CountTiming {
  now: () => number;
  ms: number;
}

const realTiming: CountTiming = {
  now: () => Date.now(),
  ms: installationsDeadlineMs,
};

/**
 * Whether Grasp's app is installed anywhere the person whose `accessToken`
 * it is can reach, as `check` counts it: `true` above zero, `false` at
 * zero; unknown for anything else (another status, no whole number of
 * zero or more there, an answer too long, no answer within `timing.ms`,
 * headers and body together), so connecting never waits on it.
 */
export const isInstalled = async (
  check: NonNullable<McpManifest["installations"]>,
  accessToken: string,
  connector: string,
  timing: CountTiming = realTiming
): Promise<boolean | undefined> => {
  const endsAt = timing.now() + timing.ms;
  try {
    const response = await fetch(check.url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
        // Some vendors' APIs refuse a request that names no client.
        "user-agent": "Grasp",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(timing.ms),
    });
    const body: ReadableStream<Uint8Array> | null = response.body;
    // What is left of the one deadline, for the body.
    const left = endsAt - timing.now();
    if (response.status !== 200 || body === null || left <= 0) {
      await body?.cancel();
      log.warn("installations.unread", { connector, status: response.status });
      return undefined;
    }
    const bytes = await readAtMost(body, maxAnswerBytes, left);
    const count =
      bytes === undefined
        ? undefined
        : valueAt(JSON.parse(new TextDecoder().decode(bytes)), check.count);
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      log.warn("installations.unread", { connector, status: 200 });
      return undefined;
    }
    return count > 0;
  } catch {
    log.warn("installations.unread", { connector });
    return undefined;
  }
};

/**
 * The address of the vendor's page where Grasp's app is installed,
 * `install` as the deployment's store names it, with the `state` that
 * brings the person back. This rests on one thing the vendor's
 * documentation says but nothing here checks: that, the app installed (or
 * an owner asked to), the vendor sends the browser to the app's setup
 * address, the OAuth relay, with this `state` as it was given. A vendor
 * that drops it leaves the person on the relay, which refuses a request
 * without a state of its own; the connection made before stays.
 */
export const installAddress = (install: string, state: string): string => {
  const url = new URL(install);
  url.searchParams.set("state", state);
  return url.href;
};
