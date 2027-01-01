import { describe, expect, it } from "vite-plus/test";

import {
  fieldValueOf,
  isBlank,
  nextFieldBase,
  paramKindOf,
  paramText,
  paramValueOf,
  withPart,
} from "./param-values.ts";
import type { ParamKind } from "./param-values.ts";

/** A field's text once each of `parts` is typed in it, in order. */
const typed = (parts: Record<string, string>): string => {
  let text = "";
  for (const [name, value] of Object.entries(parts)) {
    text = withPart(text, name, value);
  }
  return text;
};

describe("a workflow parameter's field", () => {
  it("takes money in a unit with no minor unit (XDR) as its whole units: shown, edited and saved", () => {
    const shown = paramText("money", { minorUnits: 250, currency: "XDR" });
    const edited = withPart(shown, "amount", "300");

    expect({
      shown,
      saved: paramValueOf("money", edited),
      fraction: paramValueOf("money", withPart(shown, "amount", "1.5")),
    }).toStrictEqual({
      shown: '{"amount":"250","currency":"XDR"}',
      saved: { value: { minorUnits: 300, currency: "XDR" } },
      fraction: undefined,
    });
  });

  it("takes money as an amount and a currency, and a schedule as cron fields and a time zone", () => {
    const money = { type: "object", "x-grasp-value": { kind: "money" } };
    const schedule = { type: "object", "x-grasp-value": { kind: "schedule" } };
    expect({
      kinds: [
        paramKindOf(money),
        paramKindOf(schedule),
        // A sensitive value is replaced as JSON, never shown in parts.
        paramKindOf(money, true),
        // A choice is picked from its options; a sensitive one is typed.
        paramKindOf({ type: "string", enum: ["low", "high"] }),
        paramKindOf({ type: "string", enum: ["low", "high"] }, true),
      ],
      money: [
        paramValueOf("money", typed({ amount: "5000.5", currency: "eur" })),
        paramValueOf("money", typed({ amount: "12", currency: "JPY" })),
        paramValueOf("money", typed({ amount: "-0.07", currency: "EUR" })),
        // By ISO 4217's decimals, which `Intl` disagrees with in some
        // engines: two for the forint, three for the Iraqi dinar.
        paramValueOf("money", typed({ amount: "12.34", currency: "HUF" })),
        paramValueOf("money", typed({ amount: "1.5", currency: "IQD" })),
        paramValueOf("money", typed({ amount: "12.5", currency: "JPY" })),
        // A currency the catalog doesn't have.
        paramValueOf("money", typed({ amount: "1", currency: "ZZZ" })),

        // More decimals than the currency has, no currency, not a number.
        paramValueOf("money", typed({ amount: "1.234", currency: "EUR" })),
        paramValueOf("money", typed({ amount: "12" })),
        paramValueOf("money", typed({ amount: "1e3", currency: "EUR" })),
      ],
      schedule: [
        paramValueOf(
          "schedule",
          typed({ cron: " 0 8 * * 1 ", timeZone: "Europe/Amsterdam" })
        ),
        paramValueOf("schedule", typed({ cron: "0 8 * * 1" })),
      ],
      shown: [
        paramText("money", { minorUnits: 500_050, currency: "EUR" }),
        paramText("money", { minorUnits: 7, currency: "EUR" }),
        paramText("money", { minorUnits: 1200, currency: "JPY" }),
        paramText("schedule", { cron: "0 8 * * 1", timeZone: "UTC" }),
      ],
      blank: [
        isBlank("money", ""),
        isBlank("money", typed({ amount: " ", currency: "" })),
        isBlank("money", typed({ amount: "1" })),
      ],
    }).toStrictEqual({
      kinds: ["money", "schedule", "json", "json", "string"],
      money: [
        { value: { minorUnits: 500_050, currency: "EUR" } },
        { value: { minorUnits: 12, currency: "JPY" } },
        { value: { minorUnits: -7, currency: "EUR" } },
        { value: { minorUnits: 1234, currency: "HUF" } },
        { value: { minorUnits: 1500, currency: "IQD" } },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
      schedule: [
        { value: { cron: "0 8 * * 1", timeZone: "Europe/Amsterdam" } },
        undefined,
      ],
      shown: [
        '{"amount":"5000.50","currency":"EUR"}',
        '{"amount":"0.07","currency":"EUR"}',
        '{"amount":"1200","currency":"JPY"}',
        '{"cron":"0 8 * * 1","timeZone":"UTC"}',
      ],
      blank: [true, true, false],
    });
  });

  it("takes a value by the kind its schema says", () => {
    expect({
      kinds: [
        { type: "boolean" },
        { type: "integer", minimum: 1 },
        { type: "number" },
        { type: "string", maxLength: 64 },
        { type: "object" },
        { type: ["string", "null"] },
        null,
      ].map((schema) => paramKindOf(schema)),
      values: [
        paramValueOf("string", "  spaced  "),
        paramValueOf("string", ""),
        paramValueOf("number", " 4 "),
        paramValueOf("number", "four"),
        paramValueOf("number", " "),
        paramValueOf("json", '{"to":["a"]}'),
        paramValueOf("json", "null"),
        paramValueOf("json", "{"),
      ],
      shown: [
        paramText("string", "plain"),
        paramText("number", 4),
        paramText("json", { a: [1] }),
        // A string in a JSON field (a nullable string's) keeps its quotes.
        paramText("json", "hello"),
        paramText("json", "null"),
      ],
      // A sensitive field as it started is nothing typed, a switch too.
      sensitive: [
        fieldValueOf("boolean", {
          text: "",
          checked: false,
          toggled: false,
          sensitive: true,
        }),
        fieldValueOf("boolean", {
          text: "",
          checked: false,
          toggled: true,
          sensitive: true,
        }),
        fieldValueOf("boolean", {
          text: "",
          checked: false,
          toggled: false,
          sensitive: false,
        }),
        fieldValueOf("string", {
          text: "",
          checked: false,
          toggled: false,
          sensitive: true,
        }),
        fieldValueOf("string", {
          text: "",
          checked: false,
          toggled: false,
          sensitive: false,
        }),
      ],
      // What each field shows reads back as the same value.
      roundTrips: (
        [
          ["string", "plain"],
          ["number", 4],
          ["json", "hello"],
          ["json", "null"],
          ["json", null],
          ["json", { a: [1] }],
        ] as const
      ).map(
        ([kind, value]: readonly [Exclude<ParamKind, "boolean">, unknown]) =>
          paramValueOf(kind, paramText(kind, value))
      ),
    }).toStrictEqual({
      kinds: ["boolean", "number", "number", "string", "json", "json", "json"],
      values: [
        // A string as typed, spaces and all, empty too.
        { value: "  spaced  " },
        { value: "" },
        { value: 4 },
        undefined,
        undefined,
        { value: { to: ["a"] } },
        // Null is a value, not nothing typed.
        { value: null },
        undefined,
      ],
      shown: ["plain", "4", '{"a":[1]}', '"hello"', '"null"'],
      sensitive: [
        undefined,
        { value: false },
        { value: false },
        undefined,
        { value: "" },
      ],
      roundTrips: [
        { value: "plain" },
        { value: 4 },
        { value: "hello" },
        { value: "null" },
        { value: null },
        { value: { a: [1] } },
      ],
    });
  });

  it("takes a newer revision, or another default at the same one, as it may without overwriting another's change or what is typed", () => {
    const base = { text: "4", checked: false, set: false, revision: 1 };
    const sameValue = { ...base, revision: 2 };
    const otherValue = { ...base, text: "7", set: true, revision: 2 };
    const otherDefault = { ...base, text: "7" };
    // A switch on by default, and that same value saved.
    const onByDefault = { text: "true", checked: true, set: false };
    const savedOn = { ...onByDefault, set: true };
    expect({
      same: nextFieldBase(
        base,
        { ...base },
        { edited: false, sensitive: false }
      ),
      untouchedDefault: nextFieldBase(base, otherDefault, {
        edited: false,
        sensitive: false,
      }),
      editedDefault: nextFieldBase(base, otherDefault, {
        edited: true,
        sensitive: false,
      }),
      untouched: nextFieldBase(base, otherValue, {
        edited: false,
        sensitive: false,
      }),
      editedUnchanged: nextFieldBase(base, sameValue, {
        edited: true,
        sensitive: false,
      }),
      editedChanged: nextFieldBase(base, otherValue, {
        edited: true,
        sensitive: false,
      }),
      editedSensitive: nextFieldBase(base, sameValue, {
        edited: true,
        sensitive: true,
      }),
      editedPinned: nextFieldBase(
        { ...onByDefault, revision: 1 },
        { ...savedOn, revision: 2 },
        { edited: true, sensitive: false }
      ),
      editedReset: nextFieldBase(
        { ...savedOn, revision: 1 },
        { ...onByDefault, revision: 2 },
        { edited: true, sensitive: false }
      ),
    }).toStrictEqual({
      same: { base, refill: false },
      // A version published since has another default: shown where untouched.
      untouchedDefault: { base: otherDefault, refill: true },
      editedDefault: { base: otherDefault, refill: false },
      // Shows the new value, at its revision.
      untouched: { base: otherValue, refill: true },
      // Keeps what is typed, at the newer revision: nothing changed it.
      editedUnchanged: { base: sameValue, refill: false },
      // Keeps the revision it read: its save is refused as a conflict.
      editedChanged: { base, refill: false },
      editedSensitive: { base, refill: false },
      // Saving the value a default shows is a change, as is taking it back.
      editedPinned: { base: { ...onByDefault, revision: 1 }, refill: false },
      editedReset: { base: { ...savedOn, revision: 1 }, refill: false },
    });
  });
});
