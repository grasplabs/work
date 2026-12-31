import { promisify } from "node:util";
import { brotliCompress, brotliDecompressSync, constants } from "node:zlib";

// The kit's files are compressed once, as a release is built (build.ts),
// at Brotli's highest quality, and served so to a browser that takes
// Brotli (core's apps/pages/frame/kit-files.ts `kitFileResponse`): some 15%
// smaller than the Brotli Cloudflare's edge compresses with on the fly, at a
// few seconds of CPU per release rather than per request. `node:zlib` has
// Brotli in Node and, under `nodejs_compat`, in workerd, whose
// `CompressionStream` has none.

const compress = promisify(brotliCompress);

/** Where a release keeps file `path` compressed (`withBrotliTwins`): beside it. */
export const brotliTwinPath = (path: string): string => `${path}.br`;

/**
 * `files`, by path, each with its bytes compressed with Brotli at its
 * highest quality beside it (`brotliTwinPath`), as served under
 * `content-encoding: br`. The same bytes on every run.
 */
export const withBrotliTwins = async (
  files: Record<string, string>
): Promise<Record<string, string | Uint8Array>> => {
  const twins = await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const compressed = await compress(text, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        },
      });
      return [brotliTwinPath(path), new Uint8Array(compressed)] as const;
    })
  );
  return { ...files, ...Object.fromEntries(twins) };
};

/**
 * What Brotli compressed, as it was. Throws for bytes that aren't Brotli,
 * and as soon as they would decompress to more than `maxBytes`, so a few
 * KB can't fill an isolate's memory.
 */
export const unbrotli = (bytes: Uint8Array, maxBytes: number): Uint8Array =>
  brotliDecompressSync(bytes, { maxOutputLength: maxBytes });
