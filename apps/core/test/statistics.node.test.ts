import { describe, expect, it } from "vite-plus/test";

import { percentile, seededRandom } from "./statistics.ts";

/** The first numbers `seed` draws. */
const draws = (seed: number) => {
  const next = seededRandom(seed);
  return [next(), next(), next()];
};

describe("the statistics the evals count with", () => {
  it("takes the nearest-rank percentile, and none of no values", () => {
    const values = Array.from({ length: 20 }, (_, index) => 20 - index);

    expect({
      p50: percentile(values, 50),
      p95: percentile(values, 95),
      lowest: percentile(values, 0),
      none: percentile([], 95),
    }).toStrictEqual({ p50: 10, p95: 19, lowest: 1, none: null });
  });

  it("draws the same numbers from the same seed, and others from another", () => {
    expect(draws(7)).toStrictEqual(draws(7));
    expect(draws(7)).not.toStrictEqual(draws(8));
  });
});
