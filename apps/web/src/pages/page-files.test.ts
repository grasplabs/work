import { fileChannel } from "@grasp-os/runtime/host";
import { fileLimits } from "@grasp-os/shared/app-file-limits";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { frameGesture, openFilePort } from "./page-files.ts";

// The page's side of a page's file port: whatever the frame sends is
// answered, a call the page won't make with a coded refusal, so the
// frame's caller never waits on a message the page dropped.

/**
 * A file channel whose core answers what each file is (a PDF, so nothing
 * is previewed) once `release` is called, counting the requests it holds.
 */
const heldChannel = () => {
  const { promise: released, resolve: release } = Promise.withResolvers<null>();
  const asked: string[] = [];
  const seen = { now: 0, most: 0, asked };
  const channel = fileChannel({
    app: "app",
    lease: "lease",
    person: async () => await Promise.resolve("person"),
    fetch: async (path) => {
      const file = path.split("/").at(-1) ?? "";
      seen.asked.push(file);
      seen.now += 1;
      seen.most = Math.max(seen.most, seen.now);
      await released;
      seen.now -= 1;
      return Response.json({
        id: file,
        name: "notes.pdf",
        mimeType: "application/pdf",
        size: 1,
      });
    },
  });
  return {
    channel,
    seen,
    release: () => {
      release(null);
    },
  };
};

/** How long a transfer waits for bytes in these tests, in ms. */
const stallMs = 100;

/**
 * A file channel whose core sends a file's bytes as `pieces`, one every
 * `everyMs`, then keeps the connection open sending nothing: as a browser
 * connection does that stalls, stopped only by the request's signal.
 */
const tricklingChannel = (pieces: number, everyMs: number) =>
  fileChannel({
    app: "app",
    lease: "lease",
    person: async () => await Promise.resolve("person"),
    chunkMs: stallMs,
    fetch: async (_path, init) => {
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
    },
  });

