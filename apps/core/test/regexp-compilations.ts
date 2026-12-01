// How many patterns code compiles from text (`new RegExp`) while it runs:
// for a check that must make its patterns once, however much it reads. A
// pattern written as a literal isn't counted, nor is one made elsewhere.

/** How many times `run` compiled a pattern from text. */
export const compilations = (run: () => unknown): number => {
  const made = { count: 0 };
  const original = globalThis.RegExp;
  globalThis.RegExp = new Proxy(original, {
    construct(target, args: unknown[]): RegExp {
      made.count += 1;
      const [source, flags] = args;
      return new target(
        source instanceof RegExp || typeof source === "string" ? source : "",
        typeof flags === "string" ? flags : undefined
      );
    },
  });
  try {
    run();
  } finally {
    globalThis.RegExp = original;
  }
  return made.count;
};
