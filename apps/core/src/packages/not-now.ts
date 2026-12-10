import { dependencyErrors } from "@grasp-os/shared/dependencies";

/**
 * How long the builder's "not now" is held (`unlessHeld`): its sentences
 * say to try again in a minute.
 */
export const builderHoldMs = 60_000;

/**
 * How long the builder's "not now" for its limit of builds per
 * organization (a 429, the gateway's `BUILD_LIMIT`) is held instead: a
 * busy organization's builds go on as the limit lets them, an App
 * waiting seconds for its turn rather than a minute. Asking past the
 * limit costs the gateway a count, never a container.
 */
export const builderLimitHoldMs = 5000;

/** The builder's "not now"s that are its limit (`limitedNow`), held for `builderLimitHoldMs`. */
const limits = new WeakSet<Error>();

/** `error`, the builder's "not now", marked as its limit: held for `builderLimitHoldMs`. */
export const limitedNow = (error: Error): Error => {
  limits.add(error);
  return error;
};

/** The builder's "not now" an ask had, when, and for how long it holds. */
interface NotNow {
  readonly error: Error;
  readonly at: number;
  readonly forMs: number;
}

/** `error` held from now, for as long as its kind is. */
const notNowOf = (error: Error): NotNow => ({
  error,
  at: Date.now(),
  forMs: limits.has(error) ? builderLimitHoldMs : builderHoldMs,
});

/**
 * Where the builder's "not now" is held, by what it holds: an App's
 * builds or types (in its object, build.ts `PackageWork`), or an App's
 * reads of the builder's version (build.ts `versionFor`). One is there
 * only while it holds, or while the one ask past it is under way.
 */
export type NotNowHolds = Map<string, NotNow>;

/** The most holds one `NotNowHolds` keeps: past it, the one held longest is let go of. */
const holdsMax = 1024;

/** `notNow` held under `key`, as the newest: past `holdsMax`, the oldest let go of. */
const hold = (holds: NotNowHolds, key: string, notNow: NotNow): void => {
  holds.delete(key);
  holds.set(key, notNow);
  for (const oldest of holds.keys()) {
    if (holds.size <= holdsMax) {
      break;
    }
    holds.delete(oldest);
  }
};

/**
 * `ask` of the builder, unless a "not now" is held under `key` in
 * `holds` for less than its time (`builderHoldMs`, or
 * `builderLimitHoldMs` for the builder's limit): that thrown again
 * instead, the builder asked nothing. Past it, `ask` asks, its "not now" held again
 * from then until it answers: every other ask under `key` meanwhile gets
 * that, so a builder just back is asked once, not by all that waited.
 * The builder unavailable (`dependency.unchecked`), or what
 * `refusedForNow` makes of an answer (a refusal for now), held from then; an answer
 * lets go of the hold this ask set, never one another ask set
 * meanwhile. An ask that never answers (its object reset) leaves the
 * hold to end by itself.
 */
export const unlessHeld = async <T>(
  holds: NotNowHolds,
  key: string,
  ask: () => Promise<T>,
  refusedForNow?: (answer: T) => Error | undefined
): Promise<T> => {
  const held = holds.get(key);
  if (held !== undefined && Date.now() - held.at < held.forMs) {
    throw held.error;
  }
  // Held while this ask is under way, however short the hold before.
  const mine =
    held === undefined
      ? undefined
      : { error: held.error, at: Date.now(), forMs: builderHoldMs };
  if (mine !== undefined) {
    hold(holds, key, mine);
  }
  const settled = (next: NotNow | undefined): void => {
    if (next !== undefined) {
      hold(holds, key, next);
    } else if (holds.get(key) === mine) {
      holds.delete(key);
    }
  };
  try {
    const answer = await ask();
    const error = refusedForNow?.(answer);
    settled(error === undefined ? undefined : notNowOf(error));
    return answer;
  } catch (error) {
    settled(
      error instanceof Error &&
        dependencyErrors.codeOf(error) === "dependency.unchecked"
        ? notNowOf(error)
        : undefined
    );
    throw error;
  }
};
