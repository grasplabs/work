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

/** The slides of the PowerPoint file of `markdown`, each as its XML. */
const slidesIn = async (markdown: string): Promise<string[]> => {
  const file = await blobInside(
    await pptxOf({ title: "Deck", markdown, language: "en" })
  );
  return file.names
    .filter((name) => /slides\/slide\d+\.xml$/u.test(name))
    .map((name) => file.text(name));
};

const inch = 914_400;

/** How high each row of the tables on the slide `page` stands, in inches. */
const rowsHigh = (page = ""): number[] =>
  [...page.matchAll(/<a:tr h="(?<high>\d+)"/gu)].map(
    ({ groups }) => Number(groups?.high) / inch
  );

/** Whether something on the slide `page` stands past its foot. */
const runsOut = (page: string): boolean =>
  [
    ...page.matchAll(
      /<a:off x="\d+" y="(?<y>\d+)"\/><a:ext cx="\d+" cy="(?<high>\d+)"/gu
    ),
  ].some(
    ({ groups }) => Number(groups?.y) + Number(groups?.high) > 7.26 * inch
  );

/** The cells of `file` to a program that splits at `between` and sees quotes only from a cell's start. */
const readAt = (file: string, between: string): string[] => {
  const cells = [""];
  let look: "closing" | "plain" | "quoted" | "start" = "start";
  const add = (char: string) => cells.push(`${cells.pop() ?? ""}${char}`);
  for (const char of file.slice(1)) {
    if (look === "quoted") {
      if (char === '"') {
        look = "closing";
      } else {
        add(char);
      }
    } else if (look === "closing" && char === '"') {
      // Two quotes in quoted words are one of them.
      look = "quoted";
      add(char);
    } else if (look === "start" && char === '"') {
      look = "quoted";
    } else if ([between, "\r", "\n"].includes(char)) {
      look = "start";
      cells.push("");
    } else {
      look = "plain";
      add(char);
    }
  }
  return cells;
};

/** `count` lines, each what `line` makes of its number. */
const many = (count: number, line: (at: number) => string): string =>
  Array.from({ length: count }, (_, at) => line(at + 1)).join("\n");

