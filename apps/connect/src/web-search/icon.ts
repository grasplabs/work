import {
  verifyWebIcon,
  webIconUrlMaxLength,
} from "@grasp-os/shared/capability";
import type { CatalogLogo, CatalogLogoType } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import { imageAnimated, imageHeaderOf } from "@grasp-os/shared/image-header";
import { isPlatformHost } from "@grasp-os/shared/names";
import { isIpLiteral } from "@grasp-os/shared/private-hosts";

import { ImageCache } from "../image-cache.ts";
import type { FoundImage } from "../image-cache.ts";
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
const maxIcoImages = 32;

// Asked once for everyone in the organization: a person who opens a chat
// again, or asks on purpose, costs the site and connect nothing.
const icons = new ImageCache(4 * 1024 * 1024);
const iconTtlMs = 24 * 60 * 60 * 1000;
const missingTtlMs = 60 * 60 * 1000;

export const forgetWebIcons = (): void => {
  icons.clear();
};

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

/** Whether `bytes` are a small PNG of one frame: many, each small in the file, unpack to gigabytes too. */
const isSmallPng = (bytes: Uint8Array): boolean => {
  const header = imageHeaderOf(bytes);
  return (
    header?.type === "image/png" &&
    isSmall(header) &&
    !imageAnimated(bytes, header.type)
  );
};

/** Whether `bytes` are a small bitmap as an ICO holds one: its 40-byte header gives its width and, its mask counted too, twice its height. */
const isSmallBitmap = (bytes: Uint8Array): boolean => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    bytes.length >= 40 &&
    view.getUint32(0, true) === 40 &&
    isSmall({
      width: view.getInt32(4, true),
      height: Math.abs(view.getInt32(8, true)) / 2,
    })
  );
};

/**
 * Whether `bytes` are an ICO whose every image is small: six bytes of header
 * (0, type 1, the count), then 16 for each image, its length and offset last,
 * which is a whole PNG or a bitmap after them. The sizes the directory itself
 * gives are only a claim, so each image's own is read.
 */
const isSmallIco = (bytes: Uint8Array): boolean => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 6 || view.getUint32(0, true) !== 0x1_00_00) {
    return false;
  }
  const count = view.getUint16(4, true);
  const images = 6 + 16 * count;
  if (count === 0 || count > maxIcoImages || bytes.length < images) {
    return false;
  }
  for (let entry = 6; entry < images; entry += 16) {
    const start = view.getUint32(entry + 12, true);
    const end = start + view.getUint32(entry + 8, true);
    if (start < images || end > bytes.length) {
      return false;
    }
    const image = bytes.subarray(start, end);
    // A PNG's frames may be told of past the end its entry gives.
    const isStill = !imageAnimated(bytes.subarray(start), "image/png");
    if (!(isSmallPng(image) && isStill) && !isSmallBitmap(image)) {
      return false;
    }
  }
  return true;
};

/**
 * What `bytes` are, if one still image small enough to draw: the formats
 * icons come in whose size one header gives. Not a GIF or a WebP, whose frames
 * have sizes of their own.
 */
const iconTypeOf = (bytes: Uint8Array): CatalogLogoType | undefined => {
  if (isSmallPng(bytes)) {
    return "image/png";
  }
  if (isSmallIco(bytes)) {
    return "image/x-icon";
  }
  const header = imageHeaderOf(bytes);
  return header?.type === "image/jpeg" && isSmall(header)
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

/** The icon at `url`, or that it has none: a site that fails is not asked again for a while either. */
const loadIcon = async (url: URL): Promise<FoundImage> => {
  const bytes = await fetchIcon(url).catch(() => null);
  const contentType = bytes ? iconTypeOf(bytes) : undefined;
  return bytes && contentType !== undefined
    ? { logo: { contentType, bytes }, ttlMs: iconTtlMs }
    : { logo: null, ttlMs: missingTtlMs };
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
  const address = await verifyWebIcon(keys, token).catch(() => null);
  const url = webIconUrlOf(address);
  return url === undefined
    ? null
    : await icons.get(
        url.href,
        2 * iconTimeoutMs,
        async () => await loadIcon(url)
      );
};
