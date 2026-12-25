import type { Feeling } from "./soul.d.ts";

/** The lights of its body in a feeling, and of its head; none while it is calm. */
export const lights: Partial<
  Record<Feeling, readonly [body: readonly string[], head: readonly string[]]>
>;
