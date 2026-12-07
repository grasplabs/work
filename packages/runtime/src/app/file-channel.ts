import {
  fileLimits,
  fitsPreview,
  isPreviewable,
} from "@grasp-os/shared/app-file-limits";
import type { FileDescription } from "@grasp-os/shared/app-file-limits";

import { readDescription } from "./file-answers.ts";
import { bodyOf, fileRequests } from "./file-requests.ts";
import type { CoreFetch } from "./file-requests.ts";
import type { FileTransport } from "./file-transport.ts";
import { upload } from "./file-upload.ts";
import type { UploadHooks } from "./file-upload.ts";

// A frame's side of core's file channel (core's app-file-route.ts), at its
// App's own address: how the session client in the frame moves files, each
// request over the frame's own link (frame-link.ts), with the mark of the
// build it runs, for the person the address's cookie names. An upload is
// file-upload.ts's.

/** A file's body, as core's response: its reader's to stream. */
const unread = async (response: Response): Promise<Response> =>
  await Promise.resolve(response);

/**
 * The file channel of a frame whose requests `fetch` sends (see the
 * header), each given up on after `chunkMs` (`fileLimits.chunkSendMs`
 * unless given) without its answer.
 */
export const fileChannel = (fetch: CoreFetch, chunkMs?: number) => {
  const requests = fileRequests(
    chunkMs === undefined ? { fetch } : { fetch, chunkMs }
  );
  const { base, sendAgain } = requests;
  /** The path of file `file` of `resource`. */
  const fileAt = (resource: string, file: string): string =>
    `${base(resource)}/files/${encodeURIComponent(file)}`;

  return {
    /**
     * Uploads `blob` as `name` through `resource`, resuming what breaks
     * under the same upload; answers its ID once core published it.
     */
    upload: async (
      resource: string,
      blob: Blob,
      name: string,
      hooks: UploadHooks
    ): Promise<string> => await upload(requests, resource, blob, name, hooks),
    /** What file `file` is, if the person may read it. */
    describe: async (
      resource: string,
      file: string,
      signal?: AbortSignal
    ): Promise<FileDescription> =>
      await sendAgain(
        fileAt(resource, file),
        {},
        async (response) => readDescription(await bodyOf(response)),
        { cancel: signal, bounded: true }
      ),
    /**
     * The bytes of file `file`, a previewable image, for the frame to
     * show: audited as a preview, never as a download.
     */
    preview: async (
      resource: string,
      file: string,
      signal?: AbortSignal
    ): Promise<Response> =>
      await sendAgain(`${fileAt(resource, file)}/preview`, {}, unread, {
        cancel: signal,
        bounded: "progress",
      }),
    /** Deletes file `file`, under the caller's key if any. */
    delete: async (
      resource: string,
      file: string,
      idempotencyKey?: string,
      signal?: AbortSignal
    ): Promise<void> => {
      await sendAgain(
        `${fileAt(resource, file)}/delete`,
        {
          method: "POST",
          json: idempotencyKey === undefined ? {} : { idempotencyKey },
        },
        async (response) => {
          await response.arrayBuffer();
        },
        { cancel: signal, bounded: true }
      );
    },
  };
};

/** One frame's file channel. */
export type FileChannel = ReturnType<typeof fileChannel>;

/**
 * The session client's file transport over `channel`: a preview read only
 * for a type that may be previewed, within the preview's bound; a
 * download Grasp's page's alone (`save`, page-bridge.ts), which the frame
 * only asks for: the page decides whether the person asked, and saves
 * the file where nothing of the frame's reaches it.
 */
export const channelFiles = (
  channel: FileChannel,
  save: (resource: string, file: string) => Promise<void>
): FileTransport => ({
  upload: channel.upload,
  read: async (resource, file, signal) => {
    const description = await channel.describe(resource, file, signal);
    if (!isPreviewable(description.mimeType, description.size)) {
      return { description, preview: null };
    }
    const response = await channel.preview(resource, file, signal);
    const preview = await response.blob();
    // Within the bound in bytes, and in pixels as its header declares
    // them: a small file can decode to an image too large for the tab.
    const fits =
      preview.size <= fileLimits.previewBytes &&
      fitsPreview(
        description.mimeType,
        new Uint8Array(await preview.arrayBuffer())
      );
    return { description, preview: fits ? preview : null };
  },
  download: async (resource, file, signal) => {
    signal?.throwIfAborted();
    await save(resource, file);
  },
  delete: channel.delete,
});
