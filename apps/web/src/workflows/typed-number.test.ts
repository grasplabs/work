import { describe, expect, it } from "vite-plus/test";

import { numberText, typedNumber } from "./typed-number.ts";

const locales = ["en", "de", "nl", "es", "fr"];

describe("a number as a person types it", () => {
  it("reads back every number as each language writes it, no digit lost", () => {
    const values = [
      0,
      7,
      1000,
      1234.5,
      12_345.678,
      -0.004,
      0.004,
      1e-7,
      0.1 + 0.2,
      1e21,
      1_234_567_890_123_456,
      -98_765_432.1,
    ];
    expect(
      locales.map((locale) =>
        values.map((value) => typedNumber(numberText(value, locale), locale))
      )
    ).toStrictEqual(locales.map(() => values));
  });

  it("reads one the way its language writes it, thousands apart or not", () => {
    expect([
      typedNumber("1,000", "en"),
      typedNumber("1000", "en"),
      typedNumber(" -1,234.50 ", "en"),
      typedNumber("−3", "en"),
      typedNumber(".5", "en"),
      typedNumber("1.000", "nl"),
      typedNumber("1.234,5", "nl"),
      typedNumber("0,004", "nl"),
      typedNumber("1.234", "es"),
      typedNumber("1 234,5", "fr"),
      typedNumber("-0", "en"),
    ]).toStrictEqual([
      1000, 1000, -1234.5, -3, 0.5, 1000, 1234.5, 0.004, 1234, 1234.5, 0,
    ]);
  });

  it("reads none that may be another number, isn't one, or has more digits than a number holds", () => {
    const typed: [string, string][] = [
      ["1,5", "en"],
      ["0,004", "en"],
      ["1,00", "en"],
      ["1,0000", "en"],
      ["12,34,567", "en"],
      ["1.234,5", "en"],
      ["1.5", "nl"],
      ["1000.5", "de"],
      ["1 234", "en"],
      ["1,234.5", "fr"],
      ["", "en"],
      ["-", "en"],
      [".", "en"],
      ["1e3", "en"],
      ["0x10", "en"],
      ["12 euro", "en"],
      ["9,007,199,254,740,993", "en"],
      ["0.12345678901234567890", "en"],
    ];
    expect(
      typed.filter(([text, locale]) => typedNumber(text, locale) !== undefined)
    ).toStrictEqual([]);
  });
});
