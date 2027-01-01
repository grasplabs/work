// @vitest-environment happy-dom
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import { plainSlides } from "./plain-slides.ts";

const slide = (words: string) =>
  zipSync({
    "ppt/slides/slide1.xml": strToU8(
      `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${words}</a:t></a:r></p:sld>`
    ),
  }).buffer;

const written = (words: string): string =>
  strFromU8(
    unzipSync(new Uint8Array(plainSlides(slide(words))))[
      "ppt/slides/slide1.xml"
    ] ?? new Uint8Array()
  );

describe("the words of slides before they are drawn", () => {
  // The parser here knows no CDATA section, which a browser's reads as these.
  it("are never HTML, however the file writes them", () => {
    const text = written("&#60;img src=x onerror=alert(1)&#62;");
    expect(text).not.toContain("<img");
    expect(text).toContain("&lt;img");
  });

  it("are not drawn where a part isn't XML", () => {
    expect(() => written("<b>")).toThrow("isn't XML");
  });

  it("stay as they are where the file escapes them", () => {
    expect(written("Walls &amp; floor &lt; 5")).toContain(
      ">Walls &amp; floor &lt; 5<"
    );
  });
});
