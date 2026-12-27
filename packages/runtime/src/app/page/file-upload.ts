import {
  chunksOf,
  fileChunkHashHeader,
  fileLimits,
  fileTypeNamed,
  isFileType,
} from "@grasp-os/shared/app-file-limits";
import type { FileType } from "@grasp-os/shared/app-file-limits";

import { freshKey, refusal, sleep } from "../client/client-shared.ts";
import type { TransferProgress } from "../client/file-transport.ts";
import type { UploadState } from "./file-answers.ts";
import { attempts, codeOf, isLost, waitAfterLoss } from "./file-requests.ts";
import type { ChannelInit, FileRequests } from "./file-requests.ts";

// An upload through the file channel (file-channel.ts). It declares its
// name, type, size and hash before any byte, sends its chunks one at a
// time, each with its own hash, and has core check the whole before it is
// published. What breaks on the way is resumed under the same upload,
// never started again under a fresh one: a chunk whose answer was lost is
// sent again once core said which it holds (it keeps each once); a finish
// whose answer was lost is asked again. Cancelling asks core, whose answer
// says whether the upload was cancelled or published first.

/** What an upload is told: to cancel, and where it is. */
export interface UploadHooks {
  readonly cancel: AbortSignal;
  readonly onProgress: (progress: TransferProgress) => void;
}

const cancelledError = (): Error =>
  refusal("file.cancelled", "The upload was cancelled.");

/** The lower-case hex SHA-256 of `bytes`. */
const sha256Of = async (bytes: ArrayBuffer): Promise<string> =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");

/**
 * The type `blob` says it is, or its name's where it says none a file may
 * be (Firefox on Windows calls a CSV file Excel's), checked with its size
 * before any byte is sent (core checks both again, and the bytes too).
 */
const uploadable = (blob: Blob, name: string): FileType => {
  const said = blob.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const type = isFileType(said) ? said : fileTypeNamed(name);
  if (type === undefined) {
    throw refusal(
      "file.type_unsupported",
      "Only PNG, JPEG, GIF and WebP images, PDFs, and plain text or CSV files can be uploaded."
    );
  }
  if (blob.size > fileLimits.bytes) {
    throw refusal(
      "file.too_large",
      `This file is larger than ${fileLimits.bytes / 1024 / 1024} MB. Choose a smaller file.`
    );
  }
  return type;
};

/** Cancels the upload at `path`: its ID if core published it first. */
const cancelled = async (
  { stateAt }: FileRequests,
  path: string
): Promise<string> => {
  const state = await stateAt(path, { method: "DELETE" });
  if (state.state === "published") {
    return state.file;
  }
  throw cancelledError();
};

/**
 * Sends `blob` to the begun upload at `path` and finishes it, round after
 * round while a finish finds a chunk missing; answers its ID once core
 * published it, and cancels it when `hooks.cancel` aborts.
 */
