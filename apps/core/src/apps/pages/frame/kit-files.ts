import {
  kitFileBrotli,
  kitFileCode,
  kitFiles,
  kitPreviewFiles,
  unbrotli,
} from "@grasp-os/compiler";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { pageKitPath } from "@grasp-os/shared/pages";

import { allInOrder } from "../../../platform/in-order.ts";
import { frameObjectMaxBytes } from "./builds.ts";
import { signMac, isValidMac } from "./macs.ts";

// Serves the kit's files a build loads, and archives those a later release
// won't have.
//
// The kit's files are public (`kitFileResponse`): the platform's code, the
// same for every App and organisation, holding nothing of either, kept by
// any cache for a year under an address that is the hash of its bytes.
// Who may open which App, and every call of one, is decided as before; a
// file of the kit tells nobody anything.
//
// A kit file is named by the SHA-256 of its bytes, and the MAC'd manifest
// names which the frame may load: the files its pages load, and for a
// preview every file of its release's kit. Core serves one from the release's
// own static assets, which only a deploy writes, only when its bytes hash to
// its name, checked once per isolate (`releaseKitFile`). An older release's
// file it serves from where it archived it (`archiveKitFiles`, which hashes
// each file before it puts it), only under core's MAC and only when its bytes
// hash to its name (`archivedKitFile`). The import map names each file's
// SHA-256 as its integrity, so the browser checks the bytes it got too. A
// file core can't serve so is a 404, and the frame's import of it fails: the
// page never starts, and its next open archives the file again
// (`stageFrame`). A preview's file its pages never loaded is never archived:
// once its release is gone, only an update could ask for it, built on a later
// release. The frame takes that update only if its map names every file of
// the update's kit (web's preview-updates.ts), so a file it asks for then is
// the later release's too, served from its assets; any other update starts
// the frame afresh on the later release.

/**
 * The kit files a build loads, and where their bytes are read when one
 * isn't archived (`archiveKitFiles`): a preview's own code, or a
 * release's artifacts.
 */
interface KitSource {
  files: readonly string[];
  bytesOf: (file: string) => Promise<ArrayBuffer | Uint8Array>;
}

/** Where core serves each of the kit's files: `/_kit/<hash>.js`. */
const kitFileAddress = new RegExp(
  `^${pageKitPath}/(?<file>[0-9a-f]{64})\\.js$`,
  "u"
);

/** Where core keeps the kit's files of releases since gone (`archiveKitFiles`), in its bucket. */
const kitArchiveKey = (file: string): string => `kit-files/${file}.js`;

/** What an archived kit file's MAC is for (`archiveKitFiles`), as `manifestPurpose`. */
const kitFilePurpose = "grasp-os kit file";

/** Every file of this release's kits, the preview kit's too: served from its static assets. */
const releaseKitFiles = async (assets: Fetcher): Promise<Set<string>> => {
  const [kit, preview] = await Promise.all([
    kitFiles(assets),
    kitPreviewFiles(assets),
  ]);
  return new Set([
    ...Object.values(kit.files),
    ...Object.values(preview.files),
  ]);
};

/** This release's kit files this isolate has archived (`archiveKitFiles`). */
const kitArchived = new Set<string>();

/**
 * Those of `files`, kit files a build loads, that aren't archived as
 * `archiveKitFiles` archives them, each with where and under which MAC
 * it would be, and whether it is this release's: by one `head` each, but
 * for this release's files this isolate found archived already
 * (`kitArchived`), which it remembers.
 */
const unarchivedKitFiles = async (
  env: Env,
  files: readonly string[]
): Promise<{ file: string; key: string; mac: string; released: boolean }[]> => {
  const release = await releaseKitFiles(env.ASSETS);
  const found = await Promise.all(
    files
      .filter((file) => !(release.has(file) && kitArchived.has(file)))
      .map(async (file) => {
        const key = kitArchiveKey(file);
        const mac = await signMac(env, kitFilePurpose, file);
        const kept = await env.FILES.head(key);
        if (kept?.customMetadata?.mac !== mac) {
          return [{ file, key, mac, released: release.has(file) }];
        }
        if (release.has(file)) {
          kitArchived.add(file);
        }
        return [];
      })
  );
  return found.flat();
};

