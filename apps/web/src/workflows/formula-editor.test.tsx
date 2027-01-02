// @vitest-environment happy-dom
import {
  allowedMethods,
  blockedProperties,
  checkExpression,
} from "@grasp-os/runtime/check";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { FormulaEditor } from "./formula-editor.tsx";
import {
  allMethods,
  blockedNames,
  methodName,
  methods,
} from "./formula-reading.ts";
import {
  formulaSuggestions,
  nameRest,
  words as formulaWords,
  wordSnippet,
} from "./formula-suggestions.ts";
import type { ShownData } from "./insert-data.tsx";
import { stepDataAt } from "./step-data.ts";

// What a formula's field offers as it is typed, and that taking or leaving
// it never saves the formula half written or closes the panel round it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dataOf = (
  expression: string,
  label: string,
  more: Partial<ShownData> = {}
): ShownData => ({
  source: { kind: "args" },
  name: undefined,
  kind: "string",
  expression,
  also: [],
  type: undefined,
  maybe: false,
  label,
  token: label,
  from: "Trigger",
  group: "args",
  ...more,
});

const data = [
  dataOf("args.client", "Client"),
  dataOf("args.clientCode", "Client code"),
  dataOf("args.week", "Week", { maybe: true }),
  dataOf("args.lines", "Order lines", { kind: "array" }),
  dataOf("args.total", "Total", { kind: "number" }),
  dataOf('args["due date"]', "Due date"),
  dataOf("approve", "Their answer", { kind: "decision", only: "rule" }),
  dataOf(
    "reply.timedOut === false ? reply.event.data.text : null",
    "Message of the reply",
    { also: ["reply.event.data.text"], maybe: true }
  ),
];

/** Data whose lists and details say what is in them. */
const typed = [
  dataOf("args.body", "Body"),
  dataOf("args.note", "Note", { maybe: true }),
  dataOf("args.amount", "Amount", { kind: "number" }),
  dataOf("args.tags", "Tags", {
    kind: "array",
    type: { kind: "array", item: { kind: "string" } },
  }),
  dataOf("args.lines", "Order lines", {
    kind: "array",
    type: {
      kind: "array",
      item: {
        kind: "object",
        fields: {
          sku: { kind: "string" },
          count: { kind: "number", optional: true },
          "due date": { kind: "string" },
          parts: { kind: "array", item: { kind: "string" } },
          // Names no expression may read.
          constructor: { kind: "string" },
          prototype: { kind: "string" },
        },
      },
    },
  }),
  dataOf("args.urgent", "Urgent", { kind: "boolean" }),
  dataOf("args.constructor", "Builder"),
  // What a loop's own item is called too, which a callback's may hide.
  dataOf("item", "The item", { kind: "number" }),
];

/** What is offered at the `|` in `text`, as the formula each would leave, the caret at its `|`. */
const offered = (text: string, asked = false, from = data): string[] => {
  const caret = text.indexOf("|");
  const formula = text.replace("|", "");
  return formulaSuggestions(formula, caret, from, asked).map(
    ({ start, insert, caret: to }) =>
      `${formula.slice(0, start)}${insert.slice(0, to)}|${insert.slice(to)}${formula.slice(caret)}`
  );
};

