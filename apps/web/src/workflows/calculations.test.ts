import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  calculationIn,
  calculationText,
  newCalculation,
} from "./calculations.ts";
import type { Amount, Calculation, Digits, Sum } from "./calculations.ts";
import { loadExpressionParser } from "./expression-reads.ts";

// A calculation done one amount after another: written so a run does it in
// that very order, and read back as the same lines; what multiplies first,
// joins text or does anything else is no such calculation.

const total = { expression: "args.total", kind: "number", maybe: false };
const fee = { expression: "ask?.fee", kind: "number", maybe: true };
const name = { expression: "args.name", kind: "string", maybe: false };
const data = [name, total, fee];

const read = (source: string) =>
  calculationIn(source, (each) =>
    data.find(({ expression }) => expression === each)
  );

const of = (
  first: Amount,
  steps: [Sum, Amount][],
  digits?: Digits
): Calculation => ({
  first,
  steps: steps.map(([sum, amount]) => ({ sum, amount })),
  digits,
});

describe("a calculation", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("is written in the order of its lines, and read back as them", () => {
    const calculations = [
      of({ item: total }, [["times", { number: 1.21 }]]),
      of({ item: total }, [
        ["plus", { item: fee }],
        ["times", { number: 2 }],
        ["minus", { number: -5 }],
      ]),
      of({ number: 100 }, [["over", { item: total }]], 0),
      of({ item: total }, [["plus", { number: 1 }]], 2),
    ];

    const texts = calculations.map(calculationText);
    expect({ texts, read: texts.map(read) }).toStrictEqual({
      texts: [
        "args.total * 1.21",
        "(args.total + (ask?.fee ?? 0)) * 2 - -5",
        "+(100 / args.total).toFixed(0)",
        "+(args.total + 1).toFixed(2)",
      ],
      read: calculations,
    });
  });

  it("isn't read where the order is another, or anything else is done", () => {
    expect(
      [
        "args.total + ask?.fee * 2",
        "args.total - (ask?.fee - 2)",
        "args.name + args.name",
        'args.total + " euro"',
        "args.total > 2",
        "args.total ** 2",
        "args.total",
        "5",
        "args.total +",
      ].filter((source) => read(source) !== undefined)
    ).toStrictEqual([]);
  });

  it("starts from the first number there is, else from 0", () => {
    expect([
      calculationText(newCalculation(data)),
      calculationText(newCalculation([name])),
    ]).toStrictEqual(["args.total + 0", "0 + 0"]);
  });
});
