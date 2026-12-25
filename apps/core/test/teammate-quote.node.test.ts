// The model that proposes a quote's lines reads a stranger's request and
// files, so it can be wrong or be misled in every field. It may leave a
// product or a unit out, name another row, hide a second one, pass a pack
// for a piece, cut a number in two, or read a price from the wrong file.
// None of that may end in a total: it ends in a question.
import { sentLine } from "@grasp-os/shared/pasted-mail";
import { describe, expect, it } from "vite-plus/test";

import { quote } from "../src/teammate-quote.ts";
import type { QuoteLine } from "../src/teammate-quote.ts";

const file = (text: string, name = "prices.csv") => ({
  name,
  type: name.split(".").at(-1) ?? "",
  bytes: text.length,
  digest: "",
  text,
});
const line = (given: Partial<QuoteLine>): QuoteLine => ({
  asked: "10 stoelen",
  written: "10",
  quantity: 10,
  row: null,
  name: "Stoel",
  price: null,
  currency: "EUR",
  per: null,
  others: [],
  ...given,
});
const digitsOf = (block: string) => block.replaceAll(/[^\S\n]/gu, " ");
const made = (
  request: string,
  lines: QuoteLine[],
  files: ReturnType<typeof file>[],
  uncounted: string[] = []
) => {
  const result = quote({ lines, uncounted, language: "nl" }, request, files);
  return { ...result, block: digitsOf(result.block) };
};
const why = ({ questions }: ReturnType<typeof made>) =>
  questions.map((question) => [question.asked, question.why]);

const chairs = (written: string, quantity = Number(written)) =>
  line({
    asked: `${written} chairs`,
    written,
    quantity,
    row: "Chair;EUR;45",
    name: "Chair",
    price: "45",
  });

