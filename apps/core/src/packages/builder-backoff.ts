import { dependencyErrors } from "@grasp-os/shared/dependencies";

/**
 * How long the builder's "try again later" is held (`withBackoff`): its
 * sentences say to try again in a minute.
 */
export const builderBackoffMs = 60_000;

/**
 * How long the builder's "try again later" for its limit of builds per
 * organization (a 429, the gateway's `BUILD_LIMIT`) is held instead: a
 * busy organization's builds go on as the limit lets them, an App
 * waiting seconds for its turn rather than a minute. Asking past the
 * limit costs the gateway a count, never a container.
 */
export const builderRateLimitBackoffMs = 5000;

/** The builder's errors that are its limit (`markRateLimited`), held for `builderRateLimitBackoffMs`. */
const rateLimited = new WeakSet<Error>();

/** `error`, the builder's "try again later", marked as its limit: held for `builderRateLimitBackoffMs`. */
export const markRateLimited = (error: Error): Error => {
  rateLimited.add(error);
  return error;
};

/** The builder's "try again later" an ask had, when, and for how long it holds. */
interface Backoff {
  readonly error: Error;
  readonly at: number;
  readonly forMs: number;
}

/** `error` held from now, for as long as its kind is. */
const backoffFor = (error: Error): Backoff => ({
  error,
  at: Date.now(),
  forMs: rateLimited.has(error) ? builderRateLimitBackoffMs : builderBackoffMs,
});

/**
 * Where the builder's "try again later" is held, by what it holds: an
 * App's builds or types (in its object, build.ts `PackageWork`), or an
 * App's reads of the builder's version (build.ts `versionFor`). One is
 * there only while it holds, or while the one ask past it is under way.
 */
export type Backoffs = Map<string, Backoff>;

/** The most entries one `Backoffs` keeps: past it, the oldest is dropped. */
const maxBackoffs = 1024;

/** `backoff` set under `key`, as the newest: past `maxBackoffs`, the oldest dropped. */
const setBackoff = (
  backoffs: Backoffs,
  key: string,
  backoff: Backoff
): void => {
  backoffs.delete(key);
  backoffs.set(key, backoff);
  for (const oldest of backoffs.keys()) {
    if (backoffs.size <= maxBackoffs) {
      break;
    }
    backoffs.delete(oldest);
  }
};

/**
 * `ask` of the builder, unless a backoff is held under `key` in
 * `backoffs` for less than its time (`builderBackoffMs`, or
 * `builderRateLimitBackoffMs` for the builder's limit): its error thrown
 * again instead, the builder asked nothing. Past it, `ask` asks, its
 * backoff held again from then until it answers: every other ask under
 * `key` meanwhile gets that, so a builder just back is asked once, not by
 * all that waited. The builder unavailable (`dependency.unchecked`), or
 * what `refusedForNow` makes of an answer (a refusal for now), held from
 * then; an answer clears the backoff this ask set, never one another ask
 * set meanwhile. An ask that never answers (its object reset) leaves the
 * backoff to expire by itself.
 */
export const withBackoff = async <T>(
  backoffs: Backoffs,
  key: string,
  ask: () => Promise<T>,
  refusedForNow?: (answer: T) => Error | undefined
): Promise<T> => {
  const held = backoffs.get(key);
  if (held !== undefined && Date.now() - held.at < held.forMs) {
    throw held.error;
  }
  // Held while this ask is under way, however short the backoff before.
  const mine =
    held === undefined
      ? undefined
      : { error: held.error, at: Date.now(), forMs: builderBackoffMs };
  if (mine !== undefined) {
    setBackoff(backoffs, key, mine);
  }
  const settled = (next: Backoff | undefined): void => {
    if (next !== undefined) {
      setBackoff(backoffs, key, next);
    } else if (backoffs.get(key) === mine) {
      backoffs.delete(key);
    }
  };
  try {
    const answer = await ask();
    const error = refusedForNow?.(answer);
    settled(error === undefined ? undefined : backoffFor(error));
    return answer;
  } catch (error) {
    settled(
      error instanceof Error &&
        dependencyErrors.codeOf(error) === "dependency.unchecked"
        ? backoffFor(error)
        : undefined
    );
    throw error;
  }
};
