/* oxlint-disable no-template-curly-in-string -- expressions, as a draft holds them */
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import { stepDataAt } from "./step-data.ts";
import { valueOfWords, wordsOf } from "./text-with-data.ts";
import type { NamedData } from "./text-with-data.ts";

// Words with data among them, edited: another person may read them (a
// question asks them to decide), so an edit changes what it touches alone.
// Text that only looks like data never becomes it, data stays read the way
// it was, and what words can't show for what it is stays a formula.

const tokens: Readonly<Record<string, string>> = {
  "args.customer": "Customer",
  "args.amount": "Amount",
  "args.note": "Note",
  lookup: "Found",
};

const dataHere = (): NamedData[] =>
  stepDataAt(
    JSON.stringify({
      args: {
        kind: "object",
        fields: {
          customer: { kind: "string" },
          amount: { kind: "number" },
          note: { kind: "string", optional: true },
        },
      },
      bindings: { apps: { crm: { functions: ["find"] } } },
      steps: [
        { id: "lookup", type: "call", app: "crm", function: "find" },
        { id: "ask", type: "decide", decision: "review" },
      ],
    }),
    "ask"
  ).map((item) => ({
    ...item,
    token: tokens[item.expression] ?? item.expression,
  }));

const formula = (source: string) => ({ $expr: source });

/** `value` once a person typed "!" at the end of its words; "formula" where it has none to type in. */
const edited = (value: unknown): unknown => {
  const words = wordsOf(value, dataHere());
  return words === undefined
    ? "formula"
    : valueOfWords(`${words}!`, dataHere(), value);
};

describe("words with data among them, edited", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("keeps text that looks like data text, however it is written, and stays a formula where data stands beside it", () => {
    expect({
      plain: edited("Fill in {Amount}"),
      quoted: edited(formula('"Fill in {Amount}"')),
      template: edited(formula("`Fill in {Amount}`")),
      mixed: edited(formula("`Can ${args.customer} pay {Amount}?`")),
      twice: edited(formula("`{Customer} is ${args.customer}`")),
      // No data is called so: nothing it could turn into.
      others: edited(formula("`Can ${args.customer} pay {Total}?`")),
      // Braces round data are only braces.
      around: edited(formula("`{${args.customer}} {`")),
    }).toStrictEqual({
      plain: "Fill in {Amount}!",
      quoted: "Fill in {Amount}!",
      template: "Fill in {Amount}!",
      mixed: "formula",
      twice: "formula",
      others: formula("`Can ${args.customer} pay {Total}?!`"),
      around: formula("`{${args.customer}} {!`"),
    });
  });

  it("stays a formula once data is put beside text that looks like other data", () => {
    const held = "Fill in {Amount}";
    const value = valueOfWords(`${held} for {Customer}`, dataHere(), held);

    expect(value).toStrictEqual(
      formula("`Fill in {Amount} for ${args.customer}`")
    );
    expect(wordsOf(value, dataHere())).toBeUndefined();
  });

  it("reads data the way it was read already, and new data its own way", () => {
    const sources = [
      "`Hi ${args.customer}`",
      "`Note: ${args.note}`",
      '`Note: ${args.note ?? ""}`',
      "`Found ${JSON.stringify(lookup)}`",
      "`Found ${lookup}, again ${lookup}`",
      "`Costs \\$5 \\\\ \\`${args.amount}\\``",
    ];

    expect(sources.map((source) => edited(formula(source)))).toStrictEqual(
      sources.map((source) => formula(`${source.slice(0, -1)}!\``))
    );
    expect(
      valueOfWords(
        "Found {Found}, note {Note}",
        dataHere(),
        formula("`Found ${JSON.stringify(lookup)}`")
      )
    ).toStrictEqual(
      formula('`Found ${JSON.stringify(lookup)}, note ${args.note ?? ""}`')
    );
  });

  it("stays a formula where the same data is read two ways, in quotes, or worked with", () => {
    expect(
      [
        '`${args.note} or ${args.note ?? ""}`',
        "`Named ${JSON.stringify(args.customer)}`",
        "JSON.stringify(args.customer)",
        "`Up to ${args.amount * 2}`",
        '"Hi " + args.customer',
      ].map((source) => wordsOf(formula(source), dataHere()))
    ).toStrictEqual(Array.from({ length: 5 }));
  });

  it("gives back exactly what it was where its words are the same", () => {
    const values = [
      "Fill in {Amount}",
      formula("args.amount"),
      formula('args.note ?? ""'),
      formula("`Hi ${ args.customer }`"),
      formula('"Fill in {Amount}"'),
    ];

    expect(
      values.map((value) =>
        valueOfWords(wordsOf(value, dataHere()) ?? "none", dataHere(), value)
      )
    ).toStrictEqual(values);
  });
});