describe("what a formula may go on with", () => {
  it("offers collected fields in map and reduce callbacks", () => {
    const collected = stepDataAt(
      {
        steps: [
          {
            id: "invoices",
            type: "forEach",
            items: { $expr: "[1]" },
            do: [],
            collect: { total: 1 },
          },
        ],
      },
      null
    ).map((item) => dataOf(item.expression, "Invoices", item));
    for (const start of [
      "invoices.map((x) => x.",
      "invoices.reduce((sum, x) => sum + x.",
    ]) {
      expect(offered(`${start}|`, false, collected)).toContain(
        `${start}total|`
      );
    }
  });

  it("reads fields safely when a collected step can be skipped", () => {
    const collected = stepDataAt(
      {
        steps: [
          {
            id: "invoices",
            type: "forEach",
            items: { $expr: "[0, 1]" },
            do: [
              {
                id: "extract",
                type: "generate",
                if: { $expr: "item > 0" },
                returns: {
                  kind: "object",
                  fields: { total: { kind: "number" } },
                },
              },
            ],
            collect: { $expr: "extract" },
          },
        ],
      },
      null
    ).map((item) => dataOf(item.expression, "Invoices", item));
    expect(offered("invoices.map((x) => x.|", false, collected)).toContain(
      "invoices.map((x) => x?.total|"
    );
  });

  it("offers data by how it is read, then by a word of its name, never what only a rule asks about", () => {
    expect({
      read: offered("args.cl|"),
      name: offered("args.total > 5 && code|"),
      beside: offered("(due|) == args.client"),
      worked: offered("mess|"),
      answer: offered("their|"),
    }).toStrictEqual({
      read: ["args.client|", "args.clientCode|"],
      name: ["args.total > 5 && args.clientCode|"],
      beside: ['(args["due date"]|) == args.client'],
      // Read whole beside anything typed after it.
      worked: ["(reply.timedOut === false ? reply.event.data.text : null)|"],
      answer: [],
    });
  });

  it("offers the methods of the data just read, by its kind, and reads what may be missing with ?.", () => {
    expect({
      text: offered("args.client.|"),
      begun: offered("args.client.tol|"),
      optional: offered("args.client?.tol|"),
      missing: offered("args.week.tol|"),
      bracket: offered('args["due date"].tol|'),
      also: offered("reply.event.data.text.tol|"),
      list: offered("args.lines.|"),
      number: offered("args.total.|"),
      unknown: offered("args.clientele.|"),
      longer: offered("other.args.client.|"),
    }).toStrictEqual({
      text: [
        "args.client.trim()|",
        "args.client.trimStart()|",
        "args.client.trimEnd()|",
        "args.client.toLowerCase()|",
        "args.client.toUpperCase()|",
        'args.client.includes("|")',
        'args.client.startsWith("|")',
        'args.client.endsWith("|")',
        'args.client.indexOf("|")',
        'args.client.lastIndexOf("|")',
        'args.client.replace("|", "")',
        'args.client.replaceAll("|", "")',
        "args.client.padStart(|)",
        "args.client.padEnd(|)",
        "args.client.slice(0, |)",
        'args.client.split("|")',
        "args.client.at(0)|",
        'args.client.concat("|")',
        "args.client.length|",
      ],
      begun: ["args.client.toLowerCase()|"],
      optional: ["args.client?.toLowerCase()|"],
      missing: ["args.week?.toLowerCase()|"],
      bracket: ['args["due date"].toLowerCase()|'],
      also: ["reply.event.data.text?.toLowerCase()|"],
      list: [
        "args.lines.length|",
        "args.lines.includes(|)",
        "args.lines.indexOf(|)",
        "args.lines.lastIndexOf(|)",
        "args.lines.at(0)|",
        "args.lines.slice(0, |)",
        "args.lines.concat(|)",
        'args.lines.join(", ")|',
        "args.lines.map((item) => |)",
        "args.lines.filter((item) => |)",
        "args.lines.some((item) => |)",
        "args.lines.every((item) => |)",
        "args.lines.find((item) => |)",
        "args.lines.findIndex((item) => |)",
        "args.lines.flat()|",
        "args.lines.flatMap((item) => |)",
        "args.lines.toSorted((a, b) => |)",
        "args.lines.toReversed()|",
        "args.lines.reduce((acc, item) => |, 0)",
      ],
      number: ["args.total.toFixed(2)|"],
      unknown: [],
      longer: [],
    });
  });

  it("offers nothing once it is whole, among quoted words or before anything is typed, unless asked", () => {
    // All it may read, then the words of JavaScript's own.
    const all = data.length - 1 + formulaWords.length;

    expect({
      whole: offered("args.client|"),
      method: offered("args.client.length|"),
      quoted: offered('args.client == "cl|'),
      escaped: offered('args.client == "a\\" cl|'),
      template: offered(`\`Hi \${args.cl|`),
      // Only a template reads data past `${`: other quotes hold it as words.
      single: offered("'price ${args.cl|'"),
      double: offered('"price ${args.cl|"'),
      within: offered(`\`It's \${args.client == "\${args.cl|`),
      past: offered(`\`It's \${{ a: "}" }.a} \${args.cl|`),
      after: offered(`\`Hi \${args.client}, args.cl|`),
      noted: offered("args.total /* it's args.cl|"),
      past$: offered("/* it's */ args.clientC|"),
      blank: offered("|"),
      number: offered("args.total > 5|"),
      asked: {
        whole: offered("args.client|", true),
        blank: offered("|", true).length,
        after: offered("args.total > |", true).length,
        quoted: offered('"|', true),
        past: offered("args.client.trim()|", true),
      },
    }).toStrictEqual({
      whole: [],
      method: [],
      quoted: [],
      escaped: [],
      template: [`\`Hi \${args.client|`, `\`Hi \${args.clientCode|`],
      single: [],
      double: [],
      within: [],
      past: [
        `\`It's \${{ a: "}" }.a} \${args.client|`,
        `\`It's \${{ a: "}" }.a} \${args.clientCode|`,
      ],
      after: [],
      noted: [],
      past$: ["/* it's */ args.clientCode|"],
      blank: [],
      number: [],
      asked: {
        whole: ["args.client|", "args.clientCode|"],
        blank: all,
        after: all,
        quoted: [],
        past: [],
      },
    });
  });
});

/** What is offered at the end of `before`, over data that says what is in it. */
const going = (before: string): string[] => offered(`${before}|`, false, typed);