const transfer = async (
  requests: FileRequests,
  path: string,
  blob: Blob,
  begun: UploadState,
  { cancel, onProgress }: UploadHooks
): Promise<string> => {
  /**
   * The chunks core holds. Cancelling stops the question at once, so the
   * cancellation reaches core under the same upload.
   */
  const held = async (): Promise<Set<number>> => {
    const { received } = await requests.stateAt(path, {}, cancel);
    return new Set(received);
  };

  /**
   * Sends chunk `index`, once: a lost one is resumed from what core holds
   * (`sendMissing`). A chunk that still lands is core's to keep or drop
   * (write-once).
   */
  const sendChunk = async (index: number): Promise<void> => {
    const bytes = await blob
      .slice(index * fileLimits.chunkBytes, (index + 1) * fileLimits.chunkBytes)
      .arrayBuffer();
    await requests.attempt(
      `${path}/chunks/${index}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/octet-stream",
          [fileChunkHashHeader]: await sha256Of(bytes),
        },
        body: bytes,
      },
      async (response) => {
        await response.arrayBuffer();
      },
      { cancel, bounded: true }
    );
  };

  /**
   * Sends the chunks core doesn't hold, one at a time, resuming from what
   * core holds after a lost one. False once cancelled.
   */
  const sendMissing = async (holding: Set<number>): Promise<boolean> => {
    let holds = holding;
    let lost = 0;
    for (let index = 0; index < chunksOf(blob.size); index += 1) {
      if (cancel.aborted) {
        return false;
      }
      if (!holds.has(index)) {
        onProgress({
          phase: "uploading",
          bytesUploaded: Math.min(
            blob.size,
            holds.size * fileLimits.chunkBytes
          ),
          bytesTotal: blob.size,
        });
        try {
          // oxlint-disable-next-line no-await-in-loop -- one chunk at a time: backpressure
          await sendChunk(index);
          holds.add(index);
          // Progress: losses before it don't count against the next one.
          lost = 0;
        } catch (error) {
          if (cancel.aborted) {
            return false;
          }
          lost += 1;
          if (!isLost(error) || lost >= attempts) {
            throw error;
          }
          // oxlint-disable-next-line no-await-in-loop -- backing off, then resuming
          await sleep(waitAfterLoss(error, lost), cancel);
          try {
            const before = holds.size;
            // oxlint-disable-next-line no-await-in-loop -- resumed from what core holds
            holds = await held();
            // Core holds more than before (the chunk whose answer was
            // lost among them): progress, as a chunk answered is.
            if (holds.size > before) {
              lost = 0;
            }
          } catch (heldError) {
            if (cancel.aborted) {
              return false;
            }
            throw heldError;
          }
          index = -1;
        }
      }
    }
    return true;
  };

  /**
   * Asks core to check and publish the upload; cancelling meanwhile asks
   * core to cancel it as well, and core, which takes one after the other,
   * says which came first: the file when publication did, a
   * `file.cancelled` refusal when the cancellation did. Once cancelled,
   * the cancellation's answer settles it, the finish's own answer (which
   * may never come) consumed whenever it does.
   */
  const finishing = async (): Promise<string> => {
    const { promise: abortSeen, resolve: seeAbort } =
      Promise.withResolvers<"cancelled">();
    // The cancellation's outcome as a settled result, so a refusal no one
    // awaits yet is never unhandled.
    let cancelling: Promise<{ file: string } | { error: unknown }> | undefined;
    const onAbort = (): void => {
      cancelling = (async () => {
        try {
          return { file: await cancelled(requests, path) };
        } catch (error) {
          return { error };
        }
      })();
      seeAbort("cancelled");
    };
    cancel.addEventListener("abort", onAbort, { once: true });
    if (cancel.aborted) {
      onAbort();
    }
    const finish = (async (): Promise<
      { state: UploadState } | { error: unknown }
    > => {
      try {
        return {
          state: await requests.stateAt(`${path}/finish`, { method: "POST" }),
        };
      } catch (error) {
        return { error };
      }
    })();
    const first = await Promise.race([finish, abortSeen]);
    cancel.removeEventListener("abort", onAbort);
    if (cancelling !== undefined) {
      const outcome = await cancelling;
      if ("error" in outcome) {
        throw outcome.error;
      }
      return outcome.file;
    }
    if (first === "cancelled") {
      throw cancelledError();
    }
    if ("state" in first && first.state.state === "published") {
      return first.state.file;
    }
    if ("error" in first && first.error instanceof Error) {
      throw first.error;
    }
    throw cancelledError();
  };

  let holding = new Set(begun.received);
  for (let round = 1; ; round += 1) {
    if (
      cancel.aborted ||
      // oxlint-disable-next-line no-await-in-loop -- a round after a finish found chunks missing
      !(await sendMissing(holding))
    ) {
      // oxlint-disable-next-line no-await-in-loop -- once, then out
      return await cancelled(requests, path);
    }
    onProgress({
      phase: "verifying",
      bytesUploaded: blob.size,
      bytesTotal: blob.size,
    });
    try {
      // oxlint-disable-next-line no-await-in-loop -- once all chunks are in
      return await finishing();
    } catch (error) {
      if (codeOf(error) !== "file.incomplete" || round >= attempts) {
        throw error;
      }
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- resumed from what core holds
      holding = await held();
    } catch (error) {
      // Cancelled meanwhile: the next round sends the cancellation.
      if (!cancel.aborted) {
        throw error;
      }
    }
  }
};

/**
 * Uploads `blob` as `name` through `resource`, resuming what breaks under
 * the same upload; answers its ID once core published it.
 */
export const upload = async (
  requests: FileRequests,
  resource: string,
  blob: Blob,
  name: string,
  hooks: UploadHooks
): Promise<string> => {
  const type = uploadable(blob, name);
  if (hooks.cancel.aborted) {
    throw cancelledError();
  }
  // A start sent again after a lost answer finds the upload it made: the
  // key is this upload's, the same however often it is sent.
  const start: ChannelInit = {
    method: "POST",
    json: {
      name,
      type,
      size: blob.size,
      sha256: await sha256Of(await blob.arrayBuffer()),
      key: freshKey(),
    },
  };
  const uploads = `${requests.base(resource)}/uploads`;
  // Cancelled before any start was sent: no upload could have begun.
  if (hooks.cancel.aborted) {
    throw cancelledError();
  }
  let begun: UploadState;
  try {
    begun = await requests.stateAt(uploads, start, hooks.cancel);
  } catch (error) {
    if (!hooks.cancel.aborted) {
      throw error;
    }
    // Cancelled while starting: the start may have reached core, so it is
    // sent again under its key to find the upload it made, which is then
    // cancelled. Cancelled is said only once core says so: should finding
    // it fail, that failure is the answer, since an upload may hold a
    // place until it expires (`fileLimits.uploadMs`).
    const found = await requests.stateAt(uploads, start);
    return await cancelled(requests, `${uploads}/${found.file}`);
  }
  const path = `${uploads}/${begun.file}`;
  try {
    return await transfer(requests, path, blob, begun, hooks);
  } catch (error) {
    if (hooks.cancel.aborted) {
      throw error;
    }
    // Failed for good after its start: cancelled, so it holds none of the
    // person's open uploads until it expires. Its file when core says
    // publication came first (a finish whose answer was lost); otherwise
    // `error`, also when the cancellation couldn't be sent.
    try {
      return await cancelled(requests, path);
    } catch {
      throw error;
    }
  }
};
