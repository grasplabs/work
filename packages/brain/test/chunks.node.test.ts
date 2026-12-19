import { describe, expect, it } from "vite-plus/test";

import { chunkMax, chunkTarget, chunksOf } from "../src/chunks.ts";
import { foldForSearch } from "../src/words.ts";

/** The words of `texts`, in order, whatever whitespace parts them. */
const wordsOf = (...texts: string[]): string[] =>
  texts.join(" ").split(/\s+/u).filter(Boolean);

const bodiesOf = (text: string) => chunksOf(text).map((chunk) => chunk.text);

describe("cutting a text into chunks", () => {
  it("keeps the two nearest headings, dropping deeper ones on a sibling and ignoring examples", () => {
    const body = "Logistics ".repeat(130).trim();
    const chunks = chunksOf(
      [
        "# Handbook",
        "## Shipping",
        "### Europe",
        body,
        "## Returns",
        "```md\n### Example\n```",
        body,
        "# Directory",
        body,
      ].join("\n\n")
    );
    expect(
      chunks.filter(({ text }) => text === body).map(({ context }) => context)
    ).toStrictEqual([
      "[Shipping > Europe]\n",
      "[Handbook > Returns]\n",
      "[Directory]\n",
    ]);
    expect(chunks[0]).toStrictEqual({
      text: "# Handbook\n\n## Shipping\n\n### Europe",
      context: "",
    });
  });

  it("carries a subject into later paragraphs and bounds the prefix without splitting a character", () => {
    const body = "Transit ".repeat(190).trim();
    const [opening, later] = chunksOf(
      `Subject: Delivery\n\n## Times\n\n${body}`
    );
    expect(opening?.context).toBe("");
    expect(later).toStrictEqual({
      text: body,
      context: "[Delivery > Times]\n",
    });
    const [, long] = chunksOf(`# ${"😀".repeat(90)}\n\n## Times\n\n${body}`);
    expect(long?.context).toBe(`[${"😀".repeat(23)} > Times]\n`);
    expect(long?.context.length).toBeLessThanOrEqual(100);
  });

  it("uses a supplied title before a labelled subject and keeps it above a section", () => {
    const body = "Freight ".repeat(180).trim();
    const title = "Q3 depot contract – Rotterdam";
    const chunks = chunksOf(
      `Subject: Forwarded\n\n${body}\n\n# Terms\n\n${body}`,
      ` ${title} `
    );
    expect(chunks.filter(({ text }) => text === body)).toStrictEqual([
      { text: body, context: `[${title}]\n` },
      { text: body, context: `[${title} > Terms]\n` },
    ]);
    expect(chunksOf(`Subject: Shipping\n\n${body}`, "  ")[1]?.context).toBe(
      "[Shipping]\n"
    );
  });

  it("fits a long title and heading beside the passage without splitting a character", () => {
    const title = "😀".repeat(90);
    const chunks = chunksOf(`${title}\n\n# Terms\n\n${"ﷺ".repeat(200)}`, title);
    expect(chunks[1]?.context).toBe(`[${"😀".repeat(23)} > Terms]\n`);
    for (const { context, text } of chunks) {
      expect(context.length).toBeLessThanOrEqual(100);
      expect((context + text).length).toBeLessThanOrEqual(chunkMax);
      expect(foldForSearch(context + text).length).toBeLessThanOrEqual(
        chunkMax
      );
    }
  });

  it("carries only a labelled subject across plain text paragraphs", () => {
    const body = "Freight ".repeat(180).trim();
    const later = (opening: string) => chunksOf(`${opening}\n\n${body}`)[1];
    expect(later("Subject: Shipping guide")).toStrictEqual({
      text: body,
      context: "[Shipping guide]\n",
    });
    for (const opening of [
      "Hi Anna,",
      "name,city,postcode",
      "Home | Shipping",
      "Shipping guide",
      "Shipping starts today.",
    ]) {
      expect(later(opening)).toStrictEqual({ text: body, context: "" });
    }
  });

  it("keeps section context beyond the renderer limit and ignores headings inside long fences", () => {
    const body = "Freight ".repeat(180).trim();
    const chunks = chunksOf(
      [
        "# Handbook",
        ...Array.from({ length: 50 }, () => body),
        "Returns\n-------",
        "````md\n```\n# comment\n````",
        "~~~~\n~~~\n## example\n~~~~",
        body,
        "### Europe ###",
        body,
      ].join("\n\n")
    );
    expect(chunks.filter(({ text }) => text === body).slice(-2)).toStrictEqual([
      { text: body, context: "[Handbook > Returns]\n" },
      { text: body, context: "[Returns > Europe]\n" },
    ]);
  });

  it("continues directly into a long unspaced token after a sentence", () => {
    for (const intro of ["Intro.", `${"Intro ".repeat(230).trimEnd()}.`]) {
      const prefix = `${intro} See payload.`;
      expect(bodiesOf(`${prefix} ${"x".repeat(2500)}`)).toStrictEqual([
        prefix,
        "x".repeat(chunkMax),
        "x".repeat(2500 - chunkMax),
      ]);
    }
  });

  it("shares one complete boundary sentence, in source order, across long paragraphs and section cuts", () => {
    const lines = Array.from(
      { length: 60 },
      (_, index) => `Shipment ${index} travels by train every weekday.`
    );
    const text = lines.join(" ");
    const [first, second] = bodiesOf(text);
    const boundary = lines.findLast((line) => first?.endsWith(line) === true);
    expect(boundary).toBeDefined();
    expect(second?.startsWith(`${boundary} `)).toBeTruthy();
    expect(first + (second ?? "").slice(boundary?.length)).toBe(text);
    const paragraphs = chunksOf(
      `# Freight\n\n${lines.slice(0, 20).join(" ")}\n\n${lines.slice(20, 40).join(" ")}`
    );
    expect(paragraphs[1]).toStrictEqual({
      context: "[Freight]\n",
      text: `${lines[19]}\n\n${lines.slice(20, 40).join(" ")}`,
    });
  });

  it("joins short paragraphs into one chunk", () => {
    expect(bodiesOf("One.\n\nTwo.\n  \nThree.")).toStrictEqual([
      "One.\n\nTwo.\n\nThree.",
    ]);
  });

  it("starts a new chunk when the next paragraph would pass the target", () => {
    const paragraph = "word ".repeat(chunkTarget / 10).trim();
    const text = [paragraph, paragraph, paragraph].join("\n\n");

    const chunks = bodiesOf(text);

    expect(chunks).toStrictEqual([`${paragraph}\n\n${paragraph}`, paragraph]);
  });

  it("cuts a paragraph longer than the most a chunk holds at whitespace, losing no word", () => {
    const text = Array.from({ length: 1000 }, (_, index) => `w${index}`).join(
      " "
    );

    const chunks = bodiesOf(text);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(chunkMax);
    }
    expect(wordsOf(...chunks)).toStrictEqual(wordsOf(text));
  });

  it("cuts a text with no whitespace at the most a chunk holds, never inside a character", () => {
    // Each "𝔸" is two UTF-16 code units; one more puts a pair on the edge.
    const text = `a${"𝔸".repeat(chunkMax)}`;

    const chunks = bodiesOf(text);

    expect(chunks.join("")).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(chunkMax);
      expect(chunk.isWellFormed()).toBeTruthy();
    }
  });

  it("keeps every chunk within the bound as the word index takes it, for text that grows when folded", () => {
    // "ﷺ" is one character, and 18 as indexed.
    for (const text of ["ﷺ".repeat(1000), "ﷺ ".repeat(1000)]) {
      const chunks = bodiesOf(text);

      expect(chunks.join("").replaceAll(/\s/gu, "")).toBe(
        text.replaceAll(/\s/gu, "")
      );
      expect(
        chunks.filter((chunk) => foldForSearch(chunk).length > chunkMax)
      ).toStrictEqual([]);
    }
  });

  it("gives no chunks for a text of whitespace only", () => {
    expect(bodiesOf(" \n\n\t ")).toStrictEqual([]);
  });
});
