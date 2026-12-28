/**
 * The App package files the sandbox's calls load (supervisor.ts),
 * kept by the supervisor in a folder of its own directory (mode 0700, so
 * no other user on the host reads them), each named by its bytes' SHA-256
 * and checked against it as it is written: core sends only the files the
 * store lacks (apps/core/src/sandbox/host-client.ts `storedOnHost`). A call's
 * files are linked into the folder of its own process, read-only, which is all
 * of the disk its sandbox host is given (`--directory-path`), so App code
 * that stays inside V8 can never name another call's files.
 *
 * Bounded by `storeBytes`, the oldest unused first; a file a live process
 * has linked is never let go of.
 *
 * Every process runs as the supervisor's own user: one that escapes V8
 * can read what that user can, this folder and other processes' folders
 * included. On-prem a host serves one client, whose Apps all belong to one
 * organisation; V8 is the boundary between them, as on Cloudflare.
 */
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, linkSync, renameSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { z } from "zod";

/**
 * The most bytes the store keeps: 256 MiB. A call's package files are at
 * most 16 MiB (an App's server build's 8 MiB, and a test run's as much
 * again), so the default pool of 4 processes and their 4 children hold at
 * most 128 MiB in use, half of it; the rest keeps the files of the 16 or
 * more Apps called last at the cap (most Apps' files are far smaller), so
 * their next calls send nothing. It sits in the supervisor's folder, which
 * may be a temporary file system in memory, so it stays small beside the
 * processes' own memory.
 */
export const storeBytes = 256 * 1024 * 1024;

/** The most bytes one file may have: all of a call's at once. */
export const maxFileBytes = 16 * 1024 * 1024;

/** A file's name in the store: its bytes' SHA-256, in hex. */
export const sha256Pattern = /^[0-9a-f]{64}$/u;

/**
 * How storing a file went: stored (or kept already), not the bytes
 * named, no room, or the disk failing to take it (no space left on it,
 * an I/O error).
 */
export type Stored = "stored" | "changed" | "full" | "unavailable";

