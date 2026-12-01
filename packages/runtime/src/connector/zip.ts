import { unzipSync, zipSync } from "fflate";
import type { ZipAttributes } from "fflate";

import { ToolError } from "./server.ts";

// Zip archives (fflate), for a connector that reads or writes a file made
// of parts, such as a Word document (.docx, Office Open XML).

/** An archive's entry, as `unzip` asks whether it is wanted. */
export interface ZipEntry {
  /** Its path in the archive: `word/document.xml`. */
  readonly name: string;
  /** Its size unzipped, in bytes, as the archive says. */
  readonly size: number;
}

/**
 * The most one `unzip` unzips, in bytes, of all the entries it is asked
 * for: well past a Word document's text that a tool reads (16 MiB), and
 * well within an isolate's memory.
 */
const maxUnzippedBytes = 32 * 1024 * 1024;

/**
 * The entries of the zip archive `bytes` that `wanted` asks for, unzipped,
 * by name. What it holds in memory is bounded, whatever the archive says:
 * a deflated entry is unzipped into the size the archive gives it and no
 * further, its output cut there and not checked against its CRC, and a
 * stored one is a copy of its part of the archive; and the wanted entries
 * together may take at most 32 MiB, past which it throws a `ToolError`
 * (`too_large`) before unzipping any more. The time it takes isn't: a
 * deflated entry is inflated through to the end of its compressed bytes,
 * which the isolate's CPU limit ends. Throws a `ToolError` (`invalid`) on
 * anything that isn't a zip archive, or on a wanted entry neither stored
 * nor deflated.
 */
export const unzip = (
  bytes: Uint8Array,
  wanted: (entry: ZipEntry) => boolean
): Record<string, Uint8Array> => {
  let unzipped = 0;
  /** What `wanted` threw, which is the caller's own, thrown on as it is. */
  let wantedError: unknown;
  try {
    return unzipSync(bytes, {
      filter: ({ name, size, originalSize, compression }) => {
        let want: boolean;
        try {
          want = wanted({ name, size: originalSize });
        } catch (error) {
          wantedError = error;
          throw error;
        }
        if (!want) {
          return false;
        }
        unzipped += compression === 0 ? size : originalSize;
        if (unzipped > maxUnzippedBytes) {
          throw new ToolError(
            `This archive unzips to more than ${maxUnzippedBytes / 1024 / 1024} MiB, more than a tool reads`,
            { code: "too_large" }
          );
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ToolError || error === wantedError) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new ToolError(`This isn't a zip archive a tool can read: ${reason}`, {
      code: "invalid",
    });
  }
};

/**
 * Every entry's time, midnight on 1 January 1980, the first a zip archive
 * holds: as the archive writes it, in the time zone the code runs in, so
 * the same files zip to the same bytes in any.
 */
const zipTime = new Date(1980, 0, 1);

/**
 * A zip archive of `files`, by their paths in it, in that order, each
 * deflated: the same files always make the same bytes.
 */
export const zip = (files: Readonly<Record<string, Uint8Array>>): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(
        ([name, content]): [string, [Uint8Array, ZipAttributes]] => [
          name,
          [content, { mtime: zipTime }],
        ]
      )
    )
  );
