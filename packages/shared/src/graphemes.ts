import { lazy } from "./lazy.ts";

/**
 * Unicode's grapheme clusters: characters as a person sees them (a letter
 * and its marks, a flag, a family emoji), for a cut that never splits one.
 * Made on first use: making the first segmenter of a kind loads its break
 * rules.
 */
export const graphemes = lazy(
  () => new Intl.Segmenter(undefined, { granularity: "grapheme" })
);
