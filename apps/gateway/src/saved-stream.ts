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
export const savedAsPassed = ({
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
  return new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        let next: ReadableStreamReadResult<unknown>;
        try {
          next = await reader.read();
        } catch (error) {
          await saved(async () => {
            await toSave.abort(error);
          });
          throw error;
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
          await saved(async () => {
            await toSave.close();
          });
          controller.close();
          return;
        }
        const part: unknown = next.value;
        if (part instanceof Uint8Array) {
          passedOn += part.byteLength;
          await saved(async () => {
            await toSave.write(part);
          });
          controller.enqueue(part);
        }
      },
      // The reader stopped: the save is left short, nothing kept.
      cancel: async (reason) => {
        await reader.cancel(reason);
        await saved(async () => {
          await toSave.abort(reason);
        });
      },
    },
    { highWaterMark: 0 }
  );
};
