/**
 * How long a deploy usually takes, as a plain fact the status screens
 * state: never a promise of when anyone has a release. Measured on recent
 * done deploys (each organization's latest, the one the admin keeps of
 * it, `client_deploys`), a rollout's or one outside a rollout alike: each
 * takes the same steps. Pure: src/rollout/progress.ts reads the lengths.
 */
import "@tanstack/react-start/server-only";

/** How many recent done deploys it is measured on. */
export const measuredDeploys = 30;

/** Fewer done deploys than this, and how long one takes isn't said. */
export const minimumMeasured = 5;

/**
 * Fewer done deploys than this, and none is called late: the 90th
 * percentile of so few says little.
 */
export const minimumForLate = 10;

/**
 * How long a deploy usually takes: its likely low and high (the 25th and
 * 75th percentile), and past when one running is late (the 90th; null
 * with too few measured), in milliseconds.
 */
export interface DeployLength {
  low: number;
  high: number;
  lateAfter: number | null;
}

/** The value at `share` (0 to 1) of `sorted`, ascending: the nearest rank. */
const percentile = (sorted: readonly number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;

/** How long a deploy usually takes, from recent done deploys' lengths; null with too few. */
export const deployLengthOf = (
  lengths: readonly number[]
): DeployLength | null => {
  if (lengths.length < minimumMeasured) {
    return null;
  }
  const sorted = lengths.toSorted((a, b) => a - b);
  return {
    low: percentile(sorted, 0.25),
    high: percentile(sorted, 0.75),
    lateAfter: lengths.length < minimumForLate ? null : percentile(sorted, 0.9),
  };
};