/** `promise`'s outcome, or "still waiting" after `ms`. */
const within = async (promise: Promise<unknown>, ms: number) => {
  const { promise: late, resolve } = Promise.withResolvers<string>();
  const timer = setTimeout(() => {
    resolve("still waiting");
  }, ms);
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** A refusal the page sends the frame, as far as a test reads it. */
const refusalSchema = z.object({
  type: z.string(),
  call: z.number(),
  error: z.object({ code: z.string() }),
});

/**
 * A count of what happened, and a wait until it reaches a number: a port
 * delivers in order but takes its own time, so a test waits on what it
 * needs to have happened, never on a time.
 */
const counted = () => {
  const seen = { count: 0 };
  const waiting: { at: number; reached: (value: null) => void }[] = [];
  return {
    add: () => {
      seen.count += 1;
      for (const { at, reached } of waiting) {
        if (seen.count >= at) {
          reached(null);
        }
      }
    },
    reached: async (at: number): Promise<void> => {
      const { promise, resolve } = Promise.withResolvers<null>();
      waiting.push({ at, reached: resolve });
      if (seen.count >= at) {
        resolve(null);
      }
      await promise;
    },
  };
};

/**
 * The frame's end of a port the page answers through `channel`, admitting
 * a download as `take` says.
 */
const frameOf = (
  channel: ReturnType<typeof fileChannel>,
  take?: () => boolean
) => {
  const { port1: port, port2: page } = new MessageChannel();
  const close = openFilePort(page, channel, take);
  const answers: unknown[] = [];
  const answered = counted();
  port.addEventListener("message", (event: MessageEvent<unknown>) => {
    answers.push(event.data);
    answered.add();
  });
  port.start();
  return {
    post: (message: unknown) => {
      port.postMessage(message);
    },
    answers,
    /** Resolves once the frame has had `count` answers. */
    answered: answered.reached,
    close: () => {
      close();
      port.close();
    },
  };
};

/** Call `call`'s file: an ID as core mints them. */
const fileOf = (call: number): string =>
  `00000000-0000-4000-8000-${String(call).padStart(12, "0")}`;

const read = (call: number) => ({
  type: "read",
  call,
  resource: "attachments",
  file: fileOf(call),
});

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
  fileChannel({
    app: "app",
    lease: "lease",
    person: async () => await Promise.resolve("person"),
    fetch: async (path) => {
      if (path.endsWith("/preview")) {
        return await Promise.resolve(new Response(image));
      }
      return Response.json({
        id: path.split("/").at(-1) ?? "",
        name: "photo.png",
        mimeType: "image/png",
        size: image.length,
      });
    },
  });

describe("a page's file port", () => {
  it("previews an image only while the pixels its header declares are within the bound", async () => {
    const previews: unknown[] = [];
    for (const image of [pngOf(640, 480), pngOf(100_000, 100_000)]) {
      const frame = frameOf(imageChannel(image));
      try {
        frame.post(read(1));
        // oxlint-disable-next-line no-await-in-loop -- one image at a time
        await expect
          .poll(() => frame.answers.length, { timeout: 2000 })
          .toBe(1);
        const [answer] = frame.answers;
        previews.push(
          typeof answer === "object" &&
            answer !== null &&
            "preview" in answer &&
            answer.preview instanceof Blob
        );
      } finally {
        frame.close();
      }
    }
    expect(previews).toStrictEqual([true, false]);
  });

  it("reads more files than transfers at once in turn, never refusing an ordinary list, and never starts one stopped while it waited", async () => {
    const { channel, seen, release } = heldChannel();
    const frame = frameOf(channel);
    try {
      // Twenty attachments, each read by its own reader; the last unmounts
      // while it waits.
      for (let call = 1; call <= 20; call += 1) {
        frame.post(read(call));
      }
      frame.post({ type: "stop", call: 20 });
      // An upload cancelled while it waits is answered as cancelled.
      frame.post({
        type: "upload",
        call: 21,
        resource: "attachments",
        file: new Blob(["notes"], { type: "text/plain" }),
        name: "notes.txt",
      });
      frame.post({ type: "cancel", call: 21 });
      // Answered once the ports deliver both messages, however slowly.
      await expect
        .poll(() => frame.answers, { timeout: 2000 })
        .toMatchObject([
          { type: "failed", call: 21, error: { code: "file.cancelled" } },
        ]);
      release();
      await expect.poll(() => frame.answers.length, { timeout: 2000 }).toBe(20);
      expect(frame.answers.slice(1)).toMatchObject(
        Array.from({ length: 19 }, () => ({ type: "read" }))
      );
      expect(seen.most).toBe(fileLimits.frameTransfers);
      expect(seen.asked).not.toContain(fileOf(20));
    } finally {
      frame.close();
    }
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

  it("downloads only what the person asked for in this frame, one per click, and again once that click's activation can't last", async () => {
    const { channel, release } = heldChannel();
    const self = {};
    const clock = { now: 0, active: false };
    const gesture = frameGesture(self, {
      events: new EventTarget(),
      active: () => clock.active,
      focused: () => self,
      now: () => clock.now,
    });
    // Each download the page decided, admitted or refused, as it decides.
    const decided = counted();
    const frame = frameOf(channel, () => {
      decided.add();
      return gesture.take();
    });
    const download = (call: number) => ({
      type: "download",
      call,
      resource: "attachments",
      file: fileOf(call),
    });
    try {
      // Not asked for: no activation.
      frame.post(download(1));
      await decided.reached(1);
      // A click in the frame: the first of two made at once is admitted.
      clock.active = true;
      frame.post(download(2));
      frame.post(download(3));
      await decided.reached(3);
      // The person clicks on: that click is spent until it can't last.
      clock.now += 4999;
      frame.post(download(4));
      await decided.reached(4);
      clock.now += 1;
      frame.post(download(5));
      await decided.reached(5);
      // Admitted downloads answer only once released: what answered is
      // what was refused, each refusal sent as its download was decided.
      await frame.answered(3);
      expect(
        frame.answers.map((answer) => {
          const { type, call, error } = refusalSchema.parse(answer);
          return [type, call, error.code];
        })
      ).toStrictEqual([
        ["failed", 1, "file.gesture_required"],
        ["failed", 3, "file.gesture_required"],
        ["failed", 4, "file.gesture_required"],
      ]);
    } finally {
      release();
      frame.close();
      gesture.close();
    }
  });

  it("starts no save for a download whose page stopped it while its bytes were assembled", async () => {
    const { promise: assembling, resolve: haveAssembling } =
      Promise.withResolvers<null>();
    const { promise: stopping, resolve: haveStopping } =
      Promise.withResolvers<null>();
    const { promise: stopped, resolve: haveStopped } =
      Promise.withResolvers<null>();
    const channel = fileChannel({
      app: "app",
      lease: "lease",
      person: async () => await Promise.resolve("person"),
      fetch: async (path, init) => {
        if (!path.endsWith("/content")) {
          return Response.json({
            id: path.split("/").at(-2) ?? "",
            name: "notes.pdf",
            mimeType: "application/pdf",
            size: 2,
          });
        }
        // The page's stop reaches its request as the request's signal.
        init.signal?.addEventListener("abort", () => {
          haveStopping(null);
        });
        haveAssembling(null);
        // Its bytes end only once the page stopped the download.
        const body = new ReadableStream<Uint8Array>({
          start: async (controller) => {
            controller.enqueue(new Uint8Array([1]));
            await stopped;
            controller.enqueue(new Uint8Array([2]));
            controller.close();
          },
        });
        return await Promise.resolve(new Response(body));
      },
    });
    const saved = vi.spyOn(URL, "createObjectURL");
    const frame = frameOf(channel, () => true);
    try {
      frame.post({
        type: "download",
        call: 1,
        resource: "attachments",
        file: fileOf(1),
      });
      await assembling;
      frame.post({ type: "stop", call: 1 });
      await stopping;
      haveStopped(null);
      // The page answers the call once its download is over, however it
      // ended: after its bytes came and whatever it did with them.
      await frame.answered(1);
      // Its bytes all came, after the stop: no URL was made to save them.
      expect(saved).toHaveBeenCalledTimes(0);
    } finally {
      saved.mockRestore();
      frame.close();
    }
  });

  it("counts a click elsewhere on the page for no frame, though the frame focuses itself, for as long as it can last", () => {
    const events = new EventTarget();
    const frame = {};
    const page: { active: boolean; focused: unknown; now: number } = {
      active: false,
      focused: null,
      now: 0,
    };
    const gesture = frameGesture(frame, {
      events,
      active: () => page.active,
      focused: () => page.focused,
      now: () => page.now,
    });
    try {
      // A click inside the frame: the page has activation, the frame focus.
      page.active = true;
      page.focused = frame;
      const inFrame = gesture.take();
      // A click on the page itself, then the frame takes focus.
      page.focused = null;
      events.dispatchEvent(new Event("pointerdown"));
      page.focused = frame;
      page.now += 4000;
      const borrowed = gesture.take();
      // That click's activation is over; a click in the frame counts again.
      page.now += 1000;
      expect([inFrame, borrowed, gesture.take()]).toStrictEqual([
        true,
        false,
        true,
      ]);
    } finally {
      gesture.close();
    }
  });

  it("counts activation for a download only while the frame has the focus", () => {
    const frame = {};
    const page: { active: boolean; focused: unknown } = {
      active: false,
      focused: {},
    };
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => page.active,
      focused: () => page.focused,
      now: () => 0,
    });
    try {
      // Activation from no input of the page's own: only focus decides.
      page.active = true;
      const elsewhere = gesture.take();
      page.focused = frame;
      expect([elsewhere, gesture.take()]).toStrictEqual([false, true]);
    } finally {
      gesture.close();
    }
  });

  it("counts the click that opened a frame for none of its downloads, however soon the person clicks on in the frame", () => {
    const frame = {};
    const page = { now: 0 };
    // The page has activation as the frame opens, which then takes focus,
    // and the person's clicks in the frame keep the page's going.
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => true,
      focused: () => frame,
      now: () => page.now,
    });
    try {
      const opening = gesture.take();
      page.now += 2000;
      const soon = gesture.take();
      page.now += 3000;
      expect([opening, soon, gesture.take()]).toStrictEqual([
        false,
        false,
        true,
      ]);
    } finally {
      gesture.close();
    }
  });

  it("counts no frame's click while another page frame is mounted, until it is gone", () => {
    const mounted = new Set<object>();
    const frame = {};
    const page = {
      events: new EventTarget(),
      focused: () => frame,
      now: () => 10_000,
      mounted,
    };
    let active = false;
    // Mounted before the page had activation: no opening click to wait out.
    const gesture = frameGesture(frame, { ...page, active: () => active });
    const other = frameGesture({}, { ...page, active: () => active });
    try {
      active = true;
      const withTwo = gesture.take();
      other.close();
      expect([withTwo, gesture.take()]).toStrictEqual([false, true]);
    } finally {
      gesture.close();
      other.close();
    }
  });

  it("spends one click on one download or one link, never both", () => {
    const frame = {};
    let now = 0;
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => true,
      focused: () => frame,
      now: () => now,
      mounted: new Set(),
    });
    try {
      // Past the click that opened the frame.
      now += 5000;
      // The download's port and the link's take from the same gesture.
      const download = gesture.take();
      const link = gesture.take();
      expect([download, link]).toStrictEqual([true, false]);
    } finally {
      gesture.close();
    }
  });

  it("refuses a call past the transfers and the queue", async () => {
    const { channel, release } = heldChannel();
    const frame = frameOf(channel);
    const most = fileLimits.frameTransfers + fileLimits.frameQueued;
    try {
      for (let call = 1; call <= most + 1; call += 1) {
        frame.post(read(call));
      }
      // The first answer: every call before it runs or waits, held.
      await frame.answered(1);
      expect(frame.answers).toMatchObject([
        { type: "failed", call: most + 1, error: { code: "file.busy" } },
      ]);
    } finally {
      release();
      frame.close();
    }
  });

  it("refuses a call it won't make by its number, and drops what names none", async () => {
    const { port1: port, port2: page } = new MessageChannel();
    const close = openFilePort(page);
    const answers: unknown[] = [];
    const { promise: answered, resolve } = Promise.withResolvers<unknown>();
    port.addEventListener("message", (event) => {
      answers.push(event.data);
      resolve(event.data);
    });
    port.start();
    try {
      // Nothing that names a call; then a file ID core couldn't have minted.
      port.postMessage({ type: "nothing", resource: "attachments" });
      port.postMessage({
        type: "delete",
        call: 3,
        resource: "attachments",
        file: "missing",
      });
      await expect(answered).resolves.toMatchObject({
        type: "failed",
        call: 3,
        error: { code: "file.invalid" },
      });
      expect(answers).toHaveLength(1);
    } finally {
      close();
      port.close();
    }
  });
});
