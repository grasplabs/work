import { describe, expect, it, vi } from "vite-plus/test";

import { channelFiles, fileChannel } from "../src/app/page/file-channel.ts";

// A frame's own file channel, at its App's address (file-channel.ts): a
// preview only within its bound, and a stalled body given up on, on a
// clock the test moves. A download is Grasp's page's (web's
// page-saves.ts), tried in e2e/page-attacks.e2e.ts; core's side is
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

/** `promise`'s outcome, its value or its error, once it settles. */
const settled = async (
  promise: Promise<unknown>
): Promise<{ value: unknown } | { error: unknown }> => {
  try {
    return { value: await promise };
  } catch (error) {
    return { error };
  }
};

/** A file ID as core mints them. */
const fileId = "00000000-0000-4000-8000-000000000001";

/** A save Grasp's page refuses: what a read needs none of. */
const unasked = async (): Promise<void> => {
  await Promise.resolve();
  throw new Error("Nobody asked.");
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

  it("uploads a file as the type its name says where the browser says none a file may be", async () => {
    const started: unknown[] = [];
    const channel = fileChannel(async (path, { body }) => {
      if (path.endsWith("/uploads")) {
        started.push(typeof body === "string" ? JSON.parse(body) : body);
      }
      return await Promise.resolve(
        Response.json({ file: fileId, state: "published", received: [0] })
      );
    });
    const hooks = {
      cancel: new AbortController().signal,
      onProgress: () => {
        // Nobody follows it.
      },
    };
    const uploaded = async (name: string, type: string) =>
      await settled(
        channel.upload("attachments", new Blob(["a,b"], { type }), name, hooks)
      );

    // Firefox on Windows says a CSV file is Excel's.
    await uploaded("People.CSV", "application/vnd.ms-excel");
    await uploaded("notes.csv", "text/plain");
    const refused = await uploaded("People.xls", "application/vnd.ms-excel");
    const nameless = await uploaded("csv", "");

    expect({ started, refused, nameless }).toMatchObject({
      started: [
        { name: "People.CSV", type: "text/csv" },
        { name: "notes.csv", type: "text/plain" },
      ],
      refused: { error: { code: "file.type_unsupported" } },
      nameless: { error: { code: "file.type_unsupported" } },
    });
  });

  it("gives up a file's bytes once they stop coming, however long they kept coming", async () => {
    vi.useFakeTimers();
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
      // Bytes that keep coming, past the stall's time in all: read to the end.
      const steady = await tricklingChannel(6, stallMs / 2).preview(
        "attachments",
        "file"
      );
      const reader = steady.body?.getReader();
      if (reader === undefined) {
        throw new Error("No body.");
      }
      readers.push(reader);
      const arrived: number[] = [];
      while (arrived.length < 6) {
        const piece = reader.read();
        // oxlint-disable-next-line no-await-in-loop -- the clock moves one piece at a time
        await vi.advanceTimersByTimeAsync(stallMs / 2);
        // oxlint-disable-next-line no-await-in-loop -- piece after piece
        const { value } = await piece;
        arrived.push(...(value ?? []));
      }
      // Read all it needs: cancelled, which stops its watch and its bytes.
      await reader.cancel();
      // Bytes that stop coming: the read fails rather than waiting forever.
      const stalled = await tricklingChannel(1, 10).preview(
        "attachments",
        "file"
      );
      const outcome = settled(stalled.blob());
      await vi.advanceTimersByTimeAsync(stallMs * 3);
      expect({ arrived, stalled: "error" in (await outcome) }).toStrictEqual({
        arrived: [1, 2, 3, 4, 5, 6],
        stalled: true,
      });
    } finally {
      // Whatever failed first, no body's interval goes on after the test.
      await Promise.allSettled(
        readers.map(async (reader) => {
          await reader.cancel();
        })
      );
      vi.useRealTimers();
    }
  });
});
