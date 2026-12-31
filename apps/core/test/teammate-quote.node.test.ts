// The model that proposes a quote's lines reads a stranger's request and
// files, so it can be wrong or be misled in every field. It may leave a
// product or a unit out, name another row, hide a second one, pass a pack
// for a piece, cut a number in two, or read a price from the wrong file.
// None of that may end in a total: it ends in a question.
import { sentLine } from "@grasp-os/shared/pasted-mail";
import { describe, expect, it } from "vite-plus/test";

import {
  pricesNamed,
  quote,
  withoutOwnPrices,
} from "../src/teammates/quote.ts";
import type { QuoteLine } from "../src/teammates/quote.ts";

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
  uncounted: string[] = [],
  subject = ""
) => {
  const result = quote(
    { lines, uncounted, language: "nl" },
    { subject, task: request },
    files
  );
  return { ...result, block: digitsOf(result.block) };
};
const why = ({ questions }: ReturnType<typeof made>) =>
  questions.map((question) => [question.asked, question.why]);

/** What the model makes of a product it finds in no file. */
const none = (asked: string, given: Partial<QuoteLine> = {}) => {
  const [written = ""] = asked.split(" ");
  const quantity = Number(written);
  return line({
    asked,
    written,
    quantity,
    name: null,
    currency: null,
    ...given,
  });
};
const chairs = (written: string, quantity = Number(written)) =>
  line({
    asked: `${written} chairs`,
    written,
    quantity,
    row: "Chair;EUR;45",
    name: "Chair",
    price: "45",
  });

/** The model's line for a desk of a list in which it is `name`. */
const of = (name: string, count: boolean): QuoteLine =>
  line({
    asked: count ? "3 bureaus" : "bureaus",
    written: count ? "3" : null,
    quantity: count ? 3 : null,
    row: `${name};300,00`,
    name,
    price: "300,00",
  });
/** What ten chairs come to by a table of a Word file with this one row. */
const table = (first: string, row: string, headings = "") =>
  made(
    "10 stoelen",
    [line({ row, price: "8,00" })],
    [file(`${first}\n| --- | --- | --- |\n${headings}${row}`, "list.docx")]
  ).block;
/** The same by a CSV, of which it is the last row. */
const lastOf = (list: string, price = "8,00") =>
  made(
    "10 stoelen",
    [line({ row: list.split("\n").at(-1) ?? "", price })],
    [file(list)]
  ).block;
/** The same where that is of two tables, `next` the headings of the second. */
const below = (heading: string, next: string) =>
  lastOf(`Product;${heading}\nKast;120,00\n${next}\nStoel;8,00`);

/** The price list a small shop writes in Word: no table, whole euros. */
const shopList = `# Price list 2027

Harbour City, step-through: 2,150 euros

Harbour Cargo, long tail for two children: 3,490 euros

Child seat for the Cargo: 129 euros`;
/** What two of a product called Harbour Cargo come to by `text`. */
const cargos = (
  asked: string,
  text: string,
  row: string,
  price: string,
  name = "list.docx"
) =>
  made(
    asked,
    [
      line({
        asked,
        written: "two",
        quantity: 2,
        row,
        name: "Harbour Cargo",
        price,
      }),
    ],
    [file(text, name)]
  );
const bikesUnder = (title: string) =>
  `${title}\nHarbour City;EUR;2150\nHarbour Cargo;EUR;3490`;