/** The names of the methods and details offered for `text`, past its last `.`. */
const members = (text: string): string[] =>
  going(text).map((each) =>
    each
      .replace("|", "")
      .slice(text.length - 1)
      .replaceAll(/^\.|\(.*$/gu, "")
  );
const names = (on: string): string[] =>
  allMethods.filter((method) => methods[method][0] === on).map(methodName);

describe("what a formula's own code may go on with", () => {
  const [text, list, number] = [names("text"), names("list"), names("number")];

  it("offers every method the workflow's check allows and none it refuses, each written as it takes it", () => {
    const calls = Object.values(methods).map(([on, written]) => {
      const owner = { text: '"a"', list: "[1]", number: "(1)" }[on];
      return `${owner}.${written.replace("=> ", "=> 0")}`;
    });

    expect({
      names: new Set([...text, ...list, ...number]),
      blocked: blockedNames,
      refused: [
        ...calls,
        ...formulaWords.map((word) => {
          const [written, back] = wordSnippet(word);
          if (back === 0) {
            return word === "typeof" ? `${written}args` : written;
          }
          return `${written.slice(0, -back)}args${written.slice(-back)}`;
        }),
      ].filter((each) => !checkExpression(each).ok),
    }).toStrictEqual({
      names: new Set([...allowedMethods, "length"]),
      blocked: new Set(blockedProperties),
      refused: [],
    });
  });

  it.each([
    { kind: "text", of: "args.body.trim().", offers: text },
    { kind: "text", of: 'args.tags.join(", ").', offers: text },
    { kind: "text", of: "args.amount.toFixed(2).", offers: text },
    { kind: "text", of: "args.body.trim().slice(0, 5).", offers: text },
    { kind: "text", of: '(args.note ?? "").', offers: text },
    { kind: "text", of: '(JSON.stringify(args.lines) ?? "").', offers: text },
    { kind: "text", of: '"a.b".', offers: text },
    { kind: "text", of: `\`Hi \${args.body}\`.`, offers: text },
    { kind: "list", of: 'args.body.split(",").', offers: list },
    { kind: "list", of: "args.tags.filter((item) => item).", offers: list },
    { kind: "list", of: "args.tags.slice(0, 2).", offers: list },
    { kind: "list", of: "args.tags.concat([]).", offers: list },
    { kind: "list", of: "args.lines[0].parts.", offers: list },
    { kind: "list", of: "[1, 2].", offers: list },
    { kind: "number", of: "args.body.length.", offers: number },
    { kind: "number", of: 'args.body.indexOf("").', offers: number },
    { kind: "number", of: "(args.amount ?? 0).", offers: number },
    {
      kind: "number",
      of: 'args.tags.findIndex((item) => item === ")").',
      offers: number,
    },
    { kind: "nothing", of: "args.body.includes(args.note).", offers: [] },
    { kind: "nothing", of: "JSON.parse(args.body).", offers: [] },
    {
      kind: "text",
      of: 'String(args.amount).padStart(4, "0").padEnd(5).replace("0", "X").replaceAll("X", "").',
      offers: text,
    },
    { kind: "number", of: 'args.body.lastIndexOf("x").', offers: number },
    { kind: "number", of: "args.tags.lastIndexOf(args.body).", offers: number },
    { kind: "number", of: "Number(args.body).", offers: number },
    { kind: "number", of: "Math.max(1, args.amount).", offers: number },
    { kind: "number", of: "Date.parse(args.body).", offers: number },
    { kind: "number", of: "Date.UTC(2026, 1).", offers: number },
    { kind: "number", of: "Object.keys(args).length.", offers: number },
    { kind: "text", of: "Object.keys(args).map(key => key.", offers: text },
    { kind: "list", of: "Object.values(args).", offers: list },
    { kind: "list", of: "Object.entries(args).", offers: list },
    { kind: "nothing", of: "Array.isArray(args.tags).", offers: [] },
    { kind: "nothing", of: "Boolean(args.amount).", offers: [] },
    {
      kind: "text",
      of: "args.lines.map(line => line.parts).flat().map(x => x.",
      offers: text,
    },
    {
      kind: "text",
      of: "args.lines.flatMap(line => line.parts).map(x => x.",
      offers: text,
    },
    {
      kind: "text",
      of: "args.lines.flatMap(line => line.sku).map(x => x.",
      offers: text,
    },
    {
      kind: "text",
      of: "args.lines.toSorted().toReversed().map(line => line.sku.",
      offers: text,
    },
    { kind: "text", of: "args.lines.toSorted((a,b) => a.sku.", offers: text },
    { kind: "text", of: "args.lines.toSorted((a,b) => b.sku.", offers: text },
    {
      kind: "text",
      of: "args.lines.reduce((sum,line) => line.sku.",
      offers: text,
    },
    {
      kind: "number",
      of: "args.lines.reduce((sum,line,index) => index.",
      offers: number,
    },
    {
      kind: "number",
      of: "args.lines.reduce((sum,line) => sum + line.count, 0).",
      offers: number,
    },
    {
      kind: "nothing",
      of: "args.lines.reduce((sum,line) => sum, line.",
      offers: [],
    },
    { kind: "nothing", of: "(args.body ?? args.amount).", offers: [] },
    { kind: "nothing", of: "(args.urgent ?? args.lines[0]).", offers: [] },
    { kind: "nothing", of: "args.amount > 5.", offers: [] },
    {
      kind: "text",
      of: `args.tags${".map((x) => (x ?? x))".repeat(20)}.map((x) => x.`,
      offers: text,
    },
    {
      kind: "nothing",
      of: `${"(".repeat(5000)}args.body${")".repeat(5000)}.`,
      offers: [],
    },
    { kind: "text", of: "((args.body)).", offers: text },
    { kind: "text", of: "args.tags.map(((tag) => tag.", offers: text },
    { kind: "text", of: "args.tags.map((tag => tag.", offers: text },
    {
      kind: "text",
      of: "args.lines.map(((line) => line.sku)).map((sku) => sku.",
      offers: text,
    },
    { kind: "list", of: "args.tags.map((tag, at, all) => all.", offers: list },
    {
      kind: "list",
      of: "args.tags.reduce((acc, tag, at, all) => all.",
      offers: list,
    },
    {
      kind: "nothing",
      of: "args.lines.map(line => line.parts).flat(2).",
      offers: [],
    },
    {
      kind: "nothing",
      of: "args.lines.map(line => line.parts).flat(0).",
      offers: [],
    },
    { kind: "nothing", of: "Math?.round(1).", offers: [] },
    {
      kind: "nothing",
      of: "args.tags.map((tag, at, all, more) => more.",
      offers: [],
    },
    { kind: "nothing", of: "args.constructor.", offers: [] },
    { kind: "nothing", of: "Math.random().", offers: [] },
  ])("offers what goes on from $kind after $of", ({ of, offers }) => {
    expect(members(of)).toStrictEqual(offers);
  });

  it("marks flattened items as possibly missing when inner arrays can be absent", () => {
    const withOptionalParts = [
      dataOf("args.lines", "Order lines", {
        kind: "array",
        type: {
          kind: "array",
          item: {
            kind: "object",
            fields: {
              parts: { kind: "array", item: { kind: "string" } },
              optionalParts: {
                kind: "array",
                item: { kind: "string" },
                optional: true,
              },
            },
          },
        },
      }),
    ];

    expect({
      flatMapNullable: offered(
        "args.lines.flatMap(line => line.optionalParts?.slice()).map(part => part.tr|",
        false,
        withOptionalParts
      ),
      flatMapOptionalField: offered(
        "args.lines.flatMap(line => line.optionalParts).map(part => part.tr|",
        false,
        withOptionalParts
      ),
      flatNullable: offered(
        "args.lines.map(line => line.optionalParts).flat().map(part => part.tr|",
        false,
        withOptionalParts
      ),
      flatMapPresent: offered(
        "args.lines.flatMap(line => line.parts).map(part => part.tr|",
        false,
        withOptionalParts
      ),
      flatPresent: offered(
        "args.lines.map(line => line.parts).flat().map(part => part.tr|",
        false,
        withOptionalParts
      ),
    }).toStrictEqual({
      flatMapNullable: [
        "args.lines.flatMap(line => line.optionalParts?.slice()).map(part => part?.trim()|",
        "args.lines.flatMap(line => line.optionalParts?.slice()).map(part => part?.trimStart()|",
        "args.lines.flatMap(line => line.optionalParts?.slice()).map(part => part?.trimEnd()|",
      ],
      flatMapOptionalField: [
        "args.lines.flatMap(line => line.optionalParts).map(part => part?.trim()|",
        "args.lines.flatMap(line => line.optionalParts).map(part => part?.trimStart()|",
        "args.lines.flatMap(line => line.optionalParts).map(part => part?.trimEnd()|",
      ],
      flatNullable: [
        "args.lines.map(line => line.optionalParts).flat().map(part => part?.trim()|",
        "args.lines.map(line => line.optionalParts).flat().map(part => part?.trimStart()|",
        "args.lines.map(line => line.optionalParts).flat().map(part => part?.trimEnd()|",
      ],
      flatMapPresent: [
        "args.lines.flatMap(line => line.parts).map(part => part.trim()|",
        "args.lines.flatMap(line => line.parts).map(part => part.trimStart()|",
        "args.lines.flatMap(line => line.parts).map(part => part.trimEnd()|",
      ],
      flatPresent: [
        "args.lines.map(line => line.parts).flat().map(part => part.trim()|",
        "args.lines.map(line => line.parts).flat().map(part => part.trimStart()|",
        "args.lines.map(line => line.parts).flat().map(part => part.trimEnd()|",
      ],
    });
  });

  it("reads the initial value past the caret inside a reduction", () => {
    expect(
      offered("args.lines.reduce((sum, line) => sum.|, 0)", false, typed)
    ).toStrictEqual(["args.lines.reduce((sum, line) => sum.toFixed(2)|, 0)"]);
    expect(
      offered('args.lines.reduce((acc, line) => acc.|, "")', false, typed)
    ).toContain('args.lines.reduce((acc, line) => acc.trim()|, "")');
    expect(
      offered(
        "args.lines.map(line => line.parts.reduce((acc, part) => acc.|, line.sku))",
        false,
        typed
      )
    ).toContain(
      "args.lines.map(line => line.parts.reduce((acc, part) => acc.trim()|, line.sku))"
    );
    expect(
      offered('args.lines.reduce((acc, line) => "acc.|", "")', false, typed)
    ).toStrictEqual([]);
    expect(
      offered(
        "args.lines.reduce((acc, line) => /* acc.| */ acc, 0)",
        false,
        typed
      )
    ).toStrictEqual([]);
  });

  it("reads what may be missing with ?., past an item, a detail or parentheses, but not further on in one chain", () => {
    expect({
      item: going("args.tags.at(0).tol"),
      index: going("args.tags[0].tol"),
      found: going("args.tags.find((item) => item).tol"),
      detail: going("args.lines.map((line) => line.count.tof"),
      chain: going("args.note?.trim().tol"),
      // Of what is missing, it is no text either.
      json: going("JSON.stringify(args.note).tri"),
      parted: going("(args.note?.trim()).tol"),
      made: going("args.tags.map((x) => x.at(0)).map((y) => y.tol"),
      part: going("args.lines.map((x) => x.parts[0]).map((y) => y.tol"),
      kept: going(
        "args.tags.map((x) => x.at(0)).filter((y) => y).map((z) => z.tol"
      ),
      filled: going('args.tags.map((x) => (x.at(0) ?? "")).map((y) => y.tol'),
    }).toStrictEqual({
      item: ["args.tags.at(0)?.toLowerCase()|"],
      index: ["args.tags[0]?.toLowerCase()|"],
      found: ["args.tags.find((item) => item)?.toLowerCase()|"],
      detail: ["args.lines.map((line) => line.count?.toFixed(2)|"],
      chain: ["args.note?.trim().toLowerCase()|"],
      json: [
        "JSON.stringify(args.note)?.trim()|",
        "JSON.stringify(args.note)?.trimStart()|",
        "JSON.stringify(args.note)?.trimEnd()|",
      ],
      parted: ["(args.note?.trim())?.toLowerCase()|"],
      made: ["args.tags.map((x) => x.at(0)).map((y) => y?.toLowerCase()|"],
      part: ["args.lines.map((x) => x.parts[0]).map((y) => y?.toLowerCase()|"],
      kept: [
        "args.tags.map((x) => x.at(0)).filter((y) => y).map((z) => z?.toLowerCase()|",
      ],
      filled: [
        'args.tags.map((x) => (x.at(0) ?? "")).map((y) => y.toLowerCase()|',
      ],
    });
  });

  it("offers a callback's own parameters, what each holds, in place of data of the same name, and nothing where they are named", () => {
    expect({
      name: going("args.tags.some((item) => it"),
      bare: going("args.tags.some(line => li"),
      text: members("args.tags.some((item) => item."),
      details: members("args.lines.some((line) => line."),
      quoted: going("args.lines.some((line) => line.du"),
      deep: members(
        "args.lines.some((line) => line.parts.every((part) => line."
      ),
      made: members("args.lines.map((line) => line.sku).filter((sku) => sku."),
      place: members("args.tags.filter((tag, index) => index."),
      loop: going("item.to"),
      past: going("args.tags.some((line) => line) && lin"),
      naming: [
        "args.tags.some(it",
        "args.tags.some((it",
        "args.tags.some(((it",
        "args.tags.some(((item, it",
      ].flatMap(going),
      accented: going("args.tags.map(éarg => éar"),
    }).toStrictEqual({
      name: ["args.tags.some((item) => item|"],
      bare: [
        "args.tags.some(line => line|",
        "args.tags.some(line => args.lines|",
      ],
      text,
      details: ["sku", "count", '["due date"]', "parts"],
      quoted: ['args.lines.some((line) => line["due date"]|'],
      deep: ["sku", "count", '["due date"]', "parts"],
      made: text,
      place: number,
      loop: ["item.toFixed(2)|"],
      past: ["args.tags.some((line) => line) && args.lines|"],
      naming: [],
      accented: ["args.tags.map(éarg => éarg|"],
    });
  });

  it.each([
    { at: "args.body.|trim()", first: "args.body.trim()" },
    { at: "args.lines.|join()", first: "args.lines.includes()" },
    {
      at: "args.lines.|map(/* c */ x => x)",
      first: "args.lines.map(/* c */ x => x)",
    },
    {
      at: 'args.lines.|join(") => ")',
      first: 'args.lines.includes(") => ")',
    },
    {
      at: `\`Hi \${args.body.|trim()}\``,
      first: `\`Hi \${args.body.trim()}\``,
    },
    { at: "JSON.pa|rse()", first: undefined },
    { at: "Math.mi|n(1, 2, 3)", first: "Math.min(1, 2, 3)" },
    { at: "Math.ma|x(1, 2)", first: "Math.max(1, 2)" },
    { at: "Math.ro|und(1, 2)", first: undefined },
    { at: "Math.mi|n(...args.tags)", first: undefined },
    { at: "args.body.rep|lace(args.body, x => x)", first: undefined },
    { at: "args.tags.red|uce((a,b) => a, x => x)", first: undefined },
    { at: "args.tags.red|uce((a,b) => a, ...args.tags)", first: undefined },
    { at: "Date.U|TC(2026)", first: undefined },
    { at: "Date.U|TC(2026, 0)", first: "Date.UTC(2026, 0)" },
    { at: "Date.U|TC(1,2,3,4,5,6,7,8)", first: undefined },
    { at: "Str|ing(args.amount, 1)", first: undefined },
    { at: "args.tags.map(Math => Math.ro|und(2))", first: undefined },
    { at: "args.tags.map(String => Str|ing(2))", first: undefined },
    { at: "args.tags.toS|orted()", first: "args.tags.toSorted()" },
    { at: "args.tags.toS|orted(1)", first: undefined },
    { at: "args.tags.toS|orted(a => a)", first: "args.tags.toSorted(a => a)" },
    {
      at: "args.tags.toS|orted(() => 0)",
      first: "args.tags.toSorted(() => 0)",
    },
    { at: "args.tags.toS|orted((a,b,c) => 0)", first: undefined },
    {
      at: "args.tags.toS|orted((a,b) => 0)",
      first: "args.tags.toSorted((a,b) => 0)",
    },
    { at: "args.tags.red|uce((a,b) => a)", first: undefined },
    {
      at: "args.tags.red|uce((a,b) => a, 0)",
      first: "args.tags.reduce((a,b) => a, 0)",
    },
    {
      at: "args.tags.red|uce((a,b,i) => a, 0)",
      first: "args.tags.reduce((a,b,i) => a, 0)",
    },
    { at: "args.tags.map((tag) => t|())", first: undefined },
    {
      at: "args.tags.|join(args.body)",
      first: "args.tags.includes(args.body)",
    },
    {
      at: "args.tags.|map((tag) => tag)",
      first: "args.tags.map((tag) => tag)",
    },
    {
      at: "args.tags.|some(((tag) => tag))",
      first: "args.tags.map(((tag) => tag))",
    },
    {
      at: "args.tags.map((JSON) => JSON.st|ringify(args.body))",
      first: "args.tags.map((JSON) => JSON.startsWith(args.body))",
    },
    {
      at: "args.tags.map((JSON) => JS|)",
      first: "args.tags.map((JSON) => JSON)",
    },
    {
      at: "args.tags.map((undefined) => und|)",
      first: "args.tags.map((undefined) => undefined)",
    },
    {
      at: "args.tags.map((tag) => t|(args.body))",
      first: "args.tags.map((tag) => typeof (args.body))",
    },
    {
      at: "JSON.pa|rse(args.body)",
      first: "JSON.parse(args.body)",
    },
    // One value is all JSON takes, however many commas are within it.
    {
      at: 'JSON.str|ingify([args.body, ","].concat(args.tags, 1))',
      first: 'JSON.stringify([args.body, ","].concat(args.tags, 1))',
    },
    { at: "JSON.pa|rse(args.body, args.note)", first: undefined },
    { at: "JSON.pa|rse(args.body, )", first: undefined },
    { at: "JSON.|stringify(args.lines, null, 2)", first: undefined },
    { at: "t|(args.body, args.note)", first: undefined },
    {
      at: "args.tags.|map((tag, at) => tag)",
      first: "args.tags.map((tag, at) => tag)",
    },
    {
      at: "args.tags.|map((tag) => tag, args.body)",
      first: "args.tags.reduce((tag) => tag, args.body)",
    },
    { at: "args.tags.ma|p((tag) => tag, args.body)", first: undefined },
    { at: "args.tags.jo|in(args.body, args.note)", first: undefined },
    { at: "args.body.tr|im(args.note)", first: undefined },
    {
      at: "args.body.|slice(1, 2)",
      first: "args.body.includes(1, 2)",
    },
    {
      at: "args.body.|concat(args.body, args.body, args.body)",
      first: "args.body.concat(args.body, args.body, args.body)",
    },
    {
      at: "args.lines.some((l) => l.s|)",
      first: "args.lines.some((l) => l.sku)",
    },
    // A value isn't called, and some names are never read.
    { at: "args.lines[0].|trim()", first: undefined },
    { at: "args.bo|dy(args.body)", first: undefined },
    { at: "args.lines.some((l) => l.cons|)", first: undefined },
    { at: "args.lines.some((l) => l.pro|)", first: undefined },
    { at: "args.cons|", first: undefined },
  ])(
    "offers at $at nothing the workflow's check refuses, and nothing twice",
    ({ at, first }) => {
      const caret = at.indexOf("|");
      const formula = at.replace("|", "");
      const taken = formulaSuggestions(formula, caret, typed, true).map(
        ({ start, insert }) =>
          `${formula.slice(0, start)}${insert}${formula.slice(caret).replace(nameRest, "")}`
      );

      expect({
        first: taken[0],
        twice: taken.length - new Set(taken).size,
        refused: taken.filter(
          (each) => !checkExpression(each, { roots: ["item"] }).ok
        ),
      }).toStrictEqual({ first, twice: 0, refused: [] });
    }
  );

  it("reads past a comment what is typed after a ., and whole names in any alphabet", () => {
    expect({
      noted: going("args.body. /* c */ tol"),
      shadowed: going("args.tags.map((itemé) => item"),
    }).toStrictEqual({
      noted: ["args.body.toLowerCase()|"],
      shadowed: [],
    });
  });

  it("offers all there is, when asked, at the start of a list or of what a template reads, not of a key", () => {
    const all = data.length - 1 + formulaWords.length;

    expect({
      list: offered("[|", true).length,
      template: offered(`\`Hi \${|`, true).length,
      key: offered("args.lines[|", true),
      words: offered("`Hi {|", true),
    }).toStrictEqual({ list: all, template: all, key: [], words: [] });
  });

  it("offers JavaScript's own words after the data, and of JSON its two methods, never a global the check refuses", () => {
    expect({
      json: offered("JS|"),
      member: offered("JSON.|"),
      called: offered("JSON.st|ringify(args.lines)"),
      true: offered("args.urgent == tr|"),
      typeof: offered("ty|"),
      after: offered("t|"),
      nothing: offered("nu|"),
      refused: ["Math.ran|", "Date.no|", "Object.cre|", "wind|"].flatMap(
        (each) => offered(each)
      ),
      // A name after a `.` is of what is before it, spaces between or not.
      name: offered("args.nothing. tr|"),
    }).toStrictEqual({
      json: ["JSON.stringify(|)", "JSON.parse(|)"],
      member: ["JSON.stringify(|)", "JSON.parse(|)"],
      called: ["JSON.stringify|ringify(args.lines)"],
      true: ["args.urgent == true|"],
      typeof: ["typeof |"],
      after: [
        "args.total|",
        "(reply.timedOut === false ? reply.event.data.text : null)|",
        "true|",
        "typeof |",
      ],
      nothing: [
        // The data's formula has the word, and data comes first.
        "(reply.timedOut === false ? reply.event.data.text : null)|",
        "Number(|)",
        "null|",
      ],
      refused: [],
      name: [],
    });
  });
});

let root: Root | undefined;

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

const field = (): HTMLTextAreaElement => {
  const found = document.querySelector("textarea");
  if (found === null) {
    throw new Error("No field");
  }
  return found;
};

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[role='option']"),
];

