/** A seeded generator: whole numbers below a bound, the same for the same seed. */
export const drawsOf = (seed: number): ((bound: number) => number) => {
  let state = seed;
  return (bound) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % bound;
  };
};