/** Counts its bytes and hashes them as they pass, failing past `most`. */
const hashing = (
  most: number
): {
  pass: Transform;
  digest: () => string;
  bytes: () => number;
  /** What it fails with past `most`: the file's own fault. */
  larger: Error;
} => {
  const hash = createHash("sha256");
  let bytes = 0;
  const larger = new Error("The file is larger than it said.");
  const pass = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.byteLength;
      if (bytes > most) {
        done(larger);
        return;
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  return {
    pass,
    digest: () => hash.digest("hex"),
    bytes: () => bytes,
    larger,
  };
};

/** The store of package files in `dir`. */
export class PackageStore {
  readonly #dir: string;
  /** Each file kept, by SHA-256, and its size: least recently used first. */
  readonly #files = new Map<string, number>();
  /** How many live processes have each file linked. */
  readonly #users = new Map<string, number>();
  /** Each file being written, by SHA-256: how its write went, once it has. */
  readonly #writing = new Map<string, Promise<Stored>>();
  /** The bytes of the files kept and of those being written, which never pass `storeBytes`. */
  #bytes = 0;
  #received = 0;

  constructor(dir: string) {
    this.#dir = dir;
  }

  /** Makes its folder, which no other user may read. */
  async open(): Promise<void> {
    await mkdir(this.#dir, { mode: 0o700 });
  }

  /** What it holds: files and their bytes (those being written counted), how many live processes use, and how many it took in since it started. */
  get stats(): {
    files: number;
    bytes: number;
    inUse: number;
    received: number;
  } {
    return {
      files: this.#files.size,
      bytes: this.#bytes,
      inUse: this.#users.size,
      received: this.#received,
    };
  }

  /** Of `wanted`, the ones it lacks; the ones it holds count as just used. */
  missing(wanted: readonly string[]): string[] {
    const lacking: string[] = [];
    for (const sha256 of new Set(wanted)) {
      const size = this.#files.get(sha256);
      if (size === undefined) {
        lacking.push(sha256);
      } else {
        this.#touch(sha256, size);
      }
    }
    return lacking;
  }

  /**
   * Stores `body` as file `sha256` of `size` bytes, once its bytes are
   * all there and hash to it; nothing of it is kept otherwise. A write of
   * the same file already under way is waited for. Room is made, and its
   * bytes counted, before a byte is written, the oldest unused files let
   * go of; with none to let go of, it isn't stored.
   */
  async put(sha256: string, size: number, body: Readable): Promise<Stored> {
    for (
      let under = this.#writing.get(sha256);
      under !== undefined;
      under = this.#writing.get(sha256)
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one write of a file at a time
      await under;
    }
    const kept = this.#files.get(sha256);
    if (kept !== undefined) {
      body.resume();
      this.#touch(sha256, kept);
      return "stored";
    }
    let room: boolean;
    try {
      room = this.#roomFor(size);
    } catch {
      // A file to let go of the disk wouldn't remove: kept, as counted.
      body.resume();
      return "unavailable";
    }
    if (!room) {
      body.resume();
      return "full";
    }
    this.#bytes += size;
    const written = this.#written(sha256, size, body);
    this.#writing.set(sha256, written);
    try {
      return await written;
    } finally {
      this.#writing.delete(sha256);
    }
  }

  /**
   * Writes `body` to a part file of its own, then, in one step with
   * nothing between, renames it to `sha256` and keeps it; its counted
   * bytes are given back and the part file removed should anything fail.
   */
  async #written(
    sha256: string,
    size: number,
    body: Readable
  ): Promise<Stored> {
    const part = path.join(this.#dir, `${sha256}.${randomUUID()}.part`);
    const counted = hashing(size);
    // Not the bytes named only past its size, or of another size or hash
    // once read whole; anything else that fails (the disk full or failing
    // as it is written or renamed, the body cut short) is the store's.
    let outcome: Stored = "changed";
    try {
      await pipeline(
        body,
        counted.pass,
        createWriteStream(part, { flags: "wx", mode: 0o400 })
      );
      if (counted.bytes() === size && counted.digest() === sha256) {
        outcome = "unavailable";
        renameSync(part, this.#pathOf(sha256));
        this.#files.set(sha256, size);
        this.#received += 1;
        return "stored";
      }
    } catch (error) {
      if (error !== counted.larger) {
        outcome = "unavailable";
      }
    }
    this.#bytes -= size;
    try {
      rmSync(part, { force: true });
    } catch {
      // The disk failing still: the part file stays, counted nowhere, its
      // name its own, and goes with the supervisor's folder. The answer
      // stays the one the write came to.
    }
    return outcome;
  }

  /**
   * Links files `wanted`, none linked there yet, into `folder` as
   * `<sha256>`, each counted as in use until {@link letGo}: all of them,
   * or none when any is missing, which it answers. One step: a link that
   * fails takes back those made before it, and throws.
   */
  linkInto(folder: string, wanted: readonly string[]): string[] {
    const unique = [...new Set(wanted)];
    const lacking = unique.filter((sha256) => !this.#files.has(sha256));
    if (lacking.length > 0) {
      return lacking;
    }
    const made: string[] = [];
    try {
      for (const sha256 of unique) {
        linkSync(this.#pathOf(sha256), path.join(folder, sha256));
        made.push(sha256);
      }
    } catch (error) {
      for (const sha256 of made) {
        rmSync(path.join(folder, sha256), { force: true });
      }
      throw error;
    }
    for (const sha256 of unique) {
      this.#users.set(sha256, (this.#users.get(sha256) ?? 0) + 1);
      this.#touch(sha256, this.#files.get(sha256) ?? 0);
    }
    return [];
  }

  /** That files `linked`, each linked once by {@link linkInto}, are in use no more. */
  letGo(linked: Iterable<string>): void {
    for (const sha256 of linked) {
      const left = (this.#users.get(sha256) ?? 1) - 1;
      if (left <= 0) {
        this.#users.delete(sha256);
      } else {
        this.#users.set(sha256, left);
      }
    }
  }

  #pathOf(sha256: string): string {
    return path.join(this.#dir, sha256);
  }

  /** Marks `sha256` the most recently used. */
  #touch(sha256: string, size: number): void {
    this.#files.delete(sha256);
    this.#files.set(sha256, size);
  }

  /** Lets go of the oldest unused files until `size` more bytes fit, each removed from the disk before it is forgotten: whether they do. */
  #roomFor(size: number): boolean {
    for (const [sha256, bytes] of this.#files) {
      if (this.#bytes + size <= storeBytes) {
        break;
      }
      if (!this.#users.has(sha256)) {
        rmSync(this.#pathOf(sha256), { force: true });
        this.#files.delete(sha256);
        this.#bytes -= bytes;
      }
    }
    return this.#bytes + size <= storeBytes;
  }
}

const sha256Schema = z.string().regex(sha256Pattern);

/** `POST /files`: the package files core means to load, to learn which the store lacks. */
export const filesAsked = z.array(z.object({ sha256: sha256Schema }));

/** `POST /link/<id>`: the package files a session's next call loads. */
export const filesLinked = z.array(sha256Schema);
