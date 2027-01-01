import { vi } from "vite-plus/test";

/** A JPEG as its header tells it, `width` by `height`, of 1,000 bytes, run to its end or cut short. */
export const jpegOf = (
  width: number,
  height: number,
  ended = true
): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(1000);
  // Its start, then its frame's header, of one component.
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8]);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height);
  view.setUint16(9, width);
  bytes.set([1, 1, 0x11, 0], 11);
  if (ended) {
    bytes.set([0xff, 0xd9], 998);
  }
  return bytes;
};

/**
 * Gives the page a browser that decodes any picture as `width` by `height`
 * and writes what it draws in `length` bytes: what it drew, and how many
 * decoded pictures it still holds.
 */
export const stubDrawing = (width: number, height: number, length: number) => {
  const open = { now: 0 };
  const drawn: number[][] = [];
  vi.stubGlobal("createImageBitmap", async () => {
    open.now += 1;
    return await Promise.resolve({
      width,
      height,
      close: () => {
        open.now -= 1;
      },
    });
  });
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      readonly #drawn = drawn;
      readonly #length = length;

      getContext() {
        return {
          drawImage: (_picture: unknown, ...at: number[]) => {
            this.#drawn.push(at);
          },
        };
      }

      async convertToBlob() {
        return await Promise.resolve(new Blob([new Uint8Array(this.#length)]));
      }
    }
  );
  return { open, drawn };
};
