import { describe, expect, it } from "vite-plus/test";

import { brotliTwinPath, unbrotli, withBrotliTwins } from "./brotli.ts";

// The kit's files compressed as a release is built, and read back as core
// checks them before it serves them. What can go wrong: a twin that
// decompresses to other bytes, and a few KB that decompress to more than
// an isolate has.

const code = `export const kit = ${JSON.stringify("kit ".repeat(1024))};\n`;
const bytes = new TextEncoder().encode(code);

describe("a kit file's Brotli twin", () => {
  it("sits beside the file and decompresses to its bytes", async () => {
    const once = await withBrotliTwins({ "kit/a.js": code });
    const twin = once[brotliTwinPath("kit/a.js")];
    if (!(twin instanceof Uint8Array)) {
      throw new TypeError("A file has a twin");
    }

    expect({
      paths: Object.keys(once),
      file: once["kit/a.js"],
      decompressed: new Uint8Array(unbrotli(twin, bytes.byteLength)),
      smaller: twin.byteLength < bytes.byteLength,
    }).toStrictEqual({
      paths: ["kit/a.js", "kit/a.js.br"],
      file: code,
      decompressed: bytes,
      smaller: true,
    });
  });

  it("refuses to decompress past the cap, and bytes that aren't Brotli", async () => {
    const twins = await withBrotliTwins({ "kit/a.js": code });
    const twin = twins["kit/a.js.br"];
    if (!(twin instanceof Uint8Array)) {
      throw new TypeError("A file has a twin");
    }

    expect(() => unbrotli(twin, bytes.byteLength - 1)).toThrow(Error);
    expect(() => unbrotli(bytes, bytes.byteLength)).toThrow(Error);
  });
});
