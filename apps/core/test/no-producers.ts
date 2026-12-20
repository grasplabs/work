import type { Producers } from "../src/brain/index.ts";

/**
 * Producers that hand nothing over: for a tick of the Brain whose test is
 * not about hand-overs, which must still say what the tick hands over
 * (brain/index.ts `workBrain`). Each attempt finds its source gone and
 * records nothing.
 */
export const noProducers: Producers = {
  attempt: async (sources) =>
    await Promise.resolve({
      handed: sources.map(() => ({
        status: "fulfilled" as const,
        value: { kind: "gone" as const, skipped: "deleted" as const },
      })),
      started: async (at) => await Promise.resolve(at.map(() => false)),
      ended: async () => {
        await Promise.resolve();
      },
    }),
};
