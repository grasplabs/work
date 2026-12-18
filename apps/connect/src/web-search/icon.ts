import {
  verifyWebIcon,
  webIconUrlMaxLength,
} from "@grasp-os/shared/capability";
import type { CatalogLogo, CatalogLogoType } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import { imageHeaderOf } from "@grasp-os/shared/image-header";
import { isPlatformHost } from "@grasp-os/shared/names";
import { isIpLiteral } from "@grasp-os/shared/private-hosts";

import { publicPageOf } from "./public-url.ts";

// The icon of a page a search found. Its address is the page's own choice, so
// it and what comes back are untrusted: only an address core signed as a
// search answered is asked for, at a public name on https, without a
// credential, a cookie or anything of the person's, and never a redirect's;
// only a raster image by its own bytes is passed on, never an SVG, which can
// carry script, and small in pixels too, as a few kilobytes can unpack to
// gigabytes in the reader's browser. Connect asks, so the site never sees who
// reads.

const maxIconBytes = 128 * 1024;
const iconTimeoutMs = 4000;
const maxIconPixels = 1024;

/** `address` as an icon connect may fetch: on a public host but Grasp's own, at its scheme's own port, not too long. */
export const webIconUrlOf = (address: unknown): URL | undefined => {
  const url = typeof address === "string" ? publicPageOf(address) : undefined;
  if (
    url === undefined ||
    url.port !== "" ||
    isIpLiteral(url.hostname) ||
    isPlatformHost(url.hostname)
  ) {
    return undefined;
  }
  url.hash = "";
  return url.href.length <= webIconUrlMaxLength ? url : undefined;
};

const isSmall = ({ width, height }: { width: number; height: number }) =>
  width > 0 && height > 0 && width <= maxIconPixels && height <= maxIconPixels;

/** The size of the bitmap in an ICO: its 40-byte header gives its width and, its mask counted too, twice its height. */
const bitmapSizeOf = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return bytes.length < 40 || view.getUint32(0, true) !== 40
    ? undefined
    : {
        width: view.getInt32(4, true),
        height: Math.abs(view.getInt32(8, true)) / 2,
      };
};

/**
 * Whether `bytes` are an ICO whose every image is small: six bytes of header
 * (0, type 1, the count), then 16 for each image, its length and offset last,
 * which is a whole PNG or a bitmap. The sizes the directory itself gives are
 * only a claim, so each image's own is read.
 */
const isSmallIco = (bytes: Uint8Array): boolean => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 6 || view.getUint32(0, true) !== 0x1_00_00) {
    return false;
  }
  const end = 6 + 16 * view.getUint16(4, true);
  if (end === 6 || bytes.length < end) {
    return false;
  }
  for (let entry = 6; entry < end; entry += 16) {
    const start = view.getUint32(entry + 12, true);
    const image = bytes.subarray(
      start,
      start + view.getUint32(entry + 8, true)
    );
    const header = imageHeaderOf(image);
    const size = header?.type === "image/png" ? header : bitmapSizeOf(image);
    if (size === undefined || !isSmall(size)) {
      return false;
    }
  }
  return true;
};

/**
 * What `bytes` are, if an image small enough to draw. Never a GIF: its frames
 * may outgrow the size it gives.
 */
const iconTypeOf = (bytes: Uint8Array): CatalogLogoType | undefined => {
  const header = imageHeaderOf(bytes);
  if (header === undefined) {
    return isSmallIco(bytes) ? "image/x-icon" : undefined;
  }
  return header.type !== "image/gif" && isSmall(header)
    ? header.type
    : undefined;
};

const fetchIcon = async (url: URL): Promise<Uint8Array | undefined> => {
  const response = await fetch(url, {
    headers: { accept: "image/*" },
    redirect: "manual",
    signal: AbortSignal.timeout(iconTimeoutMs),
  });
  const body: ReadableStream<Uint8Array> | null = response.body;
  if (response.status !== 200 || body === null) {
    await body?.cancel();
    return undefined;
  }
  return await readAtMost(body, maxIconBytes, iconTimeoutMs);
};

/** One page's icon, as `ConnectApi.webIcon` describes it. */
export const webIcon = async (
  env: Env,
  keys: readonly string[],
  token: unknown
): Promise<CatalogLogo | null> => {
  // Only where searches run: Cloudflare's network reaches public addresses
  // alone, whatever a name resolves to.
  if (env.RUNTIME_PROFILE !== "cloudflare") {
    return null;
  }
  try {
    const url = webIconUrlOf(await verifyWebIcon(keys, token));
    const bytes = url === undefined ? undefined : await fetchIcon(url);
    const contentType = bytes === undefined ? undefined : iconTypeOf(bytes);
    return bytes === undefined || contentType === undefined
      ? null
      : { contentType, bytes };
  } catch {
    // A token core didn't sign, or a site that doesn't answer: no icon.
    return null;
  }
};
