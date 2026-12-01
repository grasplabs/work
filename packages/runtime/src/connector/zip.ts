import { unzipSync, zipSync } from "fflate";
import type { ZipAttributes } from "fflate";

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
 * The entries of the zip archive `bytes` that `wanted` asks for, unzipped,
 * by name. A deflated entry is never unzipped past the size the archive
 * gives it, and a stored one is a part of the archive's own bytes, so
 * asking only for entries of a size you can hold bounds the memory,
 * whatever the archive is. Throws on anything that isn't a zip archive,
 * or on a wanted entry neither stored nor deflated.
 */
export const unzip = (
  bytes: Uint8Array,
  wanted: (entry: ZipEntry) => boolean
): Record<string, Uint8Array> =>
  unzipSync(bytes, {
    filter: ({ name, originalSize }) => wanted({ name, size: originalSize }),
  });

/** Every entry's time, so the same files always zip to the same bytes. */
const zipTime = new Date("1980-01-01T00:00:00Z");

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
