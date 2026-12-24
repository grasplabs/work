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

/** A sheet of one row, each cell of a style and a value. */
const styledRow = (values: readonly (readonly [number, string])[]): string =>
  `<worksheet><row>${values.map(([style, value]) => `<c s="${style}"><v>${value}</v></c>`).join("")}</row></worksheet>`;

/** A Word paragraph of `text`. */
const wordParagraph = (text: string): string =>
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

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

  it("distinguishes oversized Markdown from malformed CSV that still fits as fenced text", () => {
    const row = "|".repeat(markdownMaxBytes / 2);
    expect(() => csv(strToU8(row))).toThrow(TooLargeError);
    const malformed = `${row}\n"unclosed`;
    expect(csv(strToU8(malformed))).toBe(`\`\`\`\n${malformed}\n\`\`\``);
  });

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

  it("writes a cell as a date or a time where its format shows one", () => {
    // What each cell's style is, by its index in `cellXfs`.
    const styled = [
      ["General", "0"],
      ["m/d/yyyy", "14"],
      ["[$-409]d mmm yyyy;@", "164"],
      ["yyyy-mm-dd hh:mm", "165"],
      ["h:mm AM/PM", "18"],
      ["[h]:mm", "166"],
      ['#,##0.00 "days"', "167"],
      ["mmm", "168"],
      ["mm:ss", "45"],
      ["[mm]", "169"],
      ["[>=100]yyyy-mm-dd;0.00", "170"],
    ] as const;
    const styles = `<styleSheet><numFmts>${styled
      .filter(([, id]) => Number(id) >= 164)
      .map(
        ([code, id]) =>
          `<numFmt numFmtId="${id}" formatCode="${code.replaceAll('"', "&quot;").replaceAll(">", "&gt;")}"/>`
      )
      .join(
        ""
      )}</numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs>${styled
      .map(([, id]) => `<xf numFmtId="${id}"/>`)
      .join(
        ""
      )}</cellXfs><dxfs><dxf><numFmt numFmtId="14" formatCode="0.00%"/></dxf></dxfs></styleSheet>`;
    const dated = (sheet: string, properties = ""): string =>
      xlsx(
        zipSync({
          "xl/workbook.xml": strToU8(
            `<workbook>${properties}<sheets><sheet name="Plan" r:id="1"/></sheets></workbook>`
          ),
          "xl/_rels/workbook.xml.rels": strToU8(
            '<Relationships><Relationship Id="1" Target="sheet.xml"/></Relationships>'
          ),
          "xl/styles.xml": strToU8(styles),
          "xl/sheet.xml": strToU8(sheet),
        })
      ).split("\n")[2] ?? "";

    expect(
      dated(
        styledRow([
          [0, "45292"],
          [1, "45292"],
          [2, "45350"],
          [3, "45292.395833333336"],
          [4, "0.75"],
          [5, "1.5"],
          [6, "45292"],
          [7, "45292"],
          [8, "0.003472222222222222"],
          [9, "0.5"],
          // The end of a day is that day still.
          [1, "45292.999999"],
          [10, "42"],
        ])
      )
    ).toBe(
      "| 45292 | 2024-01-01 | 2024-02-28 | 2024-01-01T09:30 | 18:00 | 36:00 | 45292 | 2024-01-01 | 00:05:00 | 12:00 | 2024-01-01 | 42 |"
    );
    // Its first days, about the 29 February 1900 that never was; and no date.
    expect(
      dated(
        styledRow([
          [1, "1"],
          [1, "59"],
          [1, "60"],
          [1, "61"],
          [1, "0"],
          [1, "-3"],
          [1, "2958466"],
        ])
      )
    ).toBe("| 1900-01-01 | 1900-02-28 | 60 | 1900-03-01 | 0 | -3 | 2958466 |");
    expect(
      dated(
        styledRow([
          [1, "43830"],
          [1, "2957004"],
        ]),
        '<workbookPr date1904="1"/>'
      )
    ).toBe("| 2024-01-01 | 2957004 |");
  });

  it("reads number formats made to be slow in one pass", () => {
    const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${"[".repeat(1_000_000)}"/></numFmts><cellXfs>${'<xf numFmtId="164"/>'.repeat(10_000)}</cellXfs></styleSheet>`;
    // Read again from every bracket, or for every style, this takes minutes.
    expect(
      xlsx(
        zipSync({
          "xl/workbook.xml": strToU8("<workbook/>"),
          "xl/styles.xml": strToU8(styles),
        })
      )
    ).toBe("");
  });

  it("reads a Word paragraph and the text box that hangs from it, each once", () => {
    const box = `<w:txbxContent><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Call us</w:t></w:r></w:p>${wordParagraph("Any time")}</w:txbxContent>`;
    const word = zipSync({
      "word/document.xml": strToU8(
        `<w:document><w:body><w:p w:rsidR="1"><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r><w:r><w:tab/><w:t>after</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Thanks </w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="w16se"><w16se:symEx w16se:char="1F60A"/></mc:Choice><mc:Fallback><w:t>😊</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>${wordParagraph("Next")}</w:body></w:document>`
      ),
      "word/styles.xml": strToU8(
        '<w:styles><w:style w:styleId="Title"><w:name w:val="heading 2"/></w:style></w:styles>'
      ),
    });
    expect(formats[uploadTypes.docx](word)).toBe(
      "Before \tafter\n\n## Call us\n\nAny time\n\nThanks 😊\n\nNext"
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
