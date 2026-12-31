// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import { toPaper } from "./paper.ts";
import type { Paper } from "./paper.ts";

// The talk as a PDF, made in the browser (paper.ts). A reader refuses a file
// whose table of parts points beside them, so each place it names is read.

const paper = (lines: number): Paper => ({
  title: "Ons gesprek",
  under: "Sanne, 31 december 2026",
  said: Array.from({ length: lines }, (_, at) => ({
    who: at % 2 === 0 ? "Stephen" : "Sanne",
    mine: at % 2 === 1,
    text: `Zin ${at} (over de één en de € 5) gaat \\ zo door, tot de regel vol is en er nog een regel bij komt.`,
  })),
  heading: "Dit kwam eruit",
  points: [
    { text: "Wachten op Şule 🙂", said: ["Een week."], note: "Het ergst" },
  ],
});

const written = async (made: Paper): Promise<string> =>
  await toPaper(made).text();

/** What stands at each place the file's table names. */
const partsNamed = (file: string): string[] =>
  [...file.matchAll(/^(?<at>\d{10}) 00000 n/gmu)].map(({ groups }, nth) => {
    const at = Number(groups?.at);
    return file.slice(at, at + `${nth + 1} 0 obj`.length);
  });

const pages = (file: string) => file.match(/\/Type ?\/Page\b/gu)?.length;

describe(toPaper, () => {
  it("is a file whose every part stands where it says, over as many pages as the talk takes", async () => {
    const [short, long] = await Promise.all([
      written(paper(2)),
      written(paper(80)),
    ]);
    const table = Number(/startxref\s+(?<at>\d+)/u.exec(long)?.groups?.at);

    expect({
      begins: long.startsWith("%PDF-"),
      table: long.slice(table, table + 4),
      parts: partsNamed(long),
      short: pages(short),
      more: (pages(long) ?? 0) > 1,
    }).toStrictEqual({
      begins: true,
      table: "xref",
      parts: partsNamed(long).map((_, nth) => `${nth + 1} 0 obj`),
      short: 1,
      more: true,
    });
    expect(partsNamed(long).length).toBeGreaterThan(4);
  });

  it("writes their letters, brackets kept from ending the words, and one it lacks as the nearest it has", async () => {
    const file = await written(paper(1));

    expect(file).toContain("\\(over");
    expect(file).toContain("\\200 5\\)");
    expect(file).toContain("Sule");
  });
});