const listed = (): string[] => rows().map(({ textContent }) => textContent);

/** The one the arrows stand on, as the field names it. */
const current = (): string | undefined => {
  const id = field().getAttribute("aria-activedescendant");
  return rows().find(
    (row) => row.id === id && row.getAttribute("aria-selected") === "true"
  )?.textContent;
};

/** Types in the field so it holds `written`, the caret at its `|`, else at its end. */
const type = async (written: string): Promise<void> => {
  const text = written.replace("|", "");
  const caret = written.includes("|") ? written.indexOf("|") : text.length;
  await act$(() => {
    const box = field();
    box.focus();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, text);
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** What the field holds, its caret at the `|`. */
const held = (): string => {
  const { value, selectionStart } = field();
  return `${value.slice(0, selectionStart)}|${value.slice(selectionStart)}`;
};

/** What the field says of its list to a screen reader. */
const said = () => ({
  role: field().getAttribute("role"),
  ...Object.fromEntries(
    ["autocomplete", "haspopup", "expanded", "controls"].map((name) => [
      name,
      field().getAttribute(`aria-${name}`),
    ])
  ),
});

/** Marks the field's words from `start` to `end`, as Shift and an arrow do. */
const mark = async (
  start: number,
  end: number,
  way: "forward" | "backward"
): Promise<void> => {
  await act$(() => {
    // React hears of a selection from the field that took focus.
    field().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    field().setSelectionRange(start, end, way);
    field().dispatchEvent(
      new KeyboardEvent("keyup", { key: "Shift", bubbles: true })
    );
  });
};

/** Presses `key`; whether the field was left to do what it does with it. */
const press = async (
  key: string,
  more: KeyboardEventInit = {}
): Promise<boolean> => {
  let left = false;
  await act$(() => {
    left = field().dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...more,
      })
    );
  });
  return left;
};

