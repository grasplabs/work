import { log } from "@grasp-os/shared/log";
import { packageErrors } from "@grasp-os/shared/packages";

// Reading what the npm registry and OSV answer (npm-metadata.ts,
// npm-advisories.ts, osv.ts): counted as it arrives, cut off at a limit,
// and within one budget of this isolate's memory.

/** How long one request to the registry or OSV may take. */
export const requestTimeoutMs = 30_000;

/**
 * Each chunk of the body, read up to `maxBytes` and handed to `take` as it
 * arrives: past that, the read is cancelled and the package refused as too
 * large. Counted as it arrives, never by what Content-Length says.
 */
export const readEachCapped = async (
  response: Response,
  maxBytes: number,
  take: (chunk: Uint8Array) => void
): Promise<number> => {
  const { body } = response;
  if (body === null) {
    return 0;
  }
  const reader = body.getReader();
  let total = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<unknown>;
    try {
      // Each chunk is read in turn: the count decides whether to read on.
      // oxlint-disable-next-line no-await-in-loop
      chunk = await reader.read();
    } catch {
      // The timeout, or the connection reset, mid-body.
      throw packageErrors.create("package.registry_unavailable");
    }
    if (chunk.done) {
      break;
    }
    const value: unknown = chunk.value;
    if (!(value instanceof Uint8Array)) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw packageErrors.create("package.registry_unavailable");
    }
    total += value.byteLength;
    if (total > maxBytes) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw packageErrors.create("package.too_large", { limit: maxBytes });
    }
    try {
      take(value);
    } catch (error) {
      // oxlint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw error;
    }
  }
  return total;
};

/**
 * The most bytes the registry's answers hold in this isolate at once,
 * across every request it serves. Connect's isolate has 128 MB and also
 * serves the connectors' calls, so these reads together take at most 40
 * MiB: a package's metadata takes what it reads with
 * (`metadataReadBytes`) and what it keeps as it keeps it, an advisories
 * or OSV answer the buffer its text is read into as it grows. A read past
 * that is refused as busy, never waited for (`package.registry_busy`,
 * which core retries after a pause), and gives all its share back when it
 * ends, or loses it once its time has passed (`endsAt`). Nothing here waits
 * on another request: workerd doesn't let one request's promise settle
 * another's.
 */
export const metadataBudgetBytes = 40 * 1024 * 1024;

/** One read's share of {@link metadataBudgetBytes}. */
interface Share {
  bytes: number;
  /**
   * When it counts no more, given back or not: the read is over by its own
   * timeout then, and one whose request ended never gives its share back.
   */
  readonly endsAt: number;
}

/** The shares of this isolate's reads (`reserveMetadata`). */
const shares = new Set<Share>();

/** The bytes reserved now by every read but `share`'s. */
const reservedBeside = (share: Share): number => {
  const now = Date.now();
  let bytes = 0;
  for (const other of shares) {
    if (other.endsAt <= now) {
      shares.delete(other);
    } else if (other !== share) {
      bytes += other.bytes;
    }
  }
  return bytes;
};

/** One read's hold on its share. */
export interface Reservation {
  /** Grows the share to `bytes`, or refuses as busy. */
  grow: (bytes: number) => void;
  /** Gives the share back; once is enough, twice is harmless. */
  release: () => void;
}

/** A share of the budget of `bytes` to start with, or `package.registry_busy`. */
export const reserveMetadata = (bytes: number, what: string): Reservation => {
  const share: Share = { bytes: 0, endsAt: Date.now() + requestTimeoutMs };
  const grow = (wanted: number): void => {
    if (wanted <= share.bytes) {
      return;
    }
    const reserved = reservedBeside(share);
    if (reserved + wanted > metadataBudgetBytes) {
      log.warn("npm.busy", { package: what, reserved, wanted });
      throw packageErrors.create("package.registry_busy");
    }
    share.bytes = wanted;
  };
  grow(bytes);
  shares.add(share);
  return {
    grow,
    release: () => {
      shares.delete(share);
    },
  };
};

/** The first buffer a body of text is read into; it doubles as it fills. */
const firstTextBufferBytes = 1024 * 1024;

/**
 * The body as UTF-8 text, read up to `maxBytes`: an answer of advisories
 * or OSV's, parsed whole. Each chunk is copied into
 * one buffer as it arrives and let go, the buffer doubling when full, and
 * the buffer is let go once decoded, so the text is parsed with no bytes
 * of the body held. Measured on @types/node's metadata (10.7 MiB), this
 * holds about two thirds of what keeping every chunk, joining them and
 * decoding the whole did; decoding each chunk as it arrives held more, as
 * its pieces of text and their join are both held at the end. Text that
 * isn't UTF-8 is unreadable (`package.registry_unavailable`).
 */
export const readTextCapped = async (
  response: Response,
  maxBytes: number,
  what: string,
  reservation: Reservation
): Promise<string> => {
  const first = Math.min(firstTextBufferBytes, maxBytes);
  reservation.grow(first);
  let buffer = new Uint8Array(first);
  let used = 0;
  await readEachCapped(response, maxBytes, (chunk) => {
    if (used + chunk.byteLength > buffer.byteLength) {
      const size = Math.min(
        Math.max(buffer.byteLength * 2, used + chunk.byteLength),
        maxBytes
      );
      // The old buffer and the new are both held as one is copied over.
      reservation.grow(buffer.byteLength + size);
      const grown = new Uint8Array(size);
      grown.set(buffer.subarray(0, used));
      buffer = grown;
    }
    buffer.set(chunk, used);
    used += chunk.byteLength;
  });
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      buffer.subarray(0, used)
    );
  } catch {
    log.warn("npm.unreadable", { package: what });
    throw packageErrors.create("package.registry_unavailable");
  }
};
