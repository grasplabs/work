import {
  verifyWebIcon,
  webIconUrlMaxLength,
} from "@grasp-os/shared/capability";
import type { CatalogLogo } from "@grasp-os/shared/connect";
import { readAtMost } from "@grasp-os/shared/http";
import { isIpLiteral } from "@grasp-os/shared/private-hosts";

import { logoTypeOf } from "../logo-type.ts";
import { publicPageOf } from "./public-url.ts";

// The icon of a page a search found. Its address is the page's own choice, so
// it and what comes back are untrusted: only an address core signed as a
// search answered is asked for, at a public name on https, without a
// credential, a cookie or anything of the person's, and never a redirect's;
// only a small raster image by its own bytes is passed on, never an SVG,
// which can carry script. Connect asks, so the site never sees who reads.

const maxIconBytes = 128 * 1024;
const iconTimeoutMs = 4000;

/** `address` as an icon connect may fetch: a public page's, on its scheme's own port, not too long. */
export const webIconUrlOf = (address: unknown): URL | undefined => {
  const url = typeof address === "string" ? publicPageOf(address) : undefined;
  if (url === undefined || url.port !== "" || isIpLiteral(url.hostname)) {
    return undefined;
  }
  url.hash = "";
  return url.href.length <= webIconUrlMaxLength ? url : undefined;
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
    const contentType = bytes === undefined ? undefined : logoTypeOf(bytes);
    return bytes === undefined || contentType === undefined
      ? null
      : { contentType, bytes };
  } catch {
    // A token core didn't sign, or a site that doesn't answer: no icon.
    return null;
  }
};
