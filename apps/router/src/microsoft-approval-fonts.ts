import { microsoftApprovalPath } from "@grasp-os/shared/microsoft-approval";
import geistCommon from "@grasp-os/ui/styles/fonts/geist-common.woff2";
import geistLatin from "@grasp-os/ui/styles/fonts/geist-latin.woff2";
import geistSerifCommon from "@grasp-os/ui/styles/fonts/geist-serif-common.woff2";
import geistSerif from "@grasp-os/ui/styles/fonts/geist-serif.woff2";

import { relayHeaders } from "./relay-pages.ts";

// The Microsoft approval pages' type (./microsoft-approval-page.ts): the
// very files the onboarding's is drawn with, from the design system's
// source, bundled into this Worker (the `Data` rule in wrangler.jsonc).
// Geist (the text, at 400 and 500: one variable file holds every weight)
// and Geist Serif (the titles, at 400), each split in the common
// characters and the rest of Latin. SIL Open Font License 1.1:
// packages/ui/src/styles/fonts/OFL.txt.

/**
 * Where the fonts are served, Geist's version in it: a browser keeps each
 * file for good, so other files need another address. It is the version
 * packages/ui/src/styles/fonts.css names.
 */
const fontsPath = `${microsoftApprovalPath}/fonts/1.9.1`;

/** Every font there is under `fontsPath`. */
const fonts: ReadonlyMap<string, ArrayBuffer> = new Map([
  [`${fontsPath}/geist-common.woff2`, geistCommon],
  [`${fontsPath}/geist-latin.woff2`, geistLatin],
  [`${fontsPath}/geist-serif-common.woff2`, geistSerifCommon],
  [`${fontsPath}/geist-serif.woff2`, geistSerif],
]);

/** The characters the files of the rest of Latin are fetched for, as the design system's sheets have them. */
const restOfLatin =
  "U+a1-a6, U+a8, U+aa-ac, U+ae-b6, U+b8-ff, U+131, U+152-153, U+2bb-2bc, U+2c6, U+2da, U+2dc, U+304, U+308, U+329, U+2000-200a, U+2010-2012, U+2015-2017, U+201a-201b, U+201e-2021, U+2023-2025, U+2027, U+202f-205f, U+2122, U+2215, U+fffd";

/**
 * The pages' `@font-face` rules: those of packages/ui/src/styles/fonts
 * (geist.css, geist-serif.css, which say why they are in this order), at
 * `fontsPath`.
 */
export const fontFaces = `
@font-face { font-family: "Geist"; font-style: normal; font-weight: 100 900; font-display: swap; src: url("${fontsPath}/geist-latin.woff2") format("woff2"); unicode-range: ${restOfLatin}; }
@font-face { font-family: "Geist"; font-style: normal; font-weight: 100 900; font-display: swap; src: url("${fontsPath}/geist-common.woff2") format("woff2"); }
@font-face { font-family: "Geist Fallback"; src: local("Arial"), local("Liberation Sans"), local("Arimo"); ascent-override: 95.94%; descent-override: 28.16%; line-gap-override: 0%; size-adjust: 104.76%; }
@font-face { font-family: "Geist Serif"; font-style: normal; font-weight: 400; font-display: swap; src: url("${fontsPath}/geist-serif.woff2") format("woff2"); unicode-range: ${restOfLatin}; }
@font-face { font-family: "Geist Serif"; font-style: normal; font-weight: 400; font-display: swap; src: url("${fontsPath}/geist-serif-common.woff2") format("woff2"); }
`;

/** The font at `url`, undefined when there is none. */
export const approvalFontAt = (url: URL): ArrayBuffer | undefined =>
  fonts.get(url.pathname);

/** Answers a GET for the font at `url` with its bytes, which a browser keeps for good. */
export const answerFont = (url: URL, font: ArrayBuffer): Response => {
  const headers = relayHeaders(url);
  headers.set("content-type", "font/woff2");
  headers.set("cache-control", "public, max-age=31536000, immutable");
  return new Response(font, { headers });
};