/**
 * Keeps the kit's files a build loads (`kit.files`) where core serves
 * them from once another release runs (`kitFileResponse`): a frame of the
 * build open across a deploy loads one on demand from there, and so does
 * a version sealed on this release, or a draft's last build, which opens
 * at once while the next release builds it again. In the organisation's
 * own bucket, under the hash of their bytes (checked before each is put)
 * and core's MAC over that name, and never deleted: each release adds the
 * few files that changed, of a kit of a few MB.
 *
 * Run at every open of a build (`stageFrame`, `publishedFrameResponse`),
 * so an archived file gone or refused (`archivedKitFile`) is put again from
 * where the build keeps it (`kit.bytesOf`): a file of this release's,
 * served from its static assets until the next, once per isolate; an
 * older release's, whose frame loads it from here, by one `head` each
 * time.
 */
export const archiveKitFiles = async (
  env: Env,
  kit: KitSource
): Promise<void> => {
  const unarchived = await unarchivedKitFiles(env, kit.files);
  await allInOrder(
    unarchived.map(async ({ file, key, mac, released }) => {
      const bytes = await kit.bytesOf(file);
      if ((await sha256HexOfBytes(bytes)) !== file) {
        throw new Error(`The kit's file ${file} holds other bytes.`);
      }
      await env.FILES.put(key, bytes, { customMetadata: { mac } });
      if (released) {
        kitArchived.add(file);
      }
    })
  );
};

/**
 * The kit's file `file` as core archived it (`archiveKitFiles`): only
 * under core's MAC over its name, and only bytes whose SHA-256 is that
 * name, so nothing else is ever served at its address. Anything else is
 * logged and deleted; the next open of a build that loads it archives it
 * again.
 */
const archivedKitFile = async (
  env: Env,
  file: string
): Promise<ArrayBuffer | undefined> => {
  const key = kitArchiveKey(file);
  const kept = await env.FILES.get(key);
  if (kept === null) {
    return undefined;
  }
  const bytes =
    kept.size > frameObjectMaxBytes ? undefined : await kept.arrayBuffer();
  if (bytes === undefined) {
    await kept.body.cancel();
  }
  if (
    bytes !== undefined &&
    (await isValidMac(env, kitFilePurpose, file, kept.customMetadata?.mac)) &&
    (await sha256HexOfBytes(new Uint8Array(bytes))) === file
  ) {
    return bytes;
  }
  log.error("page_frame.kit_file_corrupt", { file });
  await env.FILES.delete(key);
  return undefined;
};

/** This release's kit files whose bytes this isolate found to hash to their name (`releaseKitFile`). */
const kitChecked = new Set<string>();

/**
 * This release's kit file `file`, from its static assets: undefined when
 * they have none, null when their bytes don't hash to its name (logged),
 * checked once per isolate. A deploy writes them alone, so other bytes
 * there are a broken deploy, never served for a year.
 */
const releaseKitFile = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  const code = await kitFileCode(assets, file);
  if (code === undefined || kitChecked.has(file)) {
    return code;
  }
  if ((await sha256HexOfBytes(new Uint8Array(code))) !== file) {
    log.error("page_frame.kit_file_corrupt", { file, kept: "assets" });
    return null;
  }
  kitChecked.add(file);
  return code;
};

/**
 * This release's kit files whose Brotli copy (`kitFileBrotli`) this
 * isolate checked, by name: true when it decompresses to the bytes the
 * name is the hash of, and is served from then on; false when it doesn't
 * or the release has none, logged once, and never asked for again.
 */
const kitBrotliChecked = new Map<string, boolean>();

/**
 * Whether `compressed` decompresses, no further than any file core
 * serves, to the bytes kit file name `file` is the hash of.
 */
const isBrotliOf = async (
  compressed: ArrayBuffer,
  file: string
): Promise<boolean> => {
  try {
    const bytes = unbrotli(new Uint8Array(compressed), frameObjectMaxBytes);
    return (await sha256HexOfBytes(bytes)) === file;
  } catch {
    return false;
  }
};

/**
 * The Brotli copy of kit file `file` (`kitFileBrotli`), unchecked, only
 * for one of this release's, null when the release has none; undefined
 * for one not this release's, and when the static assets failed to
 * answer (the listing or the copy), which the next request asks again. It
 * never throws: a copy only saves bytes, and never stops the plain file
 * being served.
 */
const uncheckedKitBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  try {
    // Only this release's files have a Brotli copy. Asked first, it also keeps
    // `kitBrotliChecked` to this release's few files: any name of 64 hex
    // digits would otherwise add an entry for the isolate's life.
    const release = await releaseKitFiles(assets);
    return release.has(file) ? await kitFileBrotli(assets, file) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This release's kit file `file` as the release compressed it with
 * Brotli (`uncheckedKitBrotli`): undefined when there is none to serve, for a
 * copy that isn't its bytes compressed or is missing (`kitBrotliChecked`).
 * Checked as `releaseKitFile` checks the file: the static assets serve it
 * as their platform decides, and a copy decoded or altered on the way
 * would be cached for a year as code no browser can read.
 */
const releaseKitFileBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | undefined> => {
  if (kitBrotliChecked.get(file) === false) {
    return undefined;
  }
  const compressed = await uncheckedKitBrotli(assets, file);
  if (compressed === undefined) {
    return undefined;
  }
  // Concurrent first requests for a file each check it, and log a bad
  // one: a decompression and a hash of about 2 ms at most, less than a
  // request sharing another's work waits (shared-runs.ts polls from 5 ms).
  const checked = kitBrotliChecked.get(file);
  if (checked === undefined) {
    const valid = compressed !== null && (await isBrotliOf(compressed, file));
    kitBrotliChecked.set(file, valid);
    if (!valid) {
      log.error("page_frame.kit_file_corrupt", { file, kept: "assets-brotli" });
      return undefined;
    }
  }
  return checked === false ? undefined : (compressed ?? undefined);
};

/**
 * One coding of an `Accept-Encoding` header, lowercased, and its weight
 * (RFC 9110 12.5.3): a token, then `;q=` and a qvalue, if weighed.
 */
const acceptedCoding =
  /^(?<coding>[!#$%&'*+.^_`|~0-9a-z-]+)[\t ]*(?:;[\t ]*q=(?<weight>0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/u;

/**
 * Whether `request`'s client takes Brotli: `br`, or else `*`, at a weight
 * above 0 in its `Accept-Encoding`; not without the header, as identity
 * is always taken. Behind Cloudflare's edge the header may be the edge's
 * own, which then decodes for a client that takes no Brotli ("Content
 * compression", Cloudflare's Speed docs).
 */
const acceptsBrotli = (request: Request): boolean => {
  const header = request.headers.get("accept-encoding") ?? "";
  const weights = new Map(
    header.split(",").flatMap((part) => {
      const { coding, weight = "1" } =
        acceptedCoding.exec(part.trim().toLowerCase())?.groups ?? {};
      return coding === undefined ? [] : [[coding, Number(weight)] as const];
    })
  );
  return (weights.get("br") ?? weights.get("*") ?? 0) > 0;
};

/** A year, as long as caches keep anything. */
const kitFileMaxAge = 365 * 24 * 60 * 60;

/** How core serves each of the kit's files, compressed or not. */
const kitFileHeaders = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": `public, max-age=${kitFileMaxAge}, immutable`,
  // Kept apart by whose request it answered: an App's address answers a
  // kit file only to its own frame (address-route.ts `isOwn`), so no shared
  // cache may answer another site's ask with the copy its own frame got,
  // nor a service worker's script fetch (`Service-Worker: script`) with
  // the copy a module import got.
  vary: "accept-encoding, sec-fetch-site, service-worker",
};

/**
 * A file of the kit, as a frame imports it (`/_kit/<hash>.js`), or null
 * when the path isn't under the kit's: this release's from its static
 * assets, an older release's from where it was kept
 * (`archivedKitFile`). Public and kept for a year, by any cache: its
 * address is the hash of its bytes, and it holds the platform's code,
 * the same for every App and organisation. Every other path under the
 * kit's is a 404 no cache keeps.
 *
 * Served by core, not by the static assets directly: a deployment in a
 * dispatch namespace answers its static files `max-age=0` (http/frontend.ts
 * `cacheControlOf`), whether its assets would answer such a path without
 * starting core there isn't known, and an older release's file isn't
 * among them anyway. On-prem, core answers the same way, over its assets
 * Worker (on-prem/assets.ts).
 *
 * This release's files go as it compressed them to a client that takes
 * Brotli (`releaseKitFileBrotli`), sent as they are (`encodeBody`), never
 * compressed again; the browser checks their integrity against the bytes
 * it decodes.
 */
export const kitFileResponse = async (
  env: Env,
  request: Request
): Promise<Response | null> => {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${pageKitPath}/`)) {
    return null;
  }
  const file = kitFileAddress.exec(url.pathname)?.groups?.file;
  const compressed =
    file === undefined || !acceptsBrotli(request)
      ? undefined
      : await releaseKitFileBrotli(env.ASSETS, file);
  if (compressed !== undefined) {
    return new Response(compressed, {
      headers: { ...kitFileHeaders, "content-encoding": "br" },
      encodeBody: "manual",
    });
  }
  const released =
    file === undefined ? undefined : await releaseKitFile(env.ASSETS, file);
  const code =
    file === undefined || released === null
      ? undefined
      : (released ?? (await archivedKitFile(env, file)));
  if (code === undefined) {
    return new Response("Not found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  return new Response(code, { headers: kitFileHeaders });
};