/** The field in a panel that Escape closes and in a form: what each hears, and what is written. */
const Page = ({
  first,
  locked,
  heard,
  saved,
}: {
  first: string;
  locked: boolean;
  heard: string[];
  saved: string[];
}) => {
  const [text, setText] = useState(first);
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a panel, which hears what the field lets by
    <form
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          heard.push("closed");
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        heard.push("sent");
      }}
    >
      <FormulaEditor
        data={data}
        label="Condition"
        locked={locked}
        onBlur={() => {
          heard.push("left");
        }}
        onChange={(next) => {
          saved.push(next);
          setText(next);
        }}
        value={text}
      />
    </form>
  );
};

const opened = async (first = "", locked = false) => {
  const heard: string[] = [];
  const saved: string[] = [];
  await act$(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Page first={first} heard={heard} locked={locked} saved={saved} />
      </I18nProvider>
    );
  });
  return { heard, saved };
};

describe("a formula's field", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("walks what it offers by the arrows, round its ends, and takes one with Enter or Tab, typing on where it goes on", async () => {
    await opened();
    await type("args.client.");
    const first = current();
    await press("ArrowUp");
    const last = current();
    await press("ArrowDown");
    await press("ArrowUp");
    await press("ArrowUp");
    const enter = await press("Enter");
    const words = {
      value: field().value,
      caret: field().selectionStart,
      open: rows().length,
    };
    await type("args.tot");
    const tab = await press("Tab");

    expect({
      first,
      last,
      enter,
      words,
      tab,
      value: field().value,
    }).toStrictEqual({
      first: "trim()Without spaces around it",
      last: "lengthNumber of characters",
      enter: false,
      words: {
        value: 'args.client.concat("")',
        caret: 'args.client.concat("'.length,
        open: 0,
      },
      tab: false,
      value: "args.total",
    });
  });

  it("takes a pressed one without leaving the field, so nothing saves half written", async () => {
    const { heard, saved } = await opened();
    await type("args.cl");
    const offers = listed();
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    await act$(() => {
      rows()[1]?.dispatchEvent(down);
      rows()[1]?.click();
    });
    const pressed = [...heard];
    await act$(() => {
      field().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect({
      offers,
      held: down.defaultPrevented,
      pressed,
      value: field().value,
      after: heard,
      saved,
    }).toStrictEqual({
      offers: ["ClientTriggerargs.client", "Client codeTriggerargs.clientCode"],
      // The press moves no focus.
      held: true,
      pressed: [],
      value: "args.clientCode",
      after: ["left"],
      saved: ["args.cl", "args.clientCode"],
    });
  });

  it("changes only the name of a method that is called there already, by key or by press, what it is given kept", async () => {
    await opened();
    await type("args.week.tr|im()");
    await press("Enter");
    const byEnter = held();
    await type('args.week.in|cludes("hello") && args.client');
    await press("Tab");
    const byTab = held();
    await type("args.client.to|Lower()");
    await act$(() => {
      rows()[0]?.click();
    });
    const byPress = held();
    await type("args.client.tr|ém()");
    await press("Enter");
    const accented = held();
    // Called as it should be, there is nothing left to offer.
    await type("args.client.trim|()");

    expect({
      byEnter,
      byTab,
      byPress,
      accented,
      open: rows().length,
    }).toStrictEqual({
      byEnter: "args.week?.trim|()",
      byTab: 'args.week?.includes|("hello") && args.client',
      byPress: "args.client.toLowerCase|()",
      accented: "args.client.trim|()",
      open: 0,
    });
  });

  it("knows a method for called past spaces and comments, but not by what a comment says", async () => {
    await opened();
    const taken: string[] = [];
    for (const after of [
      ' ("hello")',
      '\n  ("hello")',
      ' /* a ** (b) */ ("hello")',
      ' // which (one)\n("hello")',
      " // which (one)",
      " /* which (one) */",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await type(`args.week.in|cludes${after}`);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await press("Tab");
      taken.push(held());
    }

    expect(taken).toStrictEqual([
      'args.week?.includes| ("hello")',
      'args.week?.includes|\n  ("hello")',
      'args.week?.includes| /* a ** (b) */ ("hello")',
      'args.week?.includes| // which (one)\n("hello")',
      'args.week?.includes("|") // which (one)',
      'args.week?.includes("|") /* which (one) */',
    ]);
  });

  it("offers nothing while words are marked, either way, nor for Control+Space on them", async () => {
    await opened();
    const text = "args.cl";
    const seen: number[] = [];
    for (const [start, end, way] of [
      [text.length - 1, text.length, "backward"],
      [text.length - 1, text.length, "forward"],
      [0, text.length, "backward"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await type("");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await type(text);
      seen.push(rows().length);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await mark(start, end, way);
      seen.push(rows().length);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await press(" ", { ctrlKey: true, code: "Space" });
      seen.push(rows().length);
    }

    expect(seen).toStrictEqual([2, 0, 0, 2, 0, 0, 2, 0, 0]);
  });

  it("says to a screen reader that it opens a list, whether that is open, and which one the keys stand on", async () => {
    await opened();
    const closed = said();
    await type("args.cl");
    const list = document.querySelector("[role='listbox']")?.id;

    expect({ closed, open: said(), current: current() }).toStrictEqual({
      closed: {
        role: "combobox",
        autocomplete: "list",
        haspopup: "listbox",
        expanded: "false",
        controls: null,
      },
      open: {
        role: "combobox",
        autocomplete: "list",
        haspopup: "listbox",
        expanded: "true",
        controls: list,
      },
      current: "ClientTriggerargs.client",
    });
  });

  it("isn't left as a finger puts focus on what it offers, only once focus goes elsewhere", async () => {
    const { heard } = await opened();
    await type("args.cl");
    const leaveFor = async (relatedTarget: Element) => {
      await act$(() => {
        field().dispatchEvent(
          new FocusEvent("focusout", { bubbles: true, relatedTarget })
        );
      });
      return { heard: [...heard], open: rows().length };
    };

    expect({
      offered: await leaveFor(rows()[0] ?? document.body),
      elsewhere: await leaveFor(document.body),
    }).toStrictEqual({
      offered: { heard: [], open: 2 },
      elsewhere: { heard: ["left"], open: 0 },
    });
  });

  it("closes only what it offers with Escape, then leaves every key to the field and the panel round it", async () => {
    const { heard } = await opened();
    await type("args.cl");
    await press("Escape");
    const after = { open: rows().length, heard: [...heard] };
    const enter = await press("Enter");
    const tab = await press("Tab");
    await press("Escape");

    expect({
      after,
      enter,
      tab,
      heard,
      value: field().value,
    }).toStrictEqual({
      after: { open: 0, heard: [] },
      enter: true,
      tab: true,
      heard: ["closed"],
      value: "args.cl",
    });
  });

  it("offers all there is for Control+Space, starts a line with Shift+Enter and sends its form with Control+Enter", async () => {
    const { heard } = await opened("args.total > ");
    await act$(() => {
      field().focus();
      field().setSelectionRange(13, 13);
    });
    await press(" ", { ctrlKey: true, code: "Space" });
    const all = rows().length;
    const line = await press("Enter", { shiftKey: true });
    await press("Enter", { ctrlKey: true });

    expect({ all, line, heard, value: field().value }).toStrictEqual({
      all: data.length - 1 + formulaWords.length,
      line: true,
      heard: ["sent"],
      value: "args.total > ",
    });
  });

  it("offers nothing to who may only look", async () => {
    await opened("args.total > ", true);
    await press(" ", { ctrlKey: true, code: "Space" });

    expect({
      open: rows().length,
      readOnly: field().readOnly,
    }).toStrictEqual({ open: 0, readOnly: true });
  });
});
