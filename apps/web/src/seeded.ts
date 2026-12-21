/* oxlint-disable no-bitwise, unicorn/prefer-math-trunc -- the generator is integer bit arithmetic, kept as the prototype has it so it gives the same numbers */

/**
 * A small seeded random, so the same picture draws the same way each time.
 * Ported from the prototype (grasplabs/prototype, packages/grasp:
 * lib/reveal-motion.ts); the Integrations banner lays its fibres with it, so
 * it must be this generator, not the chat sign's.
 */
export const seeded = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
