import { dependencyErrors } from "@grasp-os/shared/dependencies";

/**
 * How long the builder's "not now" is held (`unlessHeld`): its sentences
 * say to try again in a minute.
 */
export const builderHoldMs = 60_000;

/** The builder's "not now" an ask had, and when. */
interface NotNow {
  readonly error: Error;
  readonly at: number;
}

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
 * `holds` for less than `builderHoldMs`: that thrown again instead, the
 * builder asked nothing. Past it, `ask` asks, its "not now" held again
 * from then until it answers: every other ask under `key` meanwhile gets
 * that, so a builder just back is asked once, not by all that waited.
 * The builder unavailable (`dependency.unchecked`), or what `notNowOf`
 * makes of an answer (a refusal for now), held from then; an answer
 * lets go of the hold this ask set, never one another ask set
 * meanwhile. An ask that never answers (its object reset) leaves the
 * hold to end by itself.
 */
export const unlessHeld = async <T>(
  holds: NotNowHolds,
  key: string,
  ask: () => Promise<T>,
  notNowOf?: (answer: T) => Error | undefined
): Promise<T> => {
  const held = holds.get(key);
  if (held !== undefined && Date.now() - held.at < builderHoldMs) {
    throw held.error;
  }
  const mine =
    held === undefined ? undefined : { error: held.error, at: Date.now() };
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
    const error = notNowOf?.(answer);
    settled(error === undefined ? undefined : { error, at: Date.now() });
    return answer;
  } catch (error) {
    settled(
      error instanceof Error &&
        dependencyErrors.codeOf(error) === "dependency.unchecked"
        ? { error, at: Date.now() }
        : undefined
    );
    throw error;
  }
};
