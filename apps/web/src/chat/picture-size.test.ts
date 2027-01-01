import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { jpegOf, stubDrawing } from "../testing/test-pictures.ts";
import { asRead, readingSize } from "./picture-size.ts";

const claude = "anthropic/claude-sonnet-5-5";

describe("a photo sent to a model", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The sizes Claude's documentation gives for its high resolution.
  it.each([
    [3840, 2160, 2576, 1449],
    [2000, 1500, 2000, 1500],
    [1092, 1092, 1092, 1092],
  ])(
    "of %i by %i pixels is read at %i by %i",
    (width, height, readWidth, readHeight) => {
      expect(readingSize(width, height)).toStrictEqual({
        width: readWidth,
        height: readHeight,
      });
    }
  );

  it("goes at that size, as its camera was held, to a model that reads no more", async () => {
    const { open, drawn } = stubDrawing(3024, 4032, 400);
    const photo = jpegOf(4032, 3024);
    const sent = await asRead(photo, claude);
    const { width, height } = readingSize(3024, 4032);
    expect({ bytes: sent.byteLength, drawn, open: open.now }).toStrictEqual({
      bytes: 400,
      drawn: [[0, 0, width, height]],
      open: 0,
    });
  });

  it("goes as it is where scaling it would lose something or gain nothing", async () => {
    stubDrawing(4032, 3024, 400);
    const photo = jpegOf(4032, 3024);
    const small = jpegOf(1600, 1200);
    const cut = jpegOf(4032, 3024, false);
    const screenshot = new Uint8Array(1000);
    screenshot.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    screenshot.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 20, 0], 8);
    screenshot.set([0, 0, 20, 0], 20);
    expect({
      // Reads more of it, or its maker doesn't say.
      openai: (await asRead(photo, "openai/gpt-5.5")) === photo,
      gemini: (await asRead(photo, "gemini/gemini-4-neon")) === photo,
      small: (await asRead(small, claude)) === small,
      cut: (await asRead(cut, claude)) === cut,
      screenshot: (await asRead(screenshot, claude)) === screenshot,
    }).toStrictEqual({
      openai: true,
      gemini: true,
      small: true,
      cut: true,
      screenshot: true,
    });
    stubDrawing(4032, 3024, 1000);
    await expect(asRead(photo, claude)).resolves.toBe(photo);
  });

  it("goes as it is where the browser can't decode or draw it", async () => {
    const photo = jpegOf(4032, 3024);
    const { open } = stubDrawing(4032, 3024, 400);
    vi.stubGlobal("OffscreenCanvas", null);
    await expect(asRead(photo, claude)).resolves.toBe(photo);
    expect(open.now).toBe(0);
    vi.stubGlobal("createImageBitmap", async () => {
      await Promise.reject(new DOMException("No", "InvalidStateError"));
    });
    await expect(asRead(photo, claude)).resolves.toBe(photo);
  });
});
