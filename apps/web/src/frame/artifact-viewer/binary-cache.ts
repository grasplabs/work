import { brainUploadFilesPrefix } from "@grasp-os/shared/brain-sources";

// The bytes of the files the Artifact workspace's viewers draw (a PDF, a
// workbook, a Word file, a deck, a picture), kept in memory for the tab:
// reopened, a file draws at once, and a card's hover that started to
// fetch it hands the open the same fetch. Kept by URL, which names the
// upload and its version, so a new version is a new entry and an entry
// never goes stale. Bounded by count and bytes, the least recently used
// going first; one file larger than the whole budget is handed over but
// not kept. A file that couldn't be fetched isn't kept, so the next open
// tries again.
//
// Core serves an upload's file under `default-src 'none'; sandbox`, so a
// viewer never frames its address: it reads the bytes here, with the
// person's own session, and draws them itself.

/** The most files kept at once. */
export const binaryCacheMaxEntries = 12;

/** The most bytes kept at once: 64 MB. */
export const binaryCacheMaxBytes = 64 * 1024 * 1024;

/** Why a file couldn't be fetched: core's status, for the viewer to say so. */
export class BinaryFetchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`The file couldn't be fetched (${status}).`);
    this.name = "BinaryFetchError";
    this.status = status;
  }
}

/** Files kept, least recently used first: a Map keeps its insertion order. */
const kept = new Map<string, ArrayBuffer>();

/** Fetches under way, by URL, shared by whoever asks while one is. */
const inFlight = new Map<string, Promise<ArrayBuffer>>();

/** The bytes kept now, in all. */
let keptBytes = 0;

/** Drops the entry at `url`, if one is kept. */
const drop = (url: string): void => {
  const bytes = kept.get(url);
  if (bytes !== undefined) {
    keptBytes -= bytes.byteLength;
    kept.delete(url);
  }
};

/** Keeps `bytes` at `url` as the most recently used, dropping the least until both bounds hold. */
const keep = (url: string, bytes: ArrayBuffer): void => {
  drop(url);
  if (bytes.byteLength > binaryCacheMaxBytes) {
    return;
  }
  kept.set(url, bytes);
  keptBytes += bytes.byteLength;
  for (const oldest of kept.keys()) {
    if (
      kept.size <= binaryCacheMaxEntries &&
      keptBytes <= binaryCacheMaxBytes
    ) {
      break;
    }
    drop(oldest);
  }
};

/** Fetches `url` with the person's session, its bytes or why not. */
const fetchBytes = async (url: string): Promise<ArrayBuffer> => {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    throw new BinaryFetchError(response.status);
  }
  return await response.arrayBuffer();
};

/** `promise`, or `signal`'s reason as soon as it aborts: the shared fetch goes on for whoever else waits. */
const until = async <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> => {
  if (signal === undefined) {
    return await promise;
  }
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => {
    reject(signal.reason);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

/**
 * The bytes of the file at `url`: kept ones at once (now the most recently
 * used), else one fetch however many ask while it runs. `signal` stops
 * the wait, not a fetch another may share.
 */
export const fetchBinaryCached = async (
  url: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> => {
  const hit = kept.get(url);
  if (hit !== undefined) {
    keep(url, hit);
    return hit;
  }
  let running = inFlight.get(url);
  if (running === undefined) {
    running = (async () => {
      try {
        const bytes = await fetchBytes(url);
        // Kept only if nothing evicted it while it came.
        if (inFlight.get(url) === running) {
          keep(url, bytes);
        }
        return bytes;
      } finally {
        if (inFlight.get(url) === running) {
          inFlight.delete(url);
        }
      }
    })();
    inFlight.set(url, running);
  }
  return await until(running, signal);
};

/** Whether `url` is one of the upload `uploadId`'s files, by core's address of them. */
const isOfUpload = (url: string, uploadId: string): boolean => {
  const path = url.startsWith("/") ? url : new URL(url).pathname;
  return path.startsWith(
    `${brainUploadFilesPrefix}${encodeURIComponent(uploadId)}/`
  );
};

/** Forgets every version of the upload `uploadId` (deleted or erased): kept, or on its way. */
export const evictBinaryPrefix = (uploadId: string): void => {
  for (const url of kept.keys()) {
    if (isOfUpload(url, uploadId)) {
      drop(url);
    }
  }
  for (const url of inFlight.keys()) {
    if (isOfUpload(url, uploadId)) {
      inFlight.delete(url);
    }
  }
};

/** Forgets every file (signed out; between tests). */
export const clearBinaryCache = (): void => {
  kept.clear();
  inFlight.clear();
  keptBytes = 0;
};

/** What is kept now, least recently used first: for tests and diagnostics. */
export const binaryCacheStats = (): { urls: string[]; bytes: number } => ({
  urls: [...kept.keys()],
  bytes: keptBytes,
});
