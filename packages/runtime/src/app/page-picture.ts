import { toCanvas } from "html-to-image";

// The page drawn for its App's card (the web app's page-picture.ts). The
// frame's policy loads nothing from elsewhere, so the canvas is never
// tainted; fonts are handed over as the page declares them.

/** The page's `@font-face` rules, which a copy drawn as an image doesn't see. */
const fontFaces = (): string =>
  [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter((rule) => rule instanceof CSSFontFaceRule)
    .map((rule) => rule.cssText)
    .join("\n");

/** A picture as the frame hands it on: its type and its bytes. */
export interface PagePicture {
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

/**
 * The frame's page drawn at its own size, as a WebP (a PNG where the
 * browser encodes no WebP).
 */
export const takePicture = async (): Promise<PagePicture> => {
  await document.fonts.ready;
  const options = {
    width: window.innerWidth,
    height: window.innerHeight,
    pixelRatio: 1,
    cacheBust: false,
    fontEmbedCSS: fontFaces(),
    // The page's ground is its body's, which a copy of the root lacks.
    backgroundColor: getComputedStyle(document.body).backgroundColor,
  };
  // WebKit draws a copy's images only from its second drawing on.
  await toCanvas(document.documentElement, options);
  const canvas = await toCanvas(document.documentElement, options);
  const { promise, resolve } = Promise.withResolvers<Blob | null>();
  // The library's own encoding takes no type; the canvas's does.
  canvas.toBlob(resolve, "image/webp", 0.85);
  const blob = await promise;
  if (blob === null) {
    throw new Error("The page drew no picture.");
  }
  return { type: blob.type, bytes: await blob.arrayBuffer() };
};
