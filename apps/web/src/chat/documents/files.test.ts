// @vitest-environment happy-dom
import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import { docxOf } from "./docx-file.ts";
import { pptxOf } from "./pptx-file.ts";
import { tablesOf } from "./sheet-tables.ts";
import { csvOf } from "./sheet-text.ts";
import { formatsOf, openingOf, workName } from "./work-files.ts";
import { xlsxOf } from "./xlsx-file.ts";

/** The files in an Office file, each read as the XML it must be. */
const inside = (
  bytes: Uint8Array
): { names: string[]; text: (name: string) => string; broken: string[] } => {
  const files = unzipSync(bytes);
  const names = Object.keys(files).filter((name) => !name.endsWith("/"));
  const text = (name: string) => strFromU8(files[name] ?? new Uint8Array());
  return {
    names,
    text,
    broken: names.filter(
      (name) =>
        /\.(?:xml|rels)$/u.test(name) &&
        // The parser here lets a bare `&` by, which Office doesn't.
        (/&(?!(?:amp|apos|gt|lt|quot|#\d+|#x[\dA-F]+);)/iu.test(text(name)) ||
          new DOMParser()
            .parseFromString(text(name), "application/xml")
            .querySelector("parsererror") !== null)
    ),
  };
};

const blobInside = async (blob: Blob) =>
  inside(new Uint8Array(await blob.arrayBuffer()));

const sheet: ChatSheet = {
  title: "Budget <2027> & \u0001more",
  tabs: [
    {
      name: "Costs & more",
      columns: [
        { name: "What" },
        { name: "Amount", type: "money", currency: "EUR" },
        { name: "Share", type: "percent" },
        { name: "Due", type: "date" },
      ],
      rows: [
        ["=cmd|' /C calc'!A1", 1200.5, { formula: "B2/B4" }, "2027-03-31"],
        ["Rent _x0041_ \u0007", 800, { formula: "B3/B4" }, null],
        ["Total", { formula: "SUM(B2:B3)" }, { formula: "SUM(C2:C3)" }, null],
      ],
      total: true,
    },
    {
      name: "Loop",
      columns: [{ name: "One" }, { name: "Two", type: "number" }],
      rows: [
        ["a", { formula: "B2+1" }],
        ["b", { formula: "1/0" }],
      ],
    },
  ],
};

describe("an Excel file of a spreadsheet", () => {
  const file = inside(xlsxOf(sheet, "nl"));
  const first = file.text("xl/worksheets/sheet1.xml");

  it("is whole, and holds nothing that reaches out of it", () => {
    expect({ broken: file.broken, names: file.names }).toStrictEqual({
      broken: [],
      names: [
        "[Content_Types].xml",
        "_rels/.rels",
        "docProps/core.xml",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
        "xl/styles.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
      ],
    });
  });

  it("holds each formula with what it comes to", () => {
    expect(first).toContain("<f>SUM(B2:B3)</f><v>2000.5</v>");
  });

  it("writes a text as text, whatever it begins with", () => {
    expect({
      formulas: first.match(/<f>/gu)?.length,
      text: first.includes("=cmd|' /C calc'!A1</t>"),
      escape: first.includes("Rent _x005F_x0041_ </t>"),
    }).toStrictEqual({ formulas: 4, text: true, escape: true });
  });

  it("leaves out a formula that Excel would work out otherwise, and any number that is none", () => {
    const text = inside(
      xlsxOf(
        {
          title: "Look",
          tabs: [
            {
              name: "One",
              columns: [{ name: "A" }, { name: "B" }],
              rows: [
                [1e308, { formula: "VLOOKUP(1,A2:A3,1)" }],
                [1e308, { formula: 'SUMIF(A2:A3,">0")' }],
              ],
            },
          ],
        },
        "en"
      )
    ).text("xl/worksheets/sheet1.xml");
    expect(text).not.toContain("VLOOKUP");
    expect(text).not.toContain("Infinity");
    expect(text).toContain("</f><v>#NUM!</v>");
  });

  it("writes a formula that reads itself as an error Excel knows, and no formula", () => {
    const second = file.text("xl/worksheets/sheet2.xml");
    expect(second).toContain('t="e"><v>#REF!</v>');
    expect(second).toContain('t="e"><f>1/0</f><v>#DIV/0!</v>');
  });
});

describe("a CSV file of a tab", () => {
  it("keeps what another program would take for a formula a text", () => {
    expect(
      csvOf(
        [{ name: "Name" }, { name: "Due", type: "date" }, { name: "=Sum" }],
        [
          ["=1+1", 46_477, -5],
          ['She said "hi", then left', null, "+31 6"],
        ],
        "en"
      )
    ).toBe(
      '\uFEFFName,Due,\'=Sum\r\n\'=1+1,2027-03-31,-5\r\n"She said ""hi"", then left",,\'+31 6\r\n'
    );
  });

  it("splits and writes numbers as the person's own Excel reads them", () => {
    expect(
      csvOf(
        [{ name: "What" }, { name: "Amount", type: "money" }],
        [["Desk; oak", 1200.5]],
        "nl"
      )
    ).toBe('\uFEFFWhat;Amount\r\n"Desk; oak";1200,5\r\n');
  });

  it("reads as tables on a page, a total in bold", () => {
    expect(
      tablesOf(
        {
          title: "Budget",
          tabs: [
            {
              name: "Costs",
              columns: [
                { name: "What | who" },
                { name: "Pieces", type: "number" },
              ],
              rows: [
                ["*Desk*", 2],
                ["Total", { formula: "SUM(B2:B2)" }],
              ],
              total: true,
            },
          ],
        },
        "en"
      )
    ).toBe(
      "| What \\| who | Pieces |\n| --- | ---: |\n| \\*Desk\\* | 2 |\n| **Total** | **2** |"
    );
  });
});

const markdown = `## Prices & <b>terms</b>

We **charge** [per hour](https://example.com/a?b=1&c=2), never [this](javascript:alert(1)) or [that](file:///etc/passwd). \u0002

1. First
2. Second
   - Deeper
     1. Deepest

- [x] Done

| What | Price |
| --- | ---: |
| Hour | 90 |
| Day |

> Quoted ![a picture](https://tracker.example/p.png)

\`\`\`sh
echo "<ok>"
\`\`\`

7. Seven

A note[^1] and a line\\
break.

[^1]: What it says.
`;

describe("a Word file of a document", () => {
  it("is whole, with Word's own headings and lists, in its language", async () => {
    const file = await blobInside(
      await docxOf({
        title: "Offer & more",
        heading: true,
        markdown,
        language: "nl",
      })
    );
    const words = file.text("word/document.xml");
    expect({
      broken: file.broken,
      title: words.includes('w:val="Title"'),
      heading: words.includes('w:val="Heading2"'),
      lists: words.match(/<w:numId /gu)?.length,
      language: file.text("word/styles.xml").includes('w:val="nl-NL"'),
    }).toStrictEqual({
      broken: [],
      title: true,
      heading: true,
      lists: 5,
      language: true,
    });
  });

  it("links to web pages alone, and loads nothing", async () => {
    const file = await blobInside(
      await docxOf({ title: "Offer", heading: false, markdown, language: "en" })
    );
    const outside = [
      ...file
        .text("word/_rels/document.xml.rels")
        .matchAll(/Target="(?<to>[^"]+)" TargetMode="External"/gu),
    ].map(({ groups }) => groups?.to);
    expect({
      outside,
      media: file.names.filter((name) => /media|vba/u.test(name)),
    }).toStrictEqual({
      outside: [
        "https://example.com/a?b=1&amp;c=2",
        "https://tracker.example/p.png",
      ],
      media: [],
    });
  });
});

describe("a PowerPoint file of slides", () => {
  const slides = `# A & B

One line.

---

# Prices

- One **and** more
  - Under it
- Two [here](https://example.com) or [not](javascript:alert(1))

| What | Price |
| --- | --- |
| Hour | 90 |

Notes: Say <why>.
`;

  it("is whole, with a slide for each, its table and its notes", async () => {
    const file = await blobInside(
      await pptxOf({ title: "Deck", markdown: slides, language: "en" })
    );
    const second = file.text("ppt/slides/slide2.xml");
    expect({
      broken: file.broken,
      slides: file.names.filter((name) => /slides\/slide\d+\.xml$/u.test(name))
        .length,
      table: second.includes("<a:tbl>"),
      // Each paragraph's settings once, at its start: PowerPoint offers to repair the file otherwise.
      settings: /<\/a:r><a:pPr/u.test(second),
      notes: file
        .text("ppt/notesSlides/notesSlide2.xml")
        .includes("Say &lt;why&gt;."),
      script: file.names.some((name) => file.text(name).includes("javascript")),
      // Only the slide that opens it stands on its own dark ground.
      openings: [file.text("ppt/slides/slide1.xml"), second].map((slide) =>
        slide.includes("0B5E4E")
      ),
    }).toStrictEqual({
      broken: [],
      slides: 2,
      table: true,
      settings: false,
      notes: true,
      script: false,
      openings: [true, false],
    });
  });

  it("lists no part it doesn't have", async () => {
    const file = await blobInside(
      await pptxOf({ title: "Deck", markdown: slides, language: "en" })
    );
    const listed = [
      ...file
        .text("[Content_Types].xml")
        .matchAll(/PartName="\/(?<name>[^"]+)"/gu),
    ].map((each) => each.groups?.name ?? "");
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((name) => !file.names.includes(name))).toStrictEqual(
      []
    );
  });

  it("keeps every table of a short slide, however it is written", async () => {
    const file = await blobInside(
      await pptxOf({
        title: "Deck",
        markdown:
          "# Prices\n\nItem | Price\n:--- | ---:\nCedar | 90\n\n---\n\n# Next\n\nOne line.",
        language: "en",
      })
    );
    const [first, second] = [1, 2].map((at) =>
      file.text(`ppt/slides/slide${at}.xml`)
    );
    expect(first).toContain("<a:tbl>");
    expect(first).toContain("Cedar");
    expect(second).toContain("0B5E4E");
  });
});

describe("what a document is saved as", () => {
  it("is what was asked for first, under its title and version", () => {
    const written = { callId: "one", title: "Offer: Acme / May" };
    expect({
      first: [
        formatsOf({ title: "One", markdown: "One" }),
        formatsOf({ title: "One", markdown: "One", format: "pdf" }),
        formatsOf(sheet),
      ].map(([first]) => first),
      names: [
        workName({ document: { ...written, markdown: "One", version: 1 } }),
        workName({ document: { ...written, markdown: "One", version: 3 } }),
      ],
    }).toStrictEqual({
      first: ["word", "pdf", "excel"],
      names: ["Offer-Acme-May", "Offer-Acme-May-v3"],
    });
  });

  it("has its title over it, but not over a letter", () => {
    expect([
      openingOf("Offer", "# Offer\n\nWe offer."),
      openingOf("Offer", "## Price\n\n90"),
      openingOf("Letter", "Dear Ann,\n\nYes."),
    ]).toStrictEqual([
      { body: "We offer.", heading: true },
      { body: "## Price\n\n90", heading: true },
      { body: "Dear Ann,\n\nYes.", heading: false },
    ]);
  });
});
