import { useMediaQuery } from "../hooks/use-media-query.ts";

/** Whether the person asked for less motion, as their system says now: the brain's dots then stand still and change in place. */
export const useLessMotion = (): boolean =>
  useMediaQuery("(prefers-reduced-motion: reduce)");
