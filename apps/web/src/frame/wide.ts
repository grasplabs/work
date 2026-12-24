import { useMediaQuery } from "../use-media-query.ts";

/** Whether the window is wide (Damsko's lg): from there, side panels sit beside the page; narrower, they open in a sheet over it. */
export const useWide = (): boolean => useMediaQuery("(min-width: 64rem)");
