import type { Soul, Take } from "./soul.d.ts";

/**
 * A double nobody sees goes through `take`: called again and again with how
 * many ms there are, it says whether something of it is left. `watch` is
 * told where the double is after each of its steps.
 */
export function rehearse(
  name: string,
  take: Take,
  watch?: ((soul: Soul, t: number) => void) | null
): (ms: number) => boolean;