/** Why `asked` has no price by a CSV with `text`. */
const cargoAsk = (asked: string, text: string) =>
  why(cargos(asked, text, "Harbour Cargo;EUR;3490", "3490", "list.csv")).map(
    ([, each]) => each
  );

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

  it("takes a price from a list written as text, in whole amounts", () => {
    const result = cargos(
      "two Harbour Cargo",
      shopList,
      "Harbour Cargo, long tail for two children: 3,490 euros",
      "3,490"
    );
    expect(why(result)).toStrictEqual([]);
    expect(result.block).toBe(
      "Harbour Cargo × 2 × € 3.490,00 = € 6.980,00\nTotaal € 6.980,00"
    );
  });

  it("reads three digits behind a separator as thousands only where the list shows that it writes them so", () => {
    const totals = [
      "Desk: 129 euros",
      "Desk: 129.00 euros",
      "Desk: 1,250.00 euros",
      // As a decimal it would be 3.49.
      "Desk: 12,50 euros",
      "Desk: 1.250,00 euros",
      "Screw: 0,125 euros",
      "Desk: 129 euros\nScrew: 0,125 euros",
      "Desk: 129 euros\nPen: 1,5 euros",
      "Desk: 129 euros\nChair: 1.250 euros",
      "Desk: 2,150 euros",
      "Desk: 129 euros\nBolt: 1,125 euros",
      "Desk: 129.00 euros\nBolt: 1,125 euros",
      // Three-decimal or four-decimal prices prove the mark is a decimal separator.
      "Machine: 1.234,500 euros\nDelivery: 50 euros",
      "Bolt: 1,2500 euros\nDelivery: 50 euros",
      "Machine: 1234,500 euros\nDelivery: 50 euros",
      // A number that is no price shows nothing.
      "Desk, 80 cm: on request",
    ].map((other) => {
      const { block } = cargos(
        "two Harbour Cargo",
        `Harbour Cargo: 3,490 euros\n${other}`,
        "Harbour Cargo: 3,490 euros",
        "3,490"
      );
      return [other, block.split("\nTotaal ")[1] ?? ""];
    });
    expect(totals).toStrictEqual([
      ["Desk: 129 euros", "€ 6.980,00"],
      ["Desk: 129.00 euros", "€ 6.980,00"],
      ["Desk: 1,250.00 euros", "€ 6.980,00"],
      ["Desk: 12,50 euros", ""],
      ["Desk: 1.250,00 euros", ""],
      ["Screw: 0,125 euros", ""],
      ["Desk: 129 euros\nScrew: 0,125 euros", ""],
      ["Desk: 129 euros\nPen: 1,5 euros", ""],
      ["Desk: 129 euros\nChair: 1.250 euros", ""],
      ["Desk: 2,150 euros", ""],
      ["Desk: 129 euros\nBolt: 1,125 euros", ""],
      ["Desk: 129.00 euros\nBolt: 1,125 euros", "€ 6.980,00"],
      ["Machine: 1.234,500 euros\nDelivery: 50 euros", ""],
      ["Bolt: 1,2500 euros\nDelivery: 50 euros", ""],
      ["Machine: 1234,500 euros\nDelivery: 50 euros", ""],
      ["Desk, 80 cm: on request", ""],
    ]);
    // A 3-decimal currency (KWD) must not treat three trailing digits as thousands.
    const kwd = made(
      "two Harbour Cargo",
      [
        line({
          asked: "two Harbour Cargo",
          written: "two",
          quantity: 2,
          row: "Harbour Cargo: 3.490 KWD",
          name: "Harbour Cargo",
          price: "3.490",
          currency: "KWD",
        }),
      ],
      [file("Harbour Cargo: 3.490 KWD\nDesk: 129 KWD", "list.docx")]
    );
    expect(kwd.block).toBe("");
  });

  it.each([
    // A price without a currency beside it rules thousands out, whatever else the list has.
    ["Product;Price", "Harbour Cargo;3,490 EUR", "Screw;0,125\nDesk;49 EUR"],
    [
      "Product;Price",
      "Harbour Cargo;3,490 EUR",
      "Screw;0,125\nDesk;49 EUR\nBell;15 USD",
    ],
    ["Product;Cost", "Harbour Cargo;3,490 EUR", "Screw;0,125\nDesk;49 EUR"],
    ["Product;Price (EUR)", "Harbour Cargo;3,490", "Desk;49\nLamp;1 234,50"],
    [
      "Product;Price (EUR)",
      "Harbour Cargo;3,490",
      "Desk;49\nLamp;12,50 excl. VAT",
    ],
    ["Product;Price;Weight", "Harbour Cargo;3,490 EUR;", "Desk;49 EUR;12,5"],
    // What is no price in its currency shows nothing.
    ["Product;Price;Weight", "Harbour Cargo;3,490 EUR;", "Desk;;12.50"],
    ["Product;Price EUR;Price USD", "Harbour Cargo;3,490 EUR;", "Desk;;12.50"],
    [
      "Product;Price;Currency",
      "Harbour Cargo;3,490 CAD;CAD",
      "Desk;$12.50;USD",
    ],
    ["Product;Price CAD;Price USD", "Harbour Cargo;3,490 CAD;", "Desk;;$12.50"],
    [
      "Product;Price GBP;Weight (pounds)",
      "Harbour Cargo;3,490;",
      "Desk;;12.50",
    ],
    ["Product;Price", "Harbour Cargo;3,490 GBP", "Desk;12.50 pounds"],
    ["Price list 2027", "Harbour Cargo;GBP;3,490", "Desk weight;pounds;12.50"],
    ["Product;Price", "Harbour Cargo;3,490 EUR", "Desk;12.50 USD"],
  ])(
    "asks about a price that can be read in two ways: %s / %s / %j",
    (head, row, others) => {
      const text = `${head}\n${row}\n${others}`;
      const currency = /CAD|GBP/u.exec(`${row}${head}`)?.[0] ?? "EUR";
      const priced = (price: string) =>
        made(
          "two Harbour Cargo",
          [
            line({
              asked: "two Harbour Cargo",
              written: "two",
              quantity: 2,
              row: row.replace("3,490", price),
              name: "Harbour Cargo",
              price,
              currency,
            }),
          ],
          [file(text.replace("3,490", price))]
        ).block;

      expect(priced("3,490")).toBe("");
      // The same row has a price where that can be read in one way.
      expect(priced("3490")).toContain("6.980,00");
    }
  );

  it.each([
    [
      "Product;Price",
      "Harbour Cargo;3,490 EUR",
      "Desk;129.00 EUR\nBell;15 USD",
    ],
    ["Product;Price EUR", "Harbour Cargo;3,490", "Desk;129.00"],
    ["Price list 2027", "Harbour Cargo;GBP;3,490", "Desk;GBP;12.50"],
    ["Product;Cost", "Harbour Cargo;3,490 EUR", "Desk;49 EUR"],
    ["Product;Price", "Harbour Cargo;$3,490", "Desk;$12.50"],
  ])(
    "takes thousands for shown by a sure price in the same currency: %s / %s / %j",
    (head, row, others) => {
      const { block } = made(
        "two Harbour Cargo",
        [
          line({
            asked: "two Harbour Cargo",
            written: "two",
            quantity: 2,
            row,
            name: "Harbour Cargo",
            price: "3,490",
            currency:
              /GBP/u.exec(row)?.[0] ?? (row.includes("$") ? "USD" : "EUR"),
          }),
        ],
        [file(`${head}\n${row}\n${others}`)]
      );

      expect(block).toContain("6.980,00");
    }
  );

  it("knows a product by its name with what the title says it is, and by no other word", () => {
    for (const title of [
      "Bikes",
      "# Our bikes 2027",
      "Price list e-bikes",
      "Bike;Currency;Price",
    ]) {
      expect([
        title,
        cargoAsk("two Harbour Cargo bikes", bikesUnder(title)),
      ]).toStrictEqual([title, []]);
    }
    for (const [asked, text] of [
      // Nothing says that it is one.
      ["two Harbour Cargo bikes", bikesUnder("Price list 2027")],
      // Something for the bike, or another product.
      ["two Harbour Cargo bike seats", bikesUnder("Bikes")],
      ["two Harbour Cargo lamps", bikesUnder("Bikes and lamps")],
      ["two Harbour Cargo lamps", bikesUnder("Lamps on request")],
      ["two Harbour Cargo lamps", bikesUnder("Lamp;;on request")],
      // A line among the rows may be a product without a price.
      ["two Harbour Cargo lamps", `Desk;EUR;80\n${bikesUnder("Lamps")}`],
      // The title of the part before it.
      [
        "two Harbour Cargo bikes",
        `Bikes\nDesk;EUR;80\n${bikesUnder("# Seats")}`,
      ],
      // A generic heading or new table header after rows clears the earlier kind.
      [
        "two Harbour Cargo bikes",
        `# Bikes\nDesk;EUR;80\n${bikesUnder("# Other products")}`,
      ],
      [
        "two Harbour Cargo bikes",
        `# Bikes\nDesk;EUR;80\n${bikesUnder("Product;Currency;Price")}`,
      ],
      // An exclusion note, negative heading or sentence is no product kind.
      ["two Harbour Cargo bikes", bikesUnder("Excluding bikes")],
      ["two Harbour Cargo bikes", bikesUnder("No bikes")],
      ["two Harbour Cargo bikes", bikesUnder("Nor bikes")],
      ["two Harbour Cargo velos", bikesUnder("Pas de vélos")],
      ["two Harbour Cargo bicicletas", bikesUnder("Ni bicicletas")],
      ["two Harbour Cargo bikes", bikesUnder("Excluding bikes (incl. VAT)")],
      [
        "two Harbour Cargo delivery",
        `# Price list 2027\nExcl. delivery\nHarbour City;EUR;2150\nHarbour Cargo;EUR;3490`,
      ],
      [
        "two Harbour Cargo delivery",
        `# Price list 2027\nPrices exclude delivery.\nHarbour City;EUR;2150\nHarbour Cargo;EUR;3490`,
      ],
    ] as const) {
      expect([asked, text, cargoAsk(asked, text)]).toStrictEqual([
        asked,
        text,
        ["missing"],
      ]);
    }
    // A positive heading that mentions VAT still names its kind.
    expect(
      cargoAsk("two Harbour Cargo bikes", bikesUnder("Bikes (excl. VAT)"))
    ).toStrictEqual([]);
    // Which of the bikes, it doesn't say.
    expect(cargoAsk("two Harbour bikes", bikesUnder("Bikes"))).toStrictEqual([
      "several",
    ]);
    expect(cargoAsk("two bikes", bikesUnder("Bikes"))).not.toStrictEqual([]);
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
        { subject: "", task: asked },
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

  it("tells whatever a row, or the heading over its price, says besides", () => {
    const leather = "Stoel;zwart leer;EUR;12,50";
    const plain = "Stoel;12,50";
    const cases: [string, string, string][] = [
      [leather, leather, leather],
      // It may be a pack's price, or what the company pays itself.
      [
        `Produkt;Packungspreis EUR\n${plain}`,
        plain,
        "Stoel (Packungspreis EUR)",
      ],
      [
        `Produit;Prix achat EUR HT\n${plain}`,
        plain,
        "Stoel (Prix achat EUR HT)",
      ],
      // Where its VAT is from, if not from the row itself.
      [
        `Product;Verkoopprijs EUR excl. btw\n${plain}`,
        plain,
        "Stoel (Verkoopprijs EUR excl. btw)",
      ],
      [
        `Product;EUR\n${plain}\nAlle prijzen zijn excl. btw en zonder transport.`,
        plain,
        "Stoel (EUR ; Alle prijzen zijn excl. btw)",
      ],
      [
        `Product;EUR\n${plain}\n${"Wij leveren graag. ".repeat(20)}Alle prijzen zijn excl. btw.`,
        plain,
        "Stoel",
      ],
      [
        `Product;EUR\n${plain}\nExcl. btw\nIncl. btw`,
        plain,
        "Stoel (EUR ; Excl. btw ; Incl. btw)",
      ],
      [
        `Product;EUR excl. btw\n${plain}\nAlle prijzen excl. btw`,
        plain,
        "Stoel (EUR excl. btw)",
      ],
      [`Product;Prijs EUR p/st\n${plain}`, plain, "Stoel"],
      [`Product;Prijs in EUR\n${plain}`, plain, "Stoel"],
      // However short: a pack, so many of them, a unit.
      ...["VE EUR", "Prijs (EUR) x 100", "Preis (EUR) ab 10 Stk."].map(
        (over): [string, string, string] => [
          `Product;${over}\n${plain}`,
          plain,
          `Stoel (${over})`,
        ]
      ),
      ["Stoel;m;12,50 EUR", "Stoel;m;12,50 EUR", "Stoel;m;12,50 EUR"],
      // What can be a heading as well as a row without a price, where it says another unit or VAT.
      [
        `Product;Prijs EUR\nKast;120,00\n\nEnveloppen;Per 100\n${plain}`,
        plain,
        "Stoel (Prijs EUR ; Per 100)",
      ],
      [
        `Product;Prijs EUR excl. btw\nMontage;incl. btw\n${plain}`,
        plain,
        "Stoel (Prijs EUR excl. btw ; incl. btw)",
      ],
      [
        `Product;Prijs EUR\nKast;120,00\nMontage;prijs per uur\n${plain}`,
        plain,
        "Stoel (Prijs EUR ; prijs per uur)",
      ],
      [
        `Groep;Product;Prijs EUR\nService;Advies;incl. btw\nMeubels;${plain}`,
        `Meubels;${plain}`,
        `Meubels;${plain} (Prijs EUR ; incl. btw)`,
      ],
      [
        `Product;Prijs EUR\nKast;120,00\nArtikel;Per 100\n${plain}`,
        plain,
        "Stoel (Prijs EUR ; Per 100)",
      ],
      [
        `Product;Price EUR\nKast;120,00\nMeubels;Agreed price incl. VAT\n${plain}`,
        plain,
        "Stoel (Price EUR ; Agreed price incl. VAT)",
      ],
      // VAT between two rows can be of the one above it alone.
      [
        `Product;Prijs EUR\nKast;1995\n;incl. btw\n${plain}`,
        plain,
        "Stoel (Prijs EUR ; incl. btw)",
      ],
      // Below an empty line another list may begin, or the one above it goes on.
      [
        `Product;Inkoop EUR\nKast;120,00\n\nKrukken;Verkoopprijs excl. btw\n${plain}`,
        plain,
        "Stoel (Verkoopprijs excl. btw ; Inkoop EUR)",
      ],
      // By whose word it says VAT, where that may be such a row.
      [
        `Montage;prijs EUR incl. btw\n${plain}`,
        plain,
        "Stoel (prijs EUR incl. btw)",
      ],
      [
        `Product;Prijs EUR\nMontage;op aanvraag\nKast;EUR 1995 incl. btw\n${plain}`,
        plain,
        "Stoel",
      ],
    ];
    for (const [list, row, told] of cases) {
      const { block, matches } = made(
        "10 stoelen",
        [line({ row, price: "12,50" })],
        [file(list)]
      );
      expect([block.includes("€ 125,00"), matches[0]?.item]).toStrictEqual([
        true,
        told,
      ]);
    }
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
      ["10 stoelen", { price: "100,00", per: "EUR/m" }, "Stoel;EUR;100,00"],
      ["10 stoelen", { price: "100,00", per: "100" }, "Stoel;EUR;100,00"],
      // Also where the model says nothing of it.
      ["10 stoelen", { price: "100,00" }, "Stoel;per doos;EUR;100,00"],
      ["10 stoelen", { price: "55,00" }, "Stoel;55,00 € HT/h"],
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

  it("takes a short number for an article's own where its heading says so, never for how many there are", () => {
    const total = "Stoel × 10 × € 8,00 = € 80,00";
    const cases = [
      ...["Art.nr.", "Artikel", "Nr", "Item no.", "N° article", "SKU"].map(
        (heading) => [heading, "12", total]
      ),
      ["Artikel", "12-34", total],
      ["Artikel", "12 stuks", ""],
      ["Artikel", "60×40", ""],
      ["Artikel", "12,5", ""],
      ...["", "Aantal", "Items", "Omschrijving", "Type", "Doos"].map(
        (heading) => [heading, "12", ""]
      ),
    ];
    for (const [heading = "", code = "", block = ""] of cases) {
      const list = `${heading};Product;Prijs EUR\n;Kast;9,00\n${code};Stoel;8,00`;
      expect([heading, code, lastOf(list).split("\n")[0]]).toStrictEqual([
        heading,
        code,
        block,
      ]);
    }
    // Nor is it the price of a product that has none.
    const unpriced = "Art.nr.;Product;Prijs EUR\n1041;Kast;9,00\n1042;Stoel;";
    expect(lastOf(unpriced, "1042")).toBe("");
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

  it("goes by the currency a list names, not by a size, a type or a name in it that looks like one", () => {
    // Beside a row that names none: one odd product stops no other.
    const names =
      "T-shirt L,Verf 5 L,Band 205/55 R16,PIR plaat R 4.5,L-profiel 40x40,Schuurpapier K 80,Vervoer per KM,Zwarte lei,PEN BLAUW,COFFEE CUP,Tafel in USD".split(
        ","
      );
    const headings: [string, string, string][] = [
      ["Prijs EUR/stuk", "EUR", "€ 80,00"],
      ["Prijs in EUR.", "EUR", "€ 80,00"],
      ["Prijs [eur]", "EUR", "€ 80,00"],
      ["Prijs EUR excl. 21% btw", "EUR", "€ 80,00 excl. btw"],
      ["P.U. HT EUR", "EUR", "€ 80,00 excl. btw"],
      ["Pris kr/st", "SEK", "kr 80,00"],
      ["Pris SEK", "SEK", "kr 80,00"],
      ["Pris 2026 i SEK", "SEK", "kr 80,00"],
      ["Net CAD", "CAD", "$ 80,00"],
      ["Price ($)", "CAD", "$ 80,00"],
      ["Price", "EUR", ""],
    ];
    const titles: [string, string, string][] = [
      ["ALL PRICES 2026\nProduct;Price", "ALL", ""],
      ["CAD DRAWINGS 2026\nProduct;Price", "CAD", ""],
      ["Prijslijst CAD tekeningen 2026\nProduct;Prijs", "CAD", ""],
      ["ALL PRICES IN EUR (2026)\nProduct;Price", "EUR", "€ 80,00"],
      ["ALL PRICES IN EUR\nProduct;Price", "EUR", "€ 80,00"],
      ["CAD TEKENINGEN\nProduct;Prijs SEK", "SEK", "kr 80,00"],
      ["CAD TEKENINGEN\nProduct;Netto - EUR", "EUR", "€ 80,00"],
      ["Prijzen in SEK\nProduct;Prijs EUR", "EUR", ""],
      ["Price in EUR excl. 21% VAT, net SEK\nProduct;Price", "EUR", ""],
    ];
    const cases = [
      ...names.map((name) => [
        `Product;Prijs EUR\n${name};80,00`,
        "EUR",
        "€ 80,00",
      ]),
      ...headings.map(([heading, ...rest]) => [`Product;${heading}`, ...rest]),
      ...titles,
    ];
    for (const [list = "", currency = "", total = ""] of cases) {
      const { block } = made(
        "10 stoelen",
        [line({ row: "Stoel;8,00", price: "8,00", currency })],
        [file(`${list}\nStoel;8,00`)]
      );
      expect([list, block.split("\nTotaal ")[1] ?? ""]).toStrictEqual([
        list,
        total,
      ]);
    }
  });

  it("reads a table in the currency of its own heading, and asks where another stands beside it or between its rows", () => {
    const first = "Product;Price EUR\nKast;100,00\n";
    const both = `${first}\nPrices in SEK\nProduct;Price SEK\nStoel;8,00`;
    const cases: [string, string, string, string][] = [
      [both, "Kast;100,00", "EUR", "€ 1.000,00"],
      [both, "Kast;100,00", "SEK", ""],
      [both, "Stoel;8,00", "SEK", "kr 80,00"],
      [both, "Stoel;8,00", "EUR", ""],
      [`${first}\nPrices in SEK\nProduct;Price\nStoel;8,00`, "", "EUR", ""],
      [`${first}\nPrices in USD\nProduct;Price ($)\nStoel;8,00`, "", "CAD", ""],
      [`${first}\nProduct;Price\nTafel;200 USD\nStoel;8,00`, "", "EUR", ""],
      [`${first}Prices in USD (2026)\nStoel;8,00`, "", "EUR", ""],
      [";Price EUR\nKast;100,00\n;Pris 2026 SEK\nStoel;8,00", "", "EUR", ""],
      ["Product;Price EUR;Pris SEK\nStoel;-;8,00", "Stoel;-;8,00", "EUR", ""],
      ["Product;Net CAD;Price EUR\nStoel;8,00;-", "Stoel;8,00;-", "EUR", ""],
    ];
    for (const [list, given, currency, total] of cases) {
      const row = given || "Stoel;8,00";
      const [name = ""] = row.split(";");
      const price = /[\d,]+/u.exec(row)?.[0] ?? "";
      const asked = `10 ${name}`;
      const { block } = made(
        asked,
        [line({ asked, row, name, price, currency })],
        [file(list)]
      );
      expect([list, row, block.split("\nTotaal ")[1] ?? ""]).toStrictEqual([
        list,
        row,
        total,
      ]);
    }
  });

  it("reads the price of a product whose own name looks like a currency, and none that is in another", () => {
    const list =
      "Nr;Product;Prijs EUR\n1;T-shirt L;12,50\n2;PEN BLAUW;1,20\n3;COFFEE CUP;2,00\n4;Tafel;900 kr\n5;Bank;R$ 45";
    const cases: [string, string, string, string, string][] = [
      ["5 T-shirts L", "T-shirt L", "12,50", "EUR", "€ 62,50"],
      ["5 pennen blauw", "PEN BLAUW", "1,20", "EUR", "€ 6,00"],
      ["5 coffee cups", "COFFEE CUP", "2,00", "EUR", "€ 10,00"],
      ["5 tafels", "Tafel", "900", "EUR", ""],
      ["5 tafels", "Tafel", "900", "SEK", "kr 4.500,00"],
      ["5 banken", "Bank", "45", "USD", ""],
      ["5 banken", "Bank", "45", "BRL", "R$ 225,00"],
    ];
    for (const [asked, name, price, currency, total] of cases) {
      const row = list.split("\n").find((each) => each.includes(name)) ?? "";
      const { block } = made(
        asked,
        [
          line({
            asked,
            written: "5",
            quantity: 5,
            row,
            name,
            price,
            currency,
          }),
        ],
        [file(list)]
      );
      expect([
        asked,
        currency,
        block.split("\nTotaal ")[1] ?? "",
      ]).toStrictEqual([asked, currency, total]);
    }
  });

  it("takes the size that is asked for, and asks which where the request doesn't say", () => {
    const list =
      "Product;Prijs EUR\nPolo S;10,00\nPolo M;11,00\nPolo L;12,00\nPolo XL;13,00\nPolo 2XL;14,00\nMuts;5,00\nMuts L;6,00\nCamera S;80,00\nCamera M;90,00";
    const cases: [string, string, string][] = [
      ["5 polo's L", "Polo L;12,00", "€ 60,00"],
      ["5 polo's XL", "Polo XL;13,00", "€ 65,00"],
      ["5 polo's 2XL", "Polo 2XL;14,00", "€ 70,00"],
      // Not the one that is asked for.
      ["5 polo's L", "Polo XL;13,00", ""],
      ["5 polo's M/L", "Polo L;12,00", ""],
      // The "'s" is no size.
      ["5 camera's", "Camera S;80,00", ""],
      ["5 mutsen L", "Muts L;6,00", ""],
    ];
    for (const [asked, row, total] of cases) {
      const [name = "", price = ""] = row.split(";");
      const result = made(
        asked,
        [line({ asked, written: "5", quantity: 5, row, name, price })],
        [file(list)]
      );
      expect([
        asked,
        row,
        result.block.split("\nTotaal ")[1] ?? "",
        why(result),
      ]).toStrictEqual([
        asked,
        row,
        total,
        total === "" ? [[asked, "several"]] : [],
      ]);
    }
    // Units, abbreviations, hyphenated codes and multi-size asks are not one unambiguous size.
    const asks: [string, string, string, string][] = [
      [
        "5 polo's M/L",
        "Product;Prijs EUR\nPolo S;10,00\nPolo L;12,00",
        "Polo L;12,00",
        "5 polo's M/L",
      ],
      [
        "5 m kabel",
        "Product;Prijs EUR\nKabel M;10,00\nKabel L;25,00",
        "Kabel M;10,00",
        "5 m kabel",
      ],
      [
        "5 tafels per m",
        "Product;Prijs EUR\nTafel M;10,00\nTafel L;25,00",
        "Tafel M;10,00",
        "5 tafels per m",
      ],
      [
        "5 stoelen m.b.t. offerte",
        "Product;Prijs EUR\nStoel M;10,00\nStoel L;25,00",
        "Stoel M;10,00",
        "5 stoelen m.b.t.",
      ],
      [
        "5 T-shirts L",
        "Product;Prijs EUR\nT-shirt S-100;10,00\nT-shirt L-200;25,00",
        "T-shirt L-200;25,00",
        "5 T-shirts L",
      ],
    ];
    for (const [task, rows, row, asked] of asks) {
      const [name = "", price = ""] = row.split(";");
      const result = made(
        task,
        [line({ asked, written: "5", quantity: 5, row, name, price })],
        [file(rows)]
      );
      expect([task, result.block, why(result)]).toStrictEqual([
        task,
        "",
        [[asked, "several"]],
      ]);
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

  it("gives the price of what is asked for without a number, of each product that fits, and adds nothing up", () => {
    const list =
      "4101;Kruk Noor;89,00\n4102;Kruk Noor met leuning;104,00\n4210;Bureaustoel Tess;245,00\n4306;Bureau Wim;385,00";
    const cost = (asked: string, given: Partial<QuoteLine> = {}) =>
      line({ asked, written: null, quantity: null, name: null, ...given });
    const tess = {
      row: "4210;Bureaustoel Tess;245,00",
      name: "Bureaustoel Tess",
      price: "245,00",
    };
    const noor = {
      row: "4101;Kruk Noor;89,00",
      name: "Kruk Noor",
      price: "89,00",
    };
    const said = "Bureaustoel Tess: € 245,00 per stuk";
    const cases: [string, QuoteLine[], string, string?][] = [
      ["Wat kosten bureaustoelen?", [cost("bureaustoelen", tess)], said],
      [
        "Wat kosten jullie krukken?",
        [cost("krukken", noor)],
        "Kruk Noor: € 89,00 per stuk\nKruk Noor met leuning: € 104,00 per stuk",
      ],
      [
        "Graag 2 bureaus. Wat kosten bureaustoelen?",
        [
          line({
            asked: "2 bureaus",
            written: "2",
            quantity: 2,
            row: "4306;Bureau Wim;385,00",
            name: "Bureau Wim",
            price: "385,00",
          }),
          cost("bureaustoelen", tess),
        ],
        `Bureau Wim × 2 × € 385,00 = € 770,00\nTotaal € 770,00\n${said}`,
      ],
      // By the hour it is no price for a piece, said behind the price or only beside it.
      ...(
        [
          ["Montage;55,00/uur", ""],
          ["Montage;55,00;uur", "Montage: € 55,00"],
        ] as const
      ).map(([row, block]): [string, QuoteLine[], string, string] => [
        "Wat kost montage?",
        [cost("montage", { row, name: "Montage", price: "55,00" })],
        block,
        row,
      ]),
      // A number the model made up, half of one, or one it kept to itself.
      [
        "Wat kosten bureaustoelen?",
        [cost("bureaustoelen", { ...tess, written: "1", quantity: 1 })],
        "",
      ],
      [
        "Wat kosten bureaustoelen?",
        [cost("bureaustoelen", { ...tess, quantity: 1 })],
        "",
      ],
      ["Wat kosten 12 bureaustoelen?", [cost("bureaustoelen", tess)], ""],
      // A tier, a pack, two prices for one name and a price in two readings.
      ...[
        "Bureaustoel Tess vanaf 50;200,00",
        "Bureaustoel Tess;per doos;900,00",
        "Bureaustoel Tess;199,00",
        "Bureaustoel Max;1.250",
        // What it is bought for, and the price of another customer.
        "Bureaustoel Tess inkoop;120,00",
        "Voorbeeld BV;Bureaustoel Tess;200,00",
      ].map((row): [string, QuoteLine[], string, string] => [
        "Wat kosten bureaustoelen?",
        [cost("bureaustoelen", tess)],
        "",
        row,
      ]),
    ];
    for (const [request, lines, block, more] of cases) {
      const files = [file(`Nr;Product;EUR\n${list}\n${more ?? ""}`)];
      const result = made(request, lines, files);
      expect({ request, more, block: result.block }).toStrictEqual({
        request,
        more,
        block,
      });
      expect(result.questions.length > 0).toBe(block === "");
    }
    const kinds = ["Ada", "Bob", "Cas", "Dan", "Eva", "Fay"];
    const many = kinds.map((name) => `Kruk ${name};50,00`);
    const row = { row: "Kruk Ada;50,00", name: "Kruk Ada", price: "50,00" };
    expect(
      why(
        made(
          "Wat kosten krukken?",
          [cost("krukken", row)],
          [file(`Product;EUR\n${many.join("\n")}`)]
        )
      )
    ).toStrictEqual([["krukken", "several"]]);
  });

  it("asks about a row that names another customer, whose name and price go to nobody else", () => {
    const costs = "Wat kosten jullie bureaus?";
    const cases: [string, string, boolean, string][] = [
      // Whose it is stands in the name, or in a column of its own.
      ...[
        "Bureau voor Voorbeeld BV",
        "Bureau (Voorbeeld B.V.)",
        "Bureau Voorbeeld GmbH",
      ].flatMap((name): [string, string, boolean, string][] => [
        [name, costs, false, ""],
        [name, "Graag 3 bureaus.", true, ""],
        // To that customer it is their own.
        [
          name,
          `${costs}\n\nGroet, Voorbeeld BV`,
          false,
          `${name}: € 300,00 per stuk`,
        ],
      ]),
      // What it is for is no customer, with a capital or not, nor is what was asked for.
      ...[
        "Bureau voor twee personen",
        "Bureau voor Kinderen",
        "Bureau für Büro",
        "Bureau SL",
        "Bureau Noor SA",
        "Bureau BV-200",
      ].map((name): [string, string, boolean, string] => [
        name,
        costs,
        false,
        `${name}: € 300,00 per stuk`,
      ]),
    ];
    for (const [name, request, count, block] of cases) {
      const files = [file(`Product;EUR\n${name};300,00`)];
      const result = made(request, [of(name, count)], files);
      // Only a real one is told to the reviewer.
      const customers = block !== "" && request !== costs ? 1 : 0;
      expect({
        name,
        request,
        block: result.block,
        customers: result.customers.length,
      }).toStrictEqual({ name, request, block, customers });
      expect(result.questions.length > 0).toBe(block === "");
    }
    // One of several, and one the model gives the name of the plain row.
    // There a name alone is enough: nobody chose the row it stands in.
    const plainRow = "Bureau;385,00";
    const both = ["Voorbeeld BV", "Voorbeeld", "de Voorbeeld"].map((name) =>
      made(
        costs,
        [
          line({
            asked: "bureaus",
            written: null,
            quantity: null,
            row: plainRow,
            name: "Bureau",
            price: "385,00",
          }),
        ],
        [file(`Product;EUR\n${plainRow}\nBureau voor ${name};300,00`)]
      )
    );
    expect(both.map((each) => [each.block, why(each)])).toStrictEqual(
      both.map(() => ["", [["bureaus", "several"]]])
    );
    const hidden = { ...of("Bureau", true), row: "Voorbeeld;Bureau;300,00" };
    const column = (request: string, price = "EUR") =>
      made(request, [hidden], [file(`Klant;Product;${price}\n${hidden.row}`)]);
    // Also where the heading over its price has a year.
    expect(
      ["EUR", "2026 EUR"].map((price) => why(column("Graag 3 bureaus.", price)))
    ).toStrictEqual([[["3 bureaus", "missing"]], [["3 bureaus", "missing"]]]);
    const own = column("Graag 3 bureaus. Groet, Voorbeeld");
    expect(own.block).toContain("Totaal € 900,00");
    // Anybody can write that name, so whoever checks it hears whose price it is.
    expect(own.customers).toStrictEqual(["Voorbeeld"]);
    // By their number too, and by a name that the request has a word of.
    const numbered = { ...of("Bureau", true), row: "10421;Bureau;300,00" };
    const byNumber = (said: string) => {
      const list = `Debiteurnr.;Product;EUR\n${numbered.row}\n10422;Stoel;90,00`;
      const { block, customers } = made(
        `Graag 3 bureaus. ${said}`,
        [numbered],
        [file(list)],
        [said]
      );
      return [block !== "", customers];
    };
    const alike = "Bureau (Bureau BV)";
    expect([
      byNumber("Ons klantnummer is 1042."),
      byNumber("Ons klantnummer is 10421."),
      made(
        "Graag 3 bureaus.",
        [{ ...of("Bureau", true), row: `${alike};300,00` }],
        [file(`Product;EUR\n${alike};300,00`)]
      ).customers,
    ]).toStrictEqual([[false, []], [true, ["10421"]], ["Bureau BV"]]);
    // A word of the request that is part of another's name makes it no less another's.
    const office: [string, string, string][] = [
      [
        "Klant;Product;EUR",
        "Voorbeeld Kantoor GmbH;Bureau;300,00",
        "Voorbeeld Kantoor GmbH",
      ],
      [
        "Product;EUR",
        "Bureau (Voorbeeld Kantoor BV);300,00",
        "Voorbeeld Kantoor BV",
      ],
    ];
    for (const [heading, row, name] of office) {
      const asked = (request: string) => {
        const { block, customers } = made(
          request,
          [{ ...of("Bureau", true), row }],
          [file(`${heading}\n${row}`)]
        );
        return [block, customers];
      };
      expect(asked("Graag 3 bureaus voor ons kantoor.")).toStrictEqual([
        "",
        [],
      ]);
      expect(
        asked("Graag 3 bureaus voor de prijs van Voorbeeld Kantoor.")
      ).toStrictEqual([expect.stringContaining("Totaal € 900,00"), [name]]);
    }
  });

  it("lets a reply name a price of the company's own words, never another one, nor one for a product of a list", () => {
    const bought = "Eiken bureau;€ 210,00;€ 385,00";
    const ours = [
      "9 euro per gebruiker per maand, tot 100 gebruikers. Levering kost € 1.250,00.",
      "An oak desk can go down to 340 euros.",
      bought,
    ];
    const list = [file("Oak desk;EUR;385,00")];
    const cases: [string, string, ReturnType<typeof file>[], boolean][] = [
      ["Het is 9 euro per gebruiker per maand.", "Wat kost het?", [], true],
      ["It is €9 a month.", "What is it?", [], true],
      ["Levering kost 1250 euro.", "Wat kost levering?", list, true],
      // "Voor" stands in the list too, and says nothing of what is asked.
      [
        "Het is 9 euro voor één gebruiker.",
        "Wat kost het voor ons?",
        [file("Kast voor boeken;EUR;385,00")],
        true,
      ],
      ["It is $9 a month.", "What is it?", [], false],
      // A number that stands beside no currency there is no price.
      ["It is 100 euros a month.", "What is it?", [], false],
      ["For 9 euros, and 77 euros back.", "What is it?", [], false],
      ["It is 90 euros a year.", "What is it?", [], false],
      ["It is 9.50 euros.", "What is it?", [], false],
      ["That is 340 euros.", "What does an oak desk cost?", list, false],
      ["Our desks are 340 euros.", "What do you charge?", list, false],
      [
        "Dat is 9 euro.",
        "Wat kosten krukken?",
        [file("Kruk Noor;EUR;89,00")],
        false,
      ],
      // A list with two prices in a row, or one that reads in two ways, has it too.
      [
        "An oak desk is € 210,00.",
        "What does an oak desk cost?",
        [file("Oak desk;€ 210,00;€ 385,00")],
        false,
      ],
      [
        "An oak desk is 340 euros.",
        "What does an oak desk cost?",
        [file("Oak desk;EUR;1.250")],
        false,
      ],
      // The list is the company's word too, but its prices only come from a row.
      ["It is € 210,00.", "What is it?", [file(bought)], false],
    ];
    for (const [body, request, files, isOwn] of cases) {
      const rest = withoutOwnPrices(body, request, ours, files);
      expect({ body, isOwn: !/\d/u.test(rest) }).toStrictEqual({ body, isOwn });
    }
    expect(
      pricesNamed(
        "It is €9 a month, €9 for each of 3, and delivery is 50 euros."
      )
    ).toStrictEqual(["€9", "50 euros"]);
    // It answers what no list has, and nothing else the request counts.
    const told = [["20 gebruikers"], []].map((uncounted) =>
      quote(
        { lines: [], uncounted, language: "nl", isTold: true },
        {
          subject: "",
          task: "Wat kost het voor 20 gebruikers, en graag een kast en 10 krukken.",
        },
        [file("Kast;EUR;385,00")]
      )
    );
    expect(told.map(({ unmatched }) => unmatched)).toStrictEqual([
      ["10 krukken", "kast"],
      ["20 gebruikers", "10 krukken", "kast"],
    ]);
  });

  it("says of a total and a price whether VAT is in it as the list does, and adds up no two that differ", () => {
    const row = "Chair;45";
    const order = [chairs("5"), { ...none("2 lamps"), row: "Lamp;30" }].map(
      (each) => ({ ...each, currency: "EUR" })
    );
    const [five, lamps] = [
      { ...order[0], row },
      { ...order[1], name: "Lamp", price: "30" },
    ].map((given) => line(given));
    const total = "Chair × 5 × € 45,00 = € 225,00\nTotaal € 225,00";
    const cases: [string, string][] = [
      [`Product;Prijs EUR excl. btw\n${row}`, `${total} excl. btw`],
      [`Product;Price EUR incl. VAT\n${row}`, `${total} incl. btw`],
      [`Produkt;Preis EUR zzgl. MwSt.\n${row}`, `${total} excl. btw`],
      [`Produit;Prix EUR HT\n${row}`, `${total} excl. btw`],
      [`Producto;Precio EUR (IVA incluido)\n${row}`, `${total} incl. btw`],
      [`Product;EUR\n${row}\nAll prices excl. 21% VAT`, `${total} excl. btw`],
      [`Product;EUR\n${row}`, total],
      ...[
        "Prices do not include VAT",
        "Prices don't include 21% VAT",
        "All prices without VAT",
        "Prijzen niet inclusief btw",
        "Preise nicht inkl. MwSt.",
        "Prix non TTC",
        "Non TTC",
        "Nos prix sont HT",
        "Los precios no incluyen IVA",
        "All prices: no VAT included",
        "Verkoopprijzen excl. btw",
        "Prijslijst 2026 excl. btw",
        "Prices are excl. VAT and hold until 31-12-2026",
        "Geldig vanaf 1 januari 2026. Prijzen excl. btw.",
        "Prijslijst 2026. Alle prijzen excl. btw.",
      ].map((said): [string, string] => [
        `Product;EUR\n${row}\n${said}`,
        `${total} excl. btw`,
      ]),
      // Of VAT, but not whether it is in the price, or of something else.
      ...[
        "Consulte IVA",
        "Please confirm VAT number",
        "VAT no.",
        "Montage incl. btw",
        "Montageprijs incl. btw",
        "Montageprijzen incl. btw",
        "Montage;op aanvraag, incl. btw",
        // Below another row, or what goes on with it.
        "Table;90\n;incl. btw",
        "Table;90\n;delivery in 2 weeks\n;incl. btw",
        "Moteur HT",
        "Prijs incl. btw voor 10 stuks",
      ].map((said): [string, string] => [
        `Product;EUR\n${row}\n${said}`,
        total,
      ]),
      [`Product;EUR;Adviesprijs EUR incl. btw\n${row}`, total],
      [`Product;EUR\nTable;90\nIncl. btw\n${row}`, total],
      [`Product;EUR\nTable;90\n;in oak\n;incl. btw\n${row}`, total],
      // What another row says goes for that one alone.
      ...[
        "EUR 80,00 incl. btw",
        "EUR 80,00 per 100",
        "EUR 80,00 / doos",
        "inkoop EUR 80,00",
        // A price, though it could be a year.
        "EUR 1995 incl. btw",
        "1995 incl. btw",
        "EUR 2000 per doos",
        "EUR 1950 inkoop",
        // One without a price says that of itself.
        "incl. btw",
        "per pallet",
      ].map((other): [string, string] => [
        `Product;EUR\nTafel;${other}\n${row}`,
        total,
      ]),
      // What the company pays, and a box: no price for one of them.
      [`Product;Inkoopprijs EUR\n${row}`, ""],
      [`Product;Purchase price EUR\n${row}`, ""],
      [`Produkt;EK EUR\n${row}`, ""],
      [`Product;Doosprijs EUR\n${row}`, ""],
      [`Product;Price EUR (box)\n${row}`, ""],
      [`Product;EUR / 100\n${row}`, ""],
      [`Product;EUR / 1.000\n${row}`, ""],
      [`Product;EUR / m\n${row}`, ""],
      [`Product;Price EUR / in\n${row}`, ""],
      [`Product;EUR per in\n${row}`, ""],
      // A heading can have a number of its own.
      [`Product;Price per 100 EUR\n${row}`, ""],
      [`Product;Inkoop 2026 EUR\n${row}`, ""],
      [`Product;2026 Inkoop (EUR)\n${row}`, ""],
      [`Product;Inkoop (€) 2026\n${row}`, ""],
      // Nothing where the list says both.
      [`Product;EUR\n${row}\nExcl. btw\nIncl. btw`, total],
      [`Product;EUR excl. btw;\n;incl. btw\n${row}`, total],
      [`Product;EUR excl. btw\n${row}\nAll prices incl. VAT`, total],
      // Its price is for more than one.
      [`Product;EUR per 100\n${row}`, ""],
      [`Product;EUR per month\n${row}`, ""],
      [`Product;EUR per piece\n${row}`, total],
      [`Produkt;Preis (EUR) pro Einheit\n${row}`, total],
      [`Producto;Precio EUR / uds\n${row}`, total],
      [`Produkt;Preis EUR / Stck.\n${row}`, total],
      // Where and when it holds is no unit.
      [`Product;Prijs 2025/2026 (EUR)\n${row}`, total],
      [`Product;Price (NL/BE) EUR\n${row}`, total],
      // Nor is VAT.
      [`Product;EUR / excl. btw\n${row}`, `${total} excl. btw`],
      [`Produit;Prix EUR / HT\n${row}`, `${total} excl. btw`],
      [`Product;Price EUR (excl. VAT/BTW)\n${row}`, `${total} excl. btw`],
      [`Product;EUR / 21% btw\n${row}`, total],
      [`Product;Prijs per 15 januari 2026 (EUR)\n${row}`, total],
      [`Product;Prijs per 2026 (EUR)\n${row}`, total],
    ];
    for (const [list, block] of cases) {
      const result = made("5 chairs", five ? [five] : [], [file(list)]);
      expect({ list, block: result.block }).toStrictEqual({ list, block });
    }
    // What a product is called says nothing of it, and a row that says both is asked about.
    const others: [string, string][] = [
      ["Chair HT-200;45", `${total} incl. btw`],
      ["Chair;45 excl. btw;or incl. btw", ""],
    ];
    expect(
      others.map(
        ([other]) =>
          made("5 chairs", five ? [{ ...five, row: other }] : [], [
            file(`Product;EUR\n${other}\nTable;90\nAll prices incl. VAT`),
          ]).block
      )
    ).toStrictEqual(others.map((each) => each[1]));
    const mixed = made(
      "5 chairs and 2 lamps",
      [five, lamps].filter((each) => each !== undefined),
      [
        file(`Product;EUR excl. btw\n${row}`),
        file("Product;EUR incl. btw\nLamp;30", "lamps.csv"),
      ]
    );
    expect([mixed.block, why(mixed)]).toStrictEqual([
      "",
      [["2 lamps", "currency"]],
    ]);
  });

  it("goes by the column a price stands in, past the empty cells of a table", () => {
    const block = "Stoel × 10 × € 8,00 = € 80,00\nTotaal € 80,00";
    expect([
      // Only what it is bought for is known.
      table("| Product | Verkoop EUR | Inkoop EUR |", "| Stoel |  | 8,00 |"),
      table("| Product | Verkoop EUR | Inkoop EUR |", "| Stoel | 8,00 |  |"),
      // For all, and for one customer.
      table("| Klant | Product | EUR |", "|  | Stoel | 8,00 |"),
      table("| Klant | Product | EUR |", "| Voorbeeld | Stoel | 8,00 |"),
      // Another list below begins where its products are called the same again.
      lastOf("Meubels;Inkoop EUR\nKast;120,00\nMeubels;Prijs EUR\nStoel;8,00"),
      below("Prijs EUR", "Product;Per 100"),
    ]).toStrictEqual(["", block, block, "", block, ""]);
    // What stands over an earlier table goes for that one alone.
    const row = "| Stoel | 8,00 |";
    const earlier = ["Inkoop EUR", "Prijs EUR excl. btw", "Prijs per 100 EUR"];
    expect(
      earlier.map(
        (heading) =>
          made(
            "10 stoelen",
            [line({ row, price: "8,00" })],
            [
              file(
                `| Product | ${heading} |\n| --- | --- |\n| Kast | 120,00 |\n\n| Product | Prijs EUR |\n| --- | --- |\n${row}`,
                "list.docx"
              ),
            ]
          ).block
      )
    ).toStrictEqual(earlier.map(() => block));
    // Without a rule, by the headings of the next: after an empty line, a title or at once.
    const next = [
      "\nOmschrijving;Verkoopprijs",
      "\nOmschrijving;2026 Prijs",
      "Stoelen;\nOmschrijving;VK EUR",
      "Product;Prijs EUR",
      "\nBezeichnung;Netto",
      "Artikelomschrijving;Dealer",
      "\nStoelen;Verkoop",
      "\nKrukken;Nettoprijs EUR",
      "\nMeubles;Prix de vente",
      "Article;P.U.",
      "\nMuebles;Precio de venta",
      "\nMeubels;Stuksprijs EUR",
      "\nMöbel;Verkaufspreise EUR",
      "Onze producten;Prijs EUR",
      "Naam van het artikel;Prijs EUR",
    ];
    expect(
      next.map((each) => earlier.map((heading) => below(heading, each)))
    ).toStrictEqual(next.map(() => earlier.map(() => block)));
    const lists: [string, string][] = [
      // Also where a column of currencies has none of its own.
      ["Artikel;EUR;Netto\nStoel;EUR;8,00", block],
      ["Artikel;EUR;Netto per 100\nStoel;EUR;8,00", ""],
      // Over two lines, whatever else the second says.
      ["Product;Prijs EUR;Levertijd\n;per 100;in weken\nStoel;8,00;", ""],
      // Where only the price has a name anybody knows.
      ["Schroeven;EUR;Prijs per 100\nStoel;EUR;8,00", ""],
    ];
    const above = "Product;Valuta;Prijs incl. btw\nKast;EUR;120,00";
    expect(
      lists.map(([list]) =>
        [`${above}\n`, "Geldig vanaf;1-1-2026;"].map((each) =>
          lastOf(`${each}\n${list}`)
        )
      )
    ).toStrictEqual(lists.map((each) => [each[1], each[1]]));
    // A sheet has its rule under its first row: a title, or what stands over some columns.
    const sheet = (first: string, heading: string) =>
      made(
        "10 stoelen",
        [line({ row, price: "8,00" })],
        [
          file(
            `| ${first} |\n| --- | --- |\n| Product | ${heading} |\n${row}`,
            "list.xlsx"
          ),
        ]
      ).block;
    expect([
      sheet("Prijslijst 2026 |", "Prijs EUR"),
      sheet("Prijslijst 2026 |", "Inkoop EUR"),
      sheet(" | Verkoop EUR", "per stuk"),
      sheet(" | Inkoop EUR", "per stuk"),
      // A title of two cells hides no column of customers, and no unit.
      ...["Prijslijst 2026", "Prijzen 2026"].map((title) =>
        table(
          `| Bedrijf | ${title} |  |`,
          "| Voorbeeld | Stoel | € 8,00 |",
          "| Klant | Product | Netto |\n"
        )
      ),
      table(
        "| Bedrijf | Prijslijst 2026 EUR |  |",
        "| Stoel | 8,00 | op voorraad |",
        "| Product | Netto per 100 | Opmerking |\n"
      ),
      // 1995 is a price, so its column has one.
      lastOf(
        "Product;Prijs EUR\nKast;120,00\n\nKleur;Meubels;Prijs per 100\nZwart;Stoel;1995",
        "1995"
      ),
    ]).toStrictEqual([block, "", block, "", "", "", "", ""]);
  });

  it("takes a row without a price for no heading, whatever it says of itself", () => {
    // What stands over the prices still counts below it.
    const others = [
      "\nMontage;prijs op aanvraag",
      "Montage;op aanvraag",
      "\nMontage;€ -",
      "\nMontage;€ —",
      "\nMontage;EUR",
      "\nVis;dagprijs",
      "Diensten;\nMontage;uurtarief",
      "\nStoelen;",
      "\nBank;vanaf 1995 EUR",
      "\nModel 3;in overleg",
      "\nModel N;meerprijs",
      "\nMontage;uurtarief excl. btw",
      "\nMontage;EUR in overleg",
      "\nOptie;meerprijs",
      "\nGeen artikel;per uur",
      "\nModel;in overleg",
      "\nModell;nach Vereinbarung",
    ];
    expect(others.map((each) => below("Inkoop EUR", each))).toStrictEqual(
      others.map(() => "")
    );
    const block = "Stoel × 10 × € 8,00 = € 80,00\nTotaal € 80,00";
    const cases: [string, string, string, string][] = [
      // What rows say in a column, such as a currency, is no heading of it.
      ["Product;EUR;Prijs", "Montage;EUR;incl. btw", "Stoel;EUR;8,00", block],
      ["Product;EUR;Prijs", "Levering;€;per pallet", "Stoel;EUR;8,00", block],
      [
        "Product;EUR;Prijs",
        "Hulp;EUR;inkoop op aanvraag",
        "Stoel;EUR;8,00",
        block,
      ],
      [
        "Product;EUR;Inkoopprijs",
        "Montage;EUR;op aanvraag",
        "Stoel;EUR;8,00",
        "",
      ],
      ["Product;EUR;Prijs per 100", "Montage;EUR;", "Stoel;EUR;8,00", ""],
      [
        "Valuta;Product;Prijs",
        "EUR;Montage;incl. btw",
        "EUR;Stoel;8,00",
        block,
      ],
      // Nor is a number or a group, below a column without a name.
      [";Product;EUR", "ST-90;Montage;incl. btw", "ST-01;Stoel;8,00", block],
      [
        ";Omschrijving;Prijs EUR",
        "Service;Levering;per pallet",
        "Kantoor;Stoel;8,00",
        block,
      ],
      ["Product;Prijs EUR", "Transport;tegen kostprijs", "Stoel;8,00", block],
      // Nor is a word for a price, where a product or something else of it stands, or in the place of its price.
      ...["Service;Advies;incl. btw", "\nDoelen;Net;per uur"].map(
        (other): (typeof cases)[number] => [
          "Groep;Product;Prijs EUR",
          other,
          "Kantoor;Stoel;8,00",
          block,
        ]
      ),
      ["Product;Prijs EUR", "Montage;prijs incl. btw", "Stoel;8,00", block],
      ["Product;Prijs EUR", "Montage;prijs per uur", "Stoel;8,00", block],
      // Of VAT nothing is said where the list says both.
      ["Product;Prijs EUR excl. btw", "Hulp;incl. btw", "Stoel;8,00", block],
      // A price beside a number is no date, so what is below it has rows above it.
      [
        "Product;Prijs EUR;Levertijd",
        "Kast;45 EUR 10 stuks;\n;excl. btw;in weken",
        "Stoel;8,00;",
        block,
      ],
      ["Dienst;Prijs EUR", "Montage;prijs per uur", "Stoel;8,00", block],
      ["Dienst;Stuksprijs EUR", "Montage;prijs per uur", "Stoel;8,00", block],
      // A name counts only where the products stand.
      ...[
        "Naam",
        "Op naam",
        "By name",
        "Pro Artikel",
        "Avec nom",
        "Con nombre",
      ].flatMap((option): typeof cases => [
        [
          "Product;Uitvoering;Prijs EUR excl. btw",
          `Gravure;${option};prijs incl. btw`,
          "Stoel;Eiken;8,00",
          block,
        ],
        [
          "Product;Uitvoering;Inkoop EUR",
          `Gravure;${option};meerprijs`,
          "Stoel;Eiken;8,00",
          "",
        ],
      ]),
      [
        "Code;Product;Prijs EUR",
        "Geen code;Montage;per uur",
        "A1;Stoel;8,00",
        block,
      ],
      // A column may be called so.
      ["Product;Op aanvraag;Inkoop EUR", "Hulp;ja;", "Stoel;nee;8,00", ""],
      ["Product;Inkoop EUR;-", "Hulp;-;-", "Stoel;8,00;-", ""],
    ];
    expect(
      cases.map(([heading, other, row]) => {
        const bank = row.replace("Stoel", "Bank").replace("8,00", "300,00");
        return [
          [heading, other, bank, row],
          [heading, bank, other, row],
        ].map((list) => lastOf(list.join("\n")));
      })
    ).toStrictEqual(cases.map((each) => [each[3], each[3]]));
  });

  it("reads a line of a stranger's file only once, however long it is", () => {
    const lines = [
      "1".repeat(500_000),
      " ".repeat(500_000),
      `Kast ${"Aa ".repeat(100_000)}`,
      `Kast;${"prijs 2026 € ".repeat(40_000)}`,
      "EUR;".repeat(125_000),
    ];
    const row = `Stoel ${"Aa ".repeat(100_000)}${"A.".repeat(100_000)};EUR;12,50`;
    const { block } = made(
      "10 stoelen",
      [line({ row, price: "12,50" })],
      [file([row, ...lines].join("\n"))]
    );
    expect(block).toContain("Totaal € 125,00");
  });

  it("takes the product from the subject where the request says only how many, and nothing else from it", () => {
    const row = {
      row: "Kruk Noor;EUR;89,00",
      name: "Kruk Noor",
      price: "89,00",
    };
    const forty = (asked = "40 stuks") =>
      line({ asked, written: "40", quantity: 40, ...row });
    const block = "Kruk Noor × 40 × € 89,00 = € 3.560,00\nTotaal € 3.560,00";
    const cases: [string, string, string, string?][] = [
      ["Kruk Noor", "Graag prijs voor 40 stuks.", block],
      ["Re: offerte krukken Noor", "Graag prijs voor 40 stuks.", block],
      // A colour, a size, a second product or an order the row says nothing of.
      ["Kruk Noor zwart", "Graag prijs voor 40 stuks.", ""],
      ["Kruk Noor 80 cm", "Graag prijs voor 40 stuks.", ""],
      ["Kruk Noor en tafels", "Graag prijs voor 40 stuks.", ""],
      ["Order 5512", "Graag prijs voor 40 stuks.", ""],
      ["Vraagje", "Graag prijs voor 40 stuks.", ""],
      ["", "Graag prijs voor 40 stuks.", ""],
      ["Kruk Noor", "40 stuks, en later nog 10.", ""],
      ["Kruk Noor", "Graag 40 stuks van de nieuwe tafel.", ""],
      ["Kruk", "Graag prijs voor 40 stuks.", "", "Kruk Lars;EUR;120,00"],
    ];
    for (const [subject, request, expected, more = ""] of cases) {
      const files = [file(`${row.row}\n${more}`)];
      const result = made(request, [forty()], files, [], subject);
      expect({ subject, request, block: result.block }).toStrictEqual({
        subject,
        request,
        block: expected,
      });
    }
    // Forty of something else than of what the subject names.
    const people = "We zijn met 40 man.";
    const files = [file(row.row)];
    const others = [
      made(people, [forty("40")], files, [], "Kruk Noor"),
      made("40 tafels", [forty("40 tafels")], files, [], "Kruk Noor"),
    ];
    expect(others.map((each) => each.block)).toStrictEqual(["", ""]);
  });

  it("prices the others beside a product no file mentions, and says below the total what isn't in it", () => {
    const list = "Chair;EUR;45\nOffice lamp;EUR;30\nPhone booth;EUR;on request";
    const priced = "Chair × 5 × € 45,00 = € 225,00\nTotaal € 225,00";
    const cases: [string, QuoteLine[], string][] = [
      ["2 sofas", [none("2 sofas")], `${priced}\nNiet inbegrepen: 2 sofas`],
      [
        "2 sofas and 3 rugs",
        [none("2 sofas"), none("3 rugs")],
        `${priced}\nNiet inbegrepen: 2 sofas, 3 rugs`,
      ],
      // The list has it after all, with a price, without one, or by a row that isn't there.
      ["2 lamps", [none("2 lamps")], ""],
      ["2 red lamps", [none("2 red lamps")], ""],
      ["2 armchairs", [none("2 armchairs")], ""],
      ["2 phone booths", [none("2 phone booths")], ""],
      ["2 sofas", [none("2 sofas", { row: "Sofa;EUR;900" })], ""],
      ["2 sofas", [none("2 sofas", { others: ["Couch;EUR;900"] })], ""],
      // A count that isn't what the request says, and a second doubt.
      ["2 sofas", [none("2 sofas", { quantity: 3 })], ""],
      ["2 sofas and 3 rugs", [none("2 sofas")], ""],
    ];
    for (const [also, lines, block] of cases) {
      const result = made(
        `5 chairs and ${also}`,
        [chairs("5"), ...lines],
        [file(list)]
      );
      expect({ also, lines, block: result.block }).toStrictEqual({
        also,
        lines,
        block,
      });
      // The reviewer hears of it either way.
      expect(result.unmatched.length).toBeGreaterThan(0);
    }
    const alone = made("2 sofas", [none("2 sofas")], [file(list)]);
    const beside = made(
      "5 chairs and 2 sofas",
      [chairs("5"), none("2 sofas")],
      [file(list), file("", "scan.pdf")]
    );
    expect([alone.block, beside.block]).toStrictEqual(["", ""]);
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
