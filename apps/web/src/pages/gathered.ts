import { takeToken } from "@grasp-os/shared/token-bucket";
import type { BucketRate, TokenBucket } from "@grasp-os/shared/token-bucket";

/**
 * `pass`, at most as often as `rate` lets a frame have the page do it. What
 * is said past it is held, the newest in place of the one before, and
 * passed on once the bucket has a token again: the page always ends with
 * what was said last, however often it was said. `cleanups` let go of what
 * is still held.
 */
export const gathered = <Said extends unknown[]>(
  rate: BucketRate,
  pass: (...said: Said) => void,
  cleanups: (() => void)[]
): ((...said: Said) => void) => {
  let tokens: TokenBucket | undefined;
  let held: Said | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const offer = (said: Said): void => {
    const { taken, bucket } = takeToken(tokens, rate, Date.now());
    tokens = bucket;
    if (taken) {
      pass(...said);
      return;
    }
    held = said;
    // One token's worth.
    timer = setTimeout(() => {
      const newest = held;
      held = undefined;
      if (newest !== undefined) {
        offer(newest);
      }
    }, 60_000 / rate.perMinute);
  };
  cleanups.push(() => {
    held = undefined;
    clearTimeout(timer);
  });
  return (...said) => {
    if (held === undefined) {
      offer(said);
    } else {
      held = said;
    }
  };
};
