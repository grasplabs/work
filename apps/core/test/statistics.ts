/** What the evals and the Brain's random and scale runs count with. */

/** The nearest-rank percentile `p` (0–100) of `values`; `null` when empty. */
export const percentile = (
  values: readonly number[],
  p: number
): number | null => {
  if (values.length === 0) {
    return null;
  }
  const sorted = values.toSorted((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
};

/** 2³², the generator's modulus. */
const modulus = 4_294_967_296;

/**
 * A seeded generator: the same seed, the same numbers. A linear
 * congruential one (Numerical Recipes' constants), in exact integer
 * arithmetic: every product stays below 2⁵³.
 */
export const seededRandom = (seed: number): (() => number) => {
  let state = Math.abs(Math.trunc(seed)) % modulus;
  return () => {
    state = (1_664_525 * state + 1_013_904_223) % modulus;
    return state / modulus;
  };
};
