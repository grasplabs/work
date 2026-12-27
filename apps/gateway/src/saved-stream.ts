import { errorFields, log } from "@grasp-os/shared/log";

/**
 * What `bucket` keeps under `key`, or null for none, or when the bucket
 * fails now: it is only a cache, so what it holds is then got again.
 */
export const keptIn = async (
  bucket: R2Bucket,
  key: string
): Promise<R2ObjectBody | null> => {
  try {
    return await bucket.get(key);
  } catch (error) {
    log.warn("gateway.cache_failed", errorFields(error));
    return null;
  }
};

/**
 * `source`, which says it is `length` bytes long, passed on as it is read
 * and saved at the same pace, never held whole (the gateway also carries
 * connect and mail): each part written to the copy `save` takes (a stream
 * of exactly `length` bytes, as R2 needs to take one) first, while it
 * takes them, so both move at the pace of the slower and the reader sees
 * the bytes from the first. The saved copy is only a cache: a save that
 * fails (`save` throws) stops the copy into it, never the reader's. A
 * source that ends short of or past `length` ends the reader's copy with
 * an error (`who` sent so many of `length` bytes), never as a short whole,
 * and leaves the save short, so nothing is kept; as does a reader that
 * stops part-way, which stops the source. The save is waited for with
 * `waitUntil`, past the answer.
 */
export const streamAndSave = ({
  source,
  length,
  who,
  save,
  waitUntil,
}: {
  source: ReadableStream<unknown>;
  length: number;
  who: string;
  save: (copy: ReadableStream<Uint8Array>) => Promise<void>;
  waitUntil: (promise: Promise<unknown>) => void;
}): ReadableStream<Uint8Array> => {
  const { readable, writable } = new FixedLengthStream(length);
  const toSave = writable.getWriter();
  let saving = true;
  const putting = async (): Promise<void> => {
    try {
      await save(readable);
    } catch (error) {
      saving = false;
      try {
        await toSave.abort(error);
      } catch {
        // Ended already.
      }
    }
  };
  waitUntil(putting());
  /** `step` on the saved copy, while it still takes them. */
  const saved = async (step: () => Promise<void>): Promise<void> => {
    if (saving) {
      try {
        await step();
      } catch {
        saving = false;
      }
    }
  };
  const reader = source.getReader();
  let passedOn = 0;
  let cancelled = false;
  // The last byte of a `length`-byte stream is written to `toSave` only
  // once EOF is seen: FixedLengthStream commits to R2 as soon as its
  // final byte lands, so holding 1 byte stops an overlong stream from
  // being kept before its trailing chunk is read.
  let tail: Uint8Array | undefined;
  /** Reads until a non-empty chunk or EOF (skipping zero-length byte chunks). */
  const readNonEmpty = async (): Promise<ReadableStreamReadResult<unknown>> => {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- skip empty byte chunks
      const next = await reader.read();
      if (
        next.done ||
        !(next.value instanceof Uint8Array) ||
        next.value.byteLength > 0
      ) {
        return next;
      }
    }
  };
  return new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        let next: ReadableStreamReadResult<unknown>;
        try {
          next = await readNonEmpty();
        } catch (error) {
          if (cancelled) {
            return;
          }
          await saved(async () => {
            await toSave.abort(error);
          });
          throw error;
        }
        // Per WHATWG Streams, `reader.cancel()` resolves a pending `read()`
        // with `{ done: true }` before `cancel()` finishes: never mistake it
        // for genuine upstream EOF.
        if (cancelled) {
          return;
        }
        if (next.done) {
          if (passedOn !== length) {
            const short = new Error(
              `${who} sent ${passedOn} of ${length} bytes.`
            );
            await saved(async () => {
              await toSave.abort(short);
            });
            controller.error(short);
            return;
          }
          const last = tail;
          tail = undefined;
          await saved(async () => {
            if (last !== undefined) {
              await toSave.write(last);
            }
            await toSave.close();
          });
          if (!cancelled) {
            controller.close();
          }
          return;
        }
        const part: unknown = next.value;
        if (!(part instanceof Uint8Array)) {
          const invalid = new TypeError(`${who} sent a non-byte chunk.`);
          try {
            await reader.cancel(invalid);
          } catch {
            // Ended already.
          }
          await saved(async () => {
            await toSave.abort(invalid);
          });
          if (!cancelled) {
            controller.error(invalid);
          }
          return;
        }
        passedOn += part.byteLength;
        if (passedOn > length) {
          const long = new Error(`${who} sent more than ${length} bytes.`);
          try {
            await reader.cancel(long);
          } catch {
            // Ended already.
          }
          await saved(async () => {
            await toSave.abort(long);
          });
          if (!cancelled) {
            controller.error(long);
          }
          return;
        }
        if (passedOn === length) {
          const prefix = part.subarray(0, part.byteLength - 1);
          tail = part.slice(part.byteLength - 1);
          if (prefix.byteLength > 0) {
            await saved(async () => {
              await toSave.write(prefix);
            });
          }
        } else {
          await saved(async () => {
            await toSave.write(part);
          });
        }
        if (!cancelled) {
          controller.enqueue(part);
        }
      },
      // The reader stopped: the save is left short, nothing kept.
      cancel: async (reason) => {
        cancelled = true;
        tail = undefined;
        try {
          await reader.cancel(reason);
        } finally {
          await saved(async () => {
            await toSave.abort(reason);
          });
        }
      },
    },
    { highWaterMark: 0 }
  );
};
