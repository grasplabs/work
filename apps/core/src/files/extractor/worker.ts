import { readWhole } from "@grasp-os/shared/chunks";
import type { ChunkRead } from "@grasp-os/shared/chunks";
import { WorkerEntrypoint } from "cloudflare:workers";

import { extractedPart } from "./asset.ts";
import type { Extraction } from "./formats.ts";
import { markdownMaxBytes } from "./plain-text.ts";
import { TooLargeError } from "./too-large.ts";
import type { VttExtraction } from "./vtt.ts";

/**
 * What an extraction returns: the Markdown, with the transcript of a file
 * that is one (a WebVTT file's), or why there is none.
 */
export type Extracted =
  | {
      ok: true;
      markdown: string;
      transcript?: VttExtraction["transcript"];
    }
  | { ok: false; reason: "unreadable" | "too_large" };

type Parser = (bytes: Uint8Array) => Extraction | Promise<Extraction>;

/** Each bundle includes only its own parsers. Keep file state local to the call. */
export const extractor = (formats: Readonly<Record<string, Parser>>) =>
  class Extractor extends WorkerEntrypoint {
    // Cap'n Web-style RPC exposes prototype methods only.
    // oxlint-disable-next-line class-methods-use-this
    async extract(file: {
      mediaType: string;
      bytes: Uint8Array;
    }): Promise<Extracted> {
      const format = formats[file.mediaType];
      if (format === undefined || !Object.hasOwn(formats, file.mediaType)) {
        return { ok: false, reason: "unreadable" };
      }
      let extraction: Extraction;
      try {
        const result = format(file.bytes);
        extraction = result instanceof Promise ? await result : result;
      } catch (error) {
        // Only why: a parser's message may quote the file.
        return {
          ok: false,
          reason: error instanceof TooLargeError ? "too_large" : "unreadable",
        };
      }
      const { markdown, transcript } =
        typeof extraction === "string"
          ? { markdown: extraction, transcript: undefined }
          : extraction;
      const encoder = new TextEncoder();
      if (
        markdown.length > markdownMaxBytes ||
        encoder.encode(markdown).byteLength > markdownMaxBytes ||
        (transcript !== undefined &&
          encoder.encode(JSON.stringify(transcript)).byteLength >
            markdownMaxBytes)
      ) {
        return { ok: false, reason: "too_large" };
      }
      return transcript === undefined
        ? { ok: true, markdown }
        : { ok: true, markdown, transcript };
    }

    /**
     * The same, with the file's `size` bytes read through `read` as part
     * `file`, a chunk at a time: on the on-prem sandbox host (extract.ts),
     * where one message can't carry both this module and an upload. A chunk
     * that isn't bytes, is empty or runs past `size` makes the file
     * unreadable.
     */
    async extractRead(
      mediaType: string,
      size: number,
      read: ChunkRead
    ): Promise<Extracted> {
      let bytes: Uint8Array;
      try {
        bytes = await readWhole(read, extractedPart, size);
      } catch {
        return { ok: false, reason: "unreadable" };
      }
      return await this.extract({ mediaType, bytes });
    }
  };

export type ExtractorWorker = InstanceType<ReturnType<typeof extractor>>;
