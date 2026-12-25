/** A whole number from `seed`, the same for the same seed: arithmetic, so it stays in range. */
export const hashOf = (seed: string): number => {
  let hash = 0;
  for (const letter of seed) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};
