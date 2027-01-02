import { describe, expect, it } from "vite-plus/test";

import { insertAt, keyFor, readablesAt, withEntry } from "./readable-data.ts";

// What a step's fields may read where it stands, for Insert data: the
// run's own values, then the results of the steps that ran before it as
// the format's check sees them (its own list's before it, the lists
// around it before those, never one nested in an earlier step's lists),
// a loop's item and a catch's failure where it stands in one; and how a
// pick is written into a field: at its caret, or kept under a name of
// its own in a JSON object.

const source = JSON.stringify({
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
  args: {
    kind: "object",
    fields: { customer: { kind: "string" }, "e-mail": { kind: "string" } },
  },
  params: {
    region: { label: "Region", sensitive: false, type: { kind: "string" } },
    apiKey: { label: "API key", sensitive: true, type: { kind: "string" } },
  },
  state: { seen: { kind: "number" } },
  steps: [
    {
      id: "summarize",
      title: "Summarise the request",
      type: "generate",
      instructions: "Summarise",
      input: {},
      returns: {
        kind: "object",
        fields: { brief: { kind: "string" }, urgent: { kind: "boolean" } },
      },
    },
    { id: "pause", type: "wait", for: "1 minute" },
    {
      id: "each",
      type: "forEach",
      items: { $expr: "args.customer" },
      do: [
        {
          id: "lookup",
          type: "call",
          connection: "crm",
          action: "contacts.find",
        },
        {
          id: "guarded",
          type: "try",
          try: [{ id: "inner", type: "wait", for: "1 minute" }],
          catch: { do: [{ id: "recover", type: "wait", for: "1 minute" }] },
        },
      ],
    },
    { id: "after", type: "wait", for: "1 minute" },
  ],
});

/** `text` read as JSON, or none for none. */
const jsonOf = (text: string | undefined): unknown => {
  if (text === undefined) {
    return undefined;
  }
  const value: unknown = JSON.parse(text);
  return value;
};

/** The expressions a field of step `id` may read, in order. */
const expressions = (id: string | null): string[] =>
  readablesAt(source, id).map(({ expression }) => expression);

const run = ["args.customer", 'args["e-mail"]', "params.region", "state.seen"];

describe("what a step's fields may read", () => {
  it("offers the page cursor and item together, then only the collected pages", () => {
    const document = {
      steps: [
        {
          id: "pages",
          type: "repeat",
          until: { $expr: "true" },
          collect: null,
          do: [
            {
              id: "rows",
              type: "forEach",
              items: { $expr: "[]" },
              do: [{ id: "read", type: "value", value: 2 }],
            },
          ],
        },
      ],
    };
    const reads = (id: string | null) =>
      readablesAt(document, id).map(({ expression }) => expression);
    expect([
      reads("pages"),
      reads("rows"),
      reads("read"),
      reads(null),
    ]).toStrictEqual([[], ["current"], ["item", "current"], ["pages"]]);
  });

  it("offers a loop's whole list after the loop, even when it collects null", () => {
    const loop = {
      id: "each",
      type: "forEach",
      items: { $expr: "[1]" },
      do: [],
    };
    const document = {
      steps: [
        loop,
        { ...loop, id: "kept", collect: null },
        { id: "last", type: "wait" },
      ],
    };
    for (const id of ["last", null]) {
      expect(readablesAt(document, id)).toMatchObject([
        {
          source: { kind: "step", id: "kept" },
          expression: "kept",
          kind: "array",
        },
      ]);
    }
  });

  it("reads the run's own values, its sensitive settings left out, and each named field of an Ask AI step before it", () => {
    expect({
      first: expressions("summarize"),
      next: expressions("pause"),
      region: readablesAt(source, "pause").find(
        ({ expression }) => expression === "params.region"
      )?.name,
    }).toStrictEqual({
      first: run,
      next: [...run, "summarize.brief", "summarize.urgent"],
      region: "Region",
    });
  });

  it("reads a loop's item and a catch's failure only inside them, and never a step nested in an earlier step's lists", () => {
    expect({
      inLoop: expressions("guarded"),
      inCatch: expressions("recover"),
      loopItself: expressions("each"),
      after: expressions("after"),
    }).toStrictEqual({
      inLoop: [...run, "item", "summarize.brief", "summarize.urgent", "lookup"],
      inCatch: [
        ...run,
        "item",
        "error.message",
        "summarize.brief",
        "summarize.urgent",
        "lookup",
      ],
      loopItself: [...run, "summarize.brief", "summarize.urgent"],
      after: [...run, "summarize.brief", "summarize.urgent"],
    });
  });

  it("gives the workflow's result every top step's, and nothing for a step it doesn't hold or a draft that doesn't read", () => {
    expect({
      result: expressions(null),
      missing: expressions("nowhere"),
      unread: readablesAt("{ not json", "summarize"),
    }).toStrictEqual({
      result: [...run, "summarize.brief", "summarize.urgent"],
      missing: [],
      unread: [],
    });
  });
});

describe("writing a pick into a field", () => {
  it("puts the words where the caret stood, over what was selected, or at the end with a space before them", () => {
    expect([
      insertAt("total > ", "invoice.total"),
      insertAt("total >", "invoice.total"),
      insertAt("", "invoice.total"),
      insertAt("a + b", "c", { start: 4, end: 5 }),
      insertAt("ab", "x", { start: 9, end: 9 }),
    ]).toStrictEqual([
      { text: "total > invoice.total", caret: 21 },
      { text: "total > invoice.total", caret: 21 },
      { text: "invoice.total", caret: 13 },
      { text: "a + c", caret: 5 },
      { text: "abx", caret: 3 },
    ]);
  });

  it("keeps a pick in a JSON object under its last part as its name, made unique, and leaves anything but an object alone", () => {
    const first = withEntry("", "summarize.brief");
    const second = withEntry(first?.text ?? "", "other.brief");
    expect({
      first: jsonOf(first?.text),
      second: jsonOf(second?.text),
      keys: [first?.key, second?.key, keyFor('args["e-mail"]', new Set())],
      list: withEntry("[1]", "a.b"),
      expression: withEntry('{"$expr": "a"}', "a.b"),
      words: withEntry("not json", "a.b"),
    }).toStrictEqual({
      first: { brief: { $expr: "summarize.brief" } },
      second: {
        brief: { $expr: "summarize.brief" },
        brief2: { $expr: "other.brief" },
      },
      keys: ["brief", "brief2", "e-mail"],
      list: undefined,
      expression: undefined,
      words: undefined,
    });
  });
});
