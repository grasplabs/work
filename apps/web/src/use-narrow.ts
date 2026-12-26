import { useMediaQuery } from "./use-media-query.ts";

// Whether the window is narrower than a phone's: Damsko's own
// breakpoint (media.maxSm), for what is drawn differently there and no
// style can say.

export const belowPhone = "(width < 40rem)";

/** Whether the window is narrower than a phone's. */
export const useNarrow = (): boolean => useMediaQuery(belowPhone);