describe(quote, () => {
  it("adds up what the request and one row of the list literally say", () => {
    const cases: [string, Partial<QuoteLine>, string, string?][] = [
      ["10 stoelen", {}, "Stoel;EUR;12,50"],
      ["Graag 10x stoelen", { asked: "10x stoelen" }, "Stoel;EUR;12,50"],
      ["10 stuks stoelen", { asked: "10 stuks stoelen" }, "Stoel;EUR;12,50"],
      ["stoelen: 10\nGroet, Bo", { asked: "stoelen: 10" }, "Stoel;EUR;12,50"],
      ["10 stoelen", { per: "per stuk" }, "Stoel;EUR;12,50 per stuk"],
      ["10 stoelen", {}, "ST-100;Stoel;EUR;12,50\nTA-200;Tafel;EUR;80"],
      ["10 stoelen", {}, "4411;Stoel;EUR;12,50\n4412;Tafel;EUR;80,00"],
      ["10 stoelen", {}, "Product;Prijs (EUR)\nStoel;12,50"],
      ["10 stoelen", {}, "Product;Prijs EUR\nStoel;12,50\nTafel;80"],
      ["10 stoelen", {}, "Stoel;euro;12,50"],
      ["10 stoelen", {}, "Stoel;EUR;12,50\nTafel;EUR;1.250"],
      [
        "10 stoelen",
        {},
        "| Product | Prijs |\n| --- | --- |\n| Stoel | € 12,50 |",
        "list.md",
      ],
      ["10 stoelen", {}, "Onze prijzen\nStoel EUR 12,50\nBel ons", "list.pdf"],
    ];
    for (const [request, given, text, name] of cases) {
      const row = text.split("\n").find((each) => each.includes("Stoel")) ?? "";
      const result = made(
        request,
        [line({ row, price: "12,50", ...given })],
        [file(text, name)]
      );
      expect({ text, block: result.block, why: why(result) }).toStrictEqual({
        text,
        block: "Stoel × 10 × € 12,50 = € 125,00\nTotaal € 125,00",
        why: [],
      });
      expect(result.matches).toMatchObject([
        { asked: given.asked ?? "10 stoelen", file: 0, row },
      ]);
    }
  });

  it("reads the plurals and the amounts of all five languages", () => {
    const cases = [
      ["en", "shelves", "Shelf", "€ 1,234.56"],
      ["nl", "eiken stoelen", "Eiken stoel", "€ 1.234,56"],
      ["de", "Stühle", "Stuhl", "1.234,56 €"],
      ["fr", "bureaux", "Bureau", "1 234,56 €"],
      ["es", "luces", "Luz", "€1.234,56"],
    ] as const;
    for (const [language, wish, name, price] of cases) {
      const asked = `6 ${wish}`;
      const row = `${name};EUR;${price}`;
      const given = { asked, written: "6", quantity: 6, row, name, price };
      const result = quote(
        { lines: [line(given)], uncounted: [], language },
        asked,
        [file("Our delivery address.", "notes.txt"), file(row)]
      );
      expect(result).toMatchObject({
        questions: [],
        unreadableFiles: [],
        priceFiles: [1],
        matches: [{ asked, item: name, quantity: 6 }],
      });
      expect(result.block.replaceAll(/\D/gu, "")).toBe("6123456740736740736");
    }
  });

  it("tells a row that says more than its name whole", () => {
    const row = "Stoel;zwart leer;EUR;12,50";
    const { block, matches } = made(
      "10 stoelen",
      [line({ row, price: "12,50" })],
      [file(row)]
    );
    expect([block.split("\n").at(-1), matches[0]?.item]).toStrictEqual([
      "Totaal € 125,00",
      row,
    ]);
  });

  it("reads a grouped count and a number word, and tells the reviewer how", () => {
    const list = [file("Stoel;EUR;12,50")];
    const given = { row: "Stoel;EUR;12,50", price: "12,50" };
    const grouped = ["1.000", "1 000", "1,000"].map((written) =>
      made(
        `${written} stoelen`,
        [
          line({
            ...given,
            asked: `${written} stoelen`,
            written,
            quantity: 1000,
          }),
        ],
        list
      )
    );
    const word = made(
      "Wij willen vijfentwintig stoelen.",
      [
        line({
          ...given,
          asked: "vijfentwintig stoelen",
          written: "vijfentwintig",
          quantity: 25,
        }),
      ],
      list
    );
    expect(grouped.map(({ block }) => block.split("\n").at(-1))).toStrictEqual(
      Array.from({ length: 3 }, () => "Totaal € 12.500,00")
    );
    expect(word).toMatchObject({
      block: "Stoel × 25 × € 12,50 = € 312,50\nTotaal € 312,50",
      matches: [
        { asked: "vijfentwintig stoelen", item: "Stoel", quantity: 25 },
      ],
    });
  });

  it("asks instead of adding up when the row is for a pack, a tier, a size or another unit", () => {
    const cases: [string, Partial<QuoteLine>, string][] = [
      [
        "5 boxes of pens",
        { asked: "5 boxes of pens", name: "Pen", price: "1,00" },
        "Pen;EUR;1,00",
      ],
      [
        "pens: 5 boxes",
        { asked: "pens: 5", name: "Pen", price: "1,00" },
        "Pen;EUR;1,00",
      ],
      ["10 stoelen", { price: "100,00" }, "Stoel (doos van 4);EUR;100,00"],
      ["10 stoelen", { price: "100,00" }, "Stoel;4;EUR;100,00"],
      ["10 stoelen", { price: "100,00" }, "Stoel;x4;EUR;100,00"],
      ["10 stoelen", { price: "100,00" }, "1000;Stoel;EUR;100,00"],
      ["10 stoelen", { price: "9,00" }, "Stoel vanaf 50;EUR;9,00"],
      ["10 stoelen", { price: "9,00" }, "Stoel;EUR;9,00;10,89"],
      [
        "10 stoelen",
        { price: "100,00", per: "per doos" },
        "Stoel;per doos;EUR;100,00",
      ],
      // Also where the model says nothing of it.
      ["10 stoelen", { price: "100,00" }, "Stoel;per doos;EUR;100,00"],
      [
        "3 bureaus 160",
        { asked: "3 bureaus 160", written: "3", quantity: 3, name: "Bureau" },
        "Bureau 120;EUR;9,00",
      ],
    ];
    for (const [request, given, row] of cases) {
      const quantity = Number(/\d+/u.exec(request)?.[0]);
      const result = made(
        request,
        [
          line({
            row,
            written: String(quantity),
            quantity,
            price: "9,00",
            ...given,
          }),
        ],
        [file(row)]
      );
      expect({
        row,
        block: result.block,
        count: result.questions.length,
      }).toStrictEqual({
        row,
        block: "",
        count: 1,
      });
      expect(result.questions[0]?.why).toMatch(/^(?:unit|missing)$/u);
    }
  });

  it("finds every other row that fits, whatever the model says of them", () => {
    const cases: [string, string, string][] = [
      ["5 chairs", "Chair basic;EUR;45", "Chair deluxe;EUR;450"],
      ["5 chairs", "Chair;EUR;45", "Chair;euro;15,00"],
      ["5 chairs", "Chair;EUR;45", "Chair;;15"],
      ["5 shelves", "Shelf;EUR;45", "Shelf oak;EUR;60"],
    ];
    for (const [asked, row, other] of cases) {
      const result = made(
        asked,
        [
          line({
            asked,
            written: "5",
            quantity: 5,
            row,
            name: row.split(";")[0] ?? "",
            price: "45",
          }),
        ],
        [file(row), file(other, "more.csv")]
      );
      expect({
        block: result.block,
        questions: result.questions,
      }).toStrictEqual({
        block: "",
        questions: [
          {
            asked,
            why: "several",
            rows: [
              { file: 0, text: row },
              { file: 1, text: other },
            ],
          },
        ],
      });
    }
    // A tier is a second row for the same words.
    const tiers = "Stoel EUR 12,50\nStoel vanaf 50 EUR 9,00";
    expect(
      why(
        made(
          "100 stoelen",
          [
            line({
              asked: "100 stoelen",
              written: "100",
              quantity: 100,
              row: "Stoel EUR 12,50",
              price: "12,50",
            }),
          ],
          [file(tiers, "list.txt")]
        )
      )
    ).toStrictEqual([["100 stoelen", "several"]]);
    // One only the model sees, such as in another language.
    expect(
      why(
        made(
          "10 stoelen",
          [
            line({
              row: "Stoel;EUR;12,50",
              price: "12,50",
              others: ["Klapstoel;EUR;60"],
            }),
          ],
          [file("Stoel;EUR;12,50\nKlapstoel;EUR;60")]
        )
      )
    ).toStrictEqual([["10 stoelen", "several"]]);
  });

  it("refuses a row, a price or a currency that isn't what was asked for or isn't there", () => {
    const list =
      "Chair deluxe;EUR;450\nPaperclip;EUR;1\nDesk;USD;€ 9\nPine desk;EUR;80";
    const cases: [string, Partial<QuoteLine>][] = [
      ["5 chairs", { row: "Paperclip;EUR;1", name: "Paperclip", price: "1" }],
      ["5 chairs", { row: "Chair;EUR;1", name: "Chair", price: "1" }],
      ["5 chairs", { row: "Chair deluxe;EUR;450", name: "Chair", price: "45" }],
      [
        "5 chairs",
        {
          row: "Chair deluxe;EUR;450",
          name: "Chair",
          price: "450",
          currency: "USD",
        },
      ],
      [
        "5 oak desks",
        { row: "Pine desk;EUR;80", name: "Pine desk", price: "80" },
      ],
      ["5 desks", { row: "Desk;USD;€ 9", name: "Desk", price: "9" }],
    ];
    for (const [asked, given] of cases) {
      const result = made(
        asked,
        [line({ asked, written: "5", quantity: 5, ...given })],
        [file(list)]
      );
      expect({ asked, given, block: result.block }).toStrictEqual({
        asked,
        given,
        block: "",
      });
      expect(result.questions).toHaveLength(1);
    }
  });

  it("asks about every number and listed product the lines leave out", () => {
    const list = [file("Chair;EUR;45\nTable;EUR;90")];
    const five = [chairs("5")];
    const cases: [string, QuoteLine[], string[], string[]][] = [
      ["5 chairs and 3 tables", five, [], ["3 tables", "tables"]],
      ["5 chairs and 3 tables", five, ["3 tables"], ["tables"]],
      ["5 chairs and three tables", five, [], ["tables"]],
      ["5 chairs and 2 lamps", five, [], ["2 lamps"]],
      [
        "We bought 10 chairs last year, now 5 chairs",
        five,
        ["10 chairs last year"],
        ["10 chairs last year"],
      ],
      ["1 500 chairs", [chairs("500")], [], ["1 500 chairs"]],
      ["10-15 chairs", [chairs("15")], ["10"], ["10-15 chairs"]],
      ["5 chairs", [chairs("5", 6)], [], ["5 chairs"]],
    ];
    for (const [request, lines, uncounted, asked] of cases) {
      const result = made(request, lines, list, uncounted);
      expect(result.block).toBe("");
      expect(result.unmatched).toStrictEqual(expect.arrayContaining(asked));
    }
    const dated = made(
      "On 12 January our team of 25 people asked for 5 chairs.",
      five,
      list,
      ["12 January", "25 people"]
    );
    expect(dated).toMatchObject({
      block: "Chair × 5 × € 45,00 = € 225,00\nTotaal € 225,00",
      uncounted: ["12 January", "25 people"],
    });
  });

  it("asks nothing about when a pasted mail was sent, but does about what stands beside a word for it", () => {
    const list = [file("Chair;EUR;45")];
    const unasked = (head: string) =>
      made(`${head}\n\n5 chairs`, [chairs("5")], list).unmatched;

    for (const head of [
      "Sent: Thursday, December 24, 2026 11:02 AM",
      "Date: Thu, Dec 24, 2026 at 3:12\u202FPM",
      "Verzonden: donderdag 24 december 2026 15:12",
      "Gesendet: 24.12.2026 15:12:08",
      "Enviado: jueves, 24 de diciembre de 2026 15:12",
    ]) {
      expect({ head, asked: unasked(head) }).toStrictEqual({ head, asked: [] });
    }
    expect(unasked("Sent: 20 lamps at 12.50")).not.toStrictEqual([]);
    expect(
      unasked("Date: 20 lamps by 24 December 2026, 10:00")
    ).not.toStrictEqual([]);
    // A mail of empty lines doesn't keep it busy.
    const from = performance.now();
    expect([..."\n".repeat(50_000).matchAll(sentLine)]).toStrictEqual([]);
    expect(performance.now() - from).toBeLessThan(1000);
    expect(unasked("Date: Dec 24, 2026 11:02, and 3 lamps")).toStrictEqual([
      "3 lamps",
    ]);
  });

  it("names a list it can't read, also when another file has the price", () => {
    const order = file("Chair EUR 1.00", "order.pdf");
    const ordered = line({
      asked: "5 chairs",
      written: "5",
      quantity: 5,
      row: "Chair EUR 1.00",
      name: "Chair",
      price: "1.00",
    });
    const unread = ["Chair;EUR;1.250", "Chair;1,234", ""].map((text) =>
      made("5 chairs", [ordered], [file(text), order])
    );
    for (const { block, unreadableFiles } of unread) {
      expect({ block, unreadableFiles }).toStrictEqual({
        block: "",
        unreadableFiles: ["prices.csv"],
      });
    }
    const note = made(
      "5 chairs",
      [ordered],
      [file("Ring twice.", "note.txt"), order]
    );
    expect(note).toMatchObject({
      unreadableFiles: [],
      priceFiles: [1],
      matches: [{ file: 1, row: "Chair EUR 1.00" }],
    });
  });

  it("asks when one product comes twice, or in two currencies", () => {
    const list = [file("Chair;EUR;45\nTable;USD;90")];
    const chair = {
      written: "5",
      quantity: 5,
      row: "Chair;EUR;45",
      name: "Chair",
      price: "45",
    };
    const twice = made(
      "5 chairs, and another 5 chairs",
      [
        line({ ...chair, asked: "5 chairs" }),
        line({ ...chair, asked: "5 chairs" }),
      ],
      list
    );
    const mixed = made(
      "5 chairs, 5 tables",
      [
        line({ ...chair, asked: "5 chairs" }),
        line({
          ...chair,
          asked: "5 tables",
          row: "Table;USD;90",
          name: "Table",
          price: "90",
          currency: "USD",
        }),
      ],
      list
    );
    expect([why(twice), twice.block, why(mixed), mixed.block]).toStrictEqual([
      [["5 chairs", "repeated"]],
      "",
      [["5 tables", "currency"]],
      "",
    ]);
  });
});
