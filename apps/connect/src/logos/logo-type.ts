import type { CatalogLogoType } from "@grasp-os/shared/connector-catalog";

/** Maximum size of a built-in connector’s packaged PNG. */
export const maxBuiltInLogoBytes = 40 * 1024;

// What a logo's own bytes say it is, whatever its host or its name says: a
// raster image only. Connect's logos.ts serves one by it, and
// scripts/connectors/built-in-logos.ts saves one by it.

const startsWith = (bytes: Uint8Array, prefix: readonly number[]): boolean =>
  prefix.every((byte, index) => bytes[index] === byte);

/** The bytes of ASCII `text`. */
const ascii = (text: string): number[] => [...new TextEncoder().encode(text)];

/** The image type `bytes` are, as their own signature says, if one we serve. */
export const logoTypeOf = (bytes: Uint8Array): CatalogLogoType | undefined => {
  if (startsWith(bytes, [0x89, ...ascii("PNG\r\n\u001A\n")])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (
    startsWith(bytes, ascii("GIF87a")) ||
    startsWith(bytes, ascii("GIF89a"))
  ) {
    return "image/gif";
  }
  // An ICO: an icon (type 1) of at least one image, and room for its
  // header (6 bytes) and that image's directory entry (16).
  if (
    startsWith(bytes, [0, 0, 1, 0]) &&
    (bytes[4] !== 0 || bytes[5] !== 0) &&
    bytes.byteLength >= 22
  ) {
    return "image/x-icon";
  }
  if (
    startsWith(bytes, ascii("RIFF")) &&
    startsWith(bytes.subarray(8), ascii("WEBP"))
  ) {
    return "image/webp";
  }
  return undefined;
};
