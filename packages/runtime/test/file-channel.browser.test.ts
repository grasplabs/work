import { describe, expect, it, vi } from "vite-plus/test";

import { channelFiles, fileChannel } from "../src/app/file-channel.ts";

// A frame's own file channel, at its App's address (file-channel.ts): a
// preview only within its bound, a stalled body given up on, and no save
// for a download stopped while its bytes came. Core's side is
// app-files-*.test.ts's in core.

/** How long a transfer waits for bytes in these tests, in ms. */
const stallMs = 100;

/**
 * A file channel whose core sends a file's bytes as `pieces`, one every
 * `everyMs`, then keeps the connection open sending nothing: as a browser
 * connection does that stalls, stopped only by the request's signal.
 */
const tricklingChannel = (pieces: number, everyMs: number) =>
  fileChannel(async (_path, init) => {
    const { signal } = init;
    let sent = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        timer = setInterval(() => {
          if (sent < pieces) {
            sent += 1;
            controller.enqueue(new Uint8Array([sent]));
          }
        }, everyMs);
        signal?.addEventListener("abort", () => {
          clearInterval(timer);
          controller.error(signal.reason);
        });
      },
      cancel: () => {
        clearInterval(timer);
      },
    });
    return await Promise.resolve(new Response(body));
  }, stallMs);

/** `promise`'s outcome, or "still waiting" after `ms`. */
const within = async (promise: Promise<unknown>, ms: number) => {
  const { promise: late, resolve } = Promise.withResolvers<string>();
  const timer = setTimeout(() => {
    resolve("still waiting");
  }, ms);
  try {
    return await Promise.race([
      (async () => {
        try {
          return { value: await promise };
        } catch (error) {
          return { error };
        }
      })(),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** A file ID as core mints them. */
const fileId = "00000000-0000-4000-8000-000000000001";

/** No act of the person's to save for: what a read needs none of. */
const unasked = (): null => null;

/** A save as the frame's start-up script hands one: here, saving nothing. */
const save = (): void => {
  // Nothing to save: a test asks only whether a URL was made for it.
};

/** The start of a PNG declaring `width` by `height` pixels. */
const pngOf = (width: number, height: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.set(
    Array.from("IHDR", (letter) => letter.codePointAt(0) ?? 0),
    12
  );
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};

/** A file channel whose core holds one small PNG, `image`. */
const imageChannel = (image: Uint8Array<ArrayBuffer>) =>
  fileChannel(async (path) => {
    if (path.endsWith("/preview")) {
      return await Promise.resolve(new Response(image));
    }
    return Response.json({
      id: fileId,
      name: "photo.png",
      mimeType: "image/png",
      size: image.length,
    });
  });

describe("a frame's own file channel", () => {
  it("previews an image only while the pixels its header declares are within the bound", async () => {
    const previews = await Promise.all(
      [pngOf(640, 480), pngOf(100_000, 100_000)].map(async (image) => {
        const { preview } = await channelFiles(
          imageChannel(image),
          unasked
        ).read("attachments", fileId);
        return preview instanceof Blob;
      })
    );
    expect(previews).toStrictEqual([true, false]);
  });

  it("gives up a file's bytes once they stop coming, however long they kept coming", async () => {
    // Bytes that keep coming, past the stall's time in all: read to the end.
    const steady = tricklingChannel(6, stallMs / 2);
    const response = await steady.content("attachments", "file");
    const kept = await within(
      // Six pieces, then nothing: the read ends once nothing more comes.
      (async () => {
        const reader = response.body?.getReader();
        const arrived: number[] = [];
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop -- piece after piece
          const piece = await reader?.read();
          if (piece === undefined || piece.done) {
            return arrived;
          }
          arrived.push(...piece.value);
          if (arrived.length === 6) {
            return arrived;
          }
        }
      })(),
      2000
    );
    expect(kept).toStrictEqual({ value: [1, 2, 3, 4, 5, 6] });
    // Bytes that stop coming: the read fails rather than waiting forever.
    const stalled = tricklingChannel(1, 10);
    const stopping = await stalled.content("attachments", "file");
    const outcome = await within(stopping.blob(), 2000);
    expect(typeof outcome === "object" && "error" in outcome).toBeTruthy();
  });

  it("starts no save for a download stopped while its bytes were assembled", async () => {
    const assembling = Promise.withResolvers<null>();
    const stopped = Promise.withResolvers<null>();
    const channel = fileChannel(async (path) => {
      if (!path.endsWith("/content")) {
        return Response.json({
          id: fileId,
          name: "notes.pdf",
          mimeType: "application/pdf",
          size: 2,
        });
      }
      assembling.resolve(null);
      // Its bytes end only once the download was stopped.
      const body = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          controller.enqueue(new Uint8Array([1]));
          await stopped.promise;
          controller.enqueue(new Uint8Array([2]));
          controller.close();
        },
      });
      return await Promise.resolve(new Response(body));
    });
    const saved = vi.spyOn(URL, "createObjectURL");
    const stop = new AbortController();
    try {
      // Asked for: the frame's start-up script hands it a save.
      const downloading = channelFiles(channel, () => save).download(
        "attachments",
        fileId,
        stop.signal
      );
      await assembling.promise;
      stop.abort();
      stopped.resolve(null);
      await expect(downloading).rejects.toBeDefined();
      // Its bytes all came, after the stop: no URL was made to save them.
      expect(saved).toHaveBeenCalledTimes(0);
    } finally {
      saved.mockRestore();
    }
  });
});
