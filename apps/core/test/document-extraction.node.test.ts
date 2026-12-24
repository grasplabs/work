import { uploadTypes } from "@grasp-os/shared/uploads";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import { formats } from "../src/files/extractor/formats.ts";
import { markdownMaxBytes } from "../src/files/extractor/plain-text.ts";
import { TooLargeError } from "../src/files/extractor/too-large.ts";

const csv = formats[uploadTypes.csv];
const tsv = formats[uploadTypes.tsv];
const xlsx = formats[uploadTypes.xlsx];

const workbook = (sheet: string, shared: string) =>
  zipSync({
    "xl/workbook.xml": strToU8(
      '<workbook><sheets><sheet name="Team" r:id="second"/><sheet name="Empty" r:id="first"/></sheets></workbook>'
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships><Relationship Id="first" Target="/xl/worksheets/1.xml"/><Relationship Id="second" Target="./worksheets/2.xml"/></Relationships>'
    ),
    "xl/sharedStrings.xml": strToU8(`<sst><si><t>${shared}</t></si></sst>`),
    "xl/worksheets/1.xml": strToU8("<worksheet/>"),
    "xl/worksheets/2.xml": strToU8(`<x:worksheet>${sheet}</x:worksheet>`),
  });

describe("document extraction", () => {
  it("pads to the widest row and keeps quoted delimiters, breaks and escapes in their cells", () => {
    expect(
      csv(
        strToU8(
          '\uFEFFCity\r\n\r\n"Utrecht, NL","a|b\\c"\r\n"Delft\r\nNL",,yes\r\nGhent\r\n'
        )
      )
    ).toBe(
      "| City |  |  |\n| --- | --- | --- |\n| Utrecht, NL | a\\|b\\\\c |  |\n| Delft NL |  | yes |\n| Ghent |  |  |"
    );
    expect(tsv(strToU8('A\tB\n"one\ttwo"\t"say ""hi"""'))).toBe(
      '| A | B |\n| --- | --- |\n| one\ttwo | say "hi" |'
    );
    expect(csv(strToU8("\n\n"))).toBe("");
  });

  // Half a megabyte of one cell, read twice: over a second here, and over
  // the default five on a slow machine.
  it(
    "distinguishes oversized Markdown from malformed CSV that still fits as fenced text",
    { timeout: 30_000 },
    () => {
      const row = "|".repeat(markdownMaxBytes / 2);
      expect(() => csv(strToU8(row))).toThrow(TooLargeError);
      const malformed = `${row}\n"unclosed`;
      expect(csv(strToU8(malformed))).toBe(`\`\`\`\n${malformed}\n\`\`\``);
    }
  );

  it("bounds padded rows while retaining malformed input as text when it fits", () => {
    const wide = `header\n${",".repeat(4095)}${"\nrow".repeat(90)}`;
    expect(() => csv(strToU8(wide))).toThrow(TooLargeError);
    const malformed = `${wide}\n"unclosed`;
    expect(csv(strToU8(malformed))).toBe(`\`\`\`\n${malformed}\n\`\`\``);
    expect(() =>
      formats[uploadTypes.json](strToU8("`".repeat(markdownMaxBytes / 2)))
    ).toThrow(TooLargeError);
  });

  it("keeps worksheet order and empty sheets, padding sparse rows across shared and inline cells", () => {
    const sheet =
      '<x:row><x:c t="s"><x:v>0</x:v></x:c></x:row>' +
      '<x:row><x:c r="C2" t="b"><x:v>1</x:v></x:c><x:c r="A2" t="inlineStr"><x:is><x:t>Ada</x:t></x:is></x:c></x:row>';
    expect(xlsx(workbook(sheet, "Lead &amp; team"))).toBe(
      "## Team\n\n| Lead & team |  |  |\n| --- | --- | --- |\n| Ada |  | TRUE |\n\n## Empty\n\n|  |\n| --- |"
    );
  });

  it("counts every occurrence of a shared string in the worksheet's UTF-8 output", () => {
    const cell = '<x:c t="s"><x:v>0</x:v></x:c>';
    const sheet = `<x:row>${cell.repeat(128)}</x:row>`;
    const bytes = workbook(sheet, "é".repeat(4096));
    expect(() => xlsx(bytes)).toThrow(TooLargeError);
  });

  it("renders a repeated worksheet in workbook order under each of its names", () => {
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        '<workbook><sheets><sheet name="A" r:id="1"/><sheet name="B" r:id="2"/></sheets></workbook>'
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships><Relationship Id="1" Target="sheet.xml"/><Relationship Id="2" Target="./sheet.xml"/></Relationships>'
      ),
      "xl/sheet.xml": strToU8(
        "<worksheet><row><c><v>42</v></c></row></worksheet>"
      ),
    });
    expect(xlsx(bytes)).toBe(
      "## A\n\n| 42 |\n| --- |\n\n## B\n\n| 42 |\n| --- |"
    );
  });

  it("numbers repeated slide references separately and preserves each paragraph", () => {
    const deck = zipSync({
      "ppt/presentation.xml": strToU8(
        '<p:presentation><p:sldId r:id="first"/><p:sldId r:id="first"/></p:presentation>'
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        '<Relationships><Relationship Id="first" Target="slides/1.xml"/></Relationships>'
      ),
      "ppt/slides/1.xml": strToU8(
        "<a:p><a:t>First</a:t></a:p><a:p><a:t>Second</a:t></a:p>"
      ),
    });
    expect(formats[uploadTypes.pptx](deck)).toBe(
      "## Slide 1\n\nFirst\n\nSecond\n\n## Slide 2\n\nFirst\n\nSecond"
    );
  });

  it("counts even unused parts against the archive limit", () => {
    const bytes = zipSync({
      "xl/workbook.xml": strToU8("<workbook/>"),
      "xl/media/image.png": new Uint8Array(16 * 1024 * 1024),
    });
    expect(() => xlsx(bytes)).toThrow(TooLargeError);
  });

  it("counts paragraph breaks and slide headings against the output limit", () => {
    const paragraph = "é".repeat(markdownMaxBytes / 4);
    const word = zipSync({
      "word/document.xml": strToU8(
        `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`.repeat(2)
      ),
    });
    const deck = zipSync({
      "ppt/presentation.xml": strToU8(
        '<p:presentation><p:sldId r:id="first"/></p:presentation>'
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        '<Relationships><Relationship Id="first" Target="slides/1.xml"/></Relationships>'
      ),
      "ppt/slides/1.xml": strToU8(
        `<a:p><a:t>${paragraph.repeat(2)}</a:t></a:p>`
      ),
    });
    expect(() => formats[uploadTypes.docx](word)).toThrow(TooLargeError);
    expect(() => formats[uploadTypes.pptx](deck)).toThrow(TooLargeError);
  });
});