/** How often `pages` say `what`. */
const timesIn = (pages: readonly string[], what: RegExp): number =>
  pages.flatMap((page) => page.match(what) ?? []).length;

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

  it.each(["en", "nl"])(
    "says no formula to a program that splits it in another way (%s)",
    (locale) => {
      const texts = [
        "Meeting;=1+1",
        "Meeting,=1+1",
        "Meeting\t@SUM(1)",
        'Notes; "=1+1", +2',
        "First\n=1+1;-2\r\n ＝1",
        '"=1+1;"=2',
      ];
      const file = csvOf(
        [{ name: "A;=1" }, { name: "B,+1" }, { name: "C" }],
        [
          texts.slice(0, 3),
          texts.slice(3),
          ...texts.map((text) => ["x", text, text]),
        ],
        locale
      );
      const formulas = [",", ";", "\t"].map((between) =>
        readAt(file, between).filter((cell) => /^[\p{Zs}]*[=+@＝-]/u.test(cell))
      );
      expect(formulas).toStrictEqual([[], [], []]);
    }
  );

  it("leaves a dash after the mark it splits at itself", () => {
    expect(csvOf([{ name: "A" }], [["Cold, -5 degrees"]], "en")).toBe(
      '\uFEFFA\r\n"Cold, -5 degrees"\r\n'
    );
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

  it("has its parts in the format's own order, with notes and without", async () => {
    const orders = await Promise.all(
      [slides, "# One\n\n- a\n- b"].map(async (words) => {
        const file = await blobInside(
          await pptxOf({ title: "Deck", markdown: words, language: "en" })
        );
        return [
          ...file
            .text("ppt/presentation.xml")
            .matchAll(/<p:(?<name>\w+(?:IdLst|Sz))\b/gu),
        ].map(({ groups }) => groups?.name);
      })
    );
    const order = [
      "sldMasterIdLst",
      "notesMasterIdLst",
      "sldIdLst",
      "sldSz",
      "notesSz",
    ];
    expect(orders).toStrictEqual([order, order]);
  });

  it("reckons with wide letters, line breaks, narrow columns and headings as they stand", async () => {
    const columns = many(20, (at) => `C${at}`).replaceAll("\n", " | ");
    const rule = many(20, () => "---").replaceAll("\n", " | ");
    const [
      mixed = [],
      breaks = [],
      narrow = [],
      header = [],
      title = [],
      heading = [],
    ] = await Promise.all(
      [
        `# Mixed\n\n${"Thin words first. ".repeat(60)}${"漢".repeat(900)}`,
        `# Breaks\n\n| What | Means |\n| --- | --- |\n| Terms | ${"a<br>".repeat(11)}a |`,
        `# Narrow\n\n| ${columns} |\n| ${rule} |\n| ${columns.replaceAll("C", "v")} |`,
        `# Header\n\n| ${columns} |\n| ${rule} |`,
        `# ${"漢".repeat(190)}\n\n${many(24, (at) => `- Point ${at}`)}`,
        `# Heading\n\n${many(12, (at) => `- Point ${at}`)}\n\n### Over it\n\n| What | Means |\n| --- | --- |\n| Terms | ${"a<br>".repeat(22)}a |`,
      ].map(slidesIn)
    );
    expect({
      // A letter of this kind is as wide as it is high: 16 points.
      mixed: mixed.every(
        (page) =>
          Math.ceil((timesIn([page], /漢/gu) * 16) / 72 / 11.3) *
            ((16 * 1.2) / 72) <=
          5.05
      ),
      wide: timesIn(mixed, /漢/gu),
      // Twelve lines of 18 points.
      breaks: (rowsHigh(breaks[0])[1] ?? 0) > (12 * 18 * 1.2) / 72,
      narrow: [
        timesIn(narrow, /<a:tbl>/gu),
        timesIn(narrow, />C\d+: </gu),
        timesIn(narrow, />v\d+</gu),
      ],
      header: timesIn(header, />C\d+</gu),
      // Cut with the page it is on after it, and whole as the first words.
      title: [
        timesIn(title, /漢+… \(\d\/\d\)</gu) === title.length,
        title[0]?.includes("漢".repeat(190)),
      ],
      // The heading stays, as what it is of fills the next page.
      heading: heading.map((page) => page.includes(">Over it<")),
      out: [mixed, breaks, narrow, header, title, heading]
        .flat()
        .filter(runsOut),
    }).toStrictEqual({
      mixed: true,
      wide: 900,
      breaks: true,
      narrow: [0, 20, 20],
      header: 20,
      title: [true, true],
      heading: [true, false],
      out: [],
    });
  });

  it("keeps all it says inside the page, over as many as that takes", async () => {
    const decks = {
      bullets: `# Plan\n\n${many(24, (at) => `- Point ${at}`)}\n\nNotes: Say it.`,
      numbers: `# Steps\n\n${many(40, (at) => `${at}. Step ${at}`)}`,
      table: `# Prices\n\n| What | Price |\n| --- | --- |\n${many(60, (at) => `| Item ${at} | ${at} |`)}`,
      highRow: `# Terms\n\n| What | Means |\n| --- | --- |\n| Notice | ${"a long word or two ".repeat(200)}|`,
      longText: `# Story\n\n${"And then it went on. ".repeat(300)}`,
      oneWord: `# Word\n\n${"x".repeat(5000)}`,
      longTitle: `# ${"A title that goes on ".repeat(30)}\n\nShort.`,
      opening: `# Open\n\n${many(40, () => "- a")}`,
    };
    const made = await Promise.all(Object.values(decks).map(slidesIn));
    const [bullets = [], numbers = [], table = []] = made;
    expect({
      out: made.flat().filter(runsOut),
      pages: made.map(({ length }) => length > 1),
      points: timesIn(bullets, /Point \d+</gu),
      titles: bullets.map((page) => /Plan \(\d\/\d\)/u.exec(page)?.[0]),
      // Each page counts on where the one before it stopped.
      counts: numbers.every((page) => {
        const first = /Step (?<at>\d+)</u.exec(page)?.groups?.at ?? "";
        return page.includes(`startAt="${first}"`);
      }),
      items: timesIn(table, /Item \d+</gu),
      heads: table.every((page) => page.includes(">Price<")),
    }).toStrictEqual({
      out: [],
      pages: [true, true, true, true, true, true, false, true],
      points: 24,
      titles: ["Plan (1/2)", "Plan (2/2)"],
      counts: true,
      items: 60,
      heads: true,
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
    // The notes' master doesn't share the slides' theme.
    expect(listed.filter((name) => name.includes("theme"))).toStrictEqual([
      "ppt/theme/theme1.xml",
      "ppt/theme/theme2.xml",
    ]);
    expect(file.text("ppt/notesMasters/_rels/notesMaster1.xml.rels")).toContain(
      "theme2.xml"
    );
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
