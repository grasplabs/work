import type { WorkflowActionInput } from "@grasp-os/shared/workflow-actions";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import { dataOf, givenType, stepDataAt } from "./step-data.ts";
import type { Called } from "./test-calls.ts";

// What later steps read of an app's action or an App's function: the
// details core says it answers, each by an expression that holds where one
// may be missing, and no more than that.

const answer = (output: Record<string, unknown> | null): Called => {
  const input: WorkflowActionInput = { input: {}, output, readOnly: true };
  return new Map([["find", input]]);
};

const text = { type: "string" };

/** An order as an app answers it: one detail inside another, some of them optional. */
const order = {
  type: "object",
  properties: {
    id: text,
    total: { type: "number" },
    "due date": text,
    buyer: {
      type: "object",
      properties: { email: text, "full name": text },
      required: ["email"],
    },
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sku: text,
          price: { type: "object", properties: { net: { type: "number" } } },
        },
        required: ["sku", "price"],
      },
    },
    note: { anyOf: [text, { type: "null" }] },
    extra: {},
  },
  required: ["id", "total", "lines", "note", "extra"],
};

const draft = (find: Record<string, unknown> = {}): string =>
  JSON.stringify({
    steps: [
      { id: "find", type: "call", connection: "shop", action: "get", ...find },
      {
        id: "each",
        type: "forEach",
        items: { $expr: "find.lines" },
        do: [{ id: "inner", type: "wait", for: "1 day" }],
      },
      { id: "last", type: "wait", for: "1 day" },
    ],
  });

/** What step `at` reads of `find`: each name, its expression, its kind and whether it may be missing. */
const readsAt = (source: string, at: string | null, called?: Called) =>
  stepDataAt(source, at, false, called).map(
    ({ name, expression, kind, maybe }) => [name, expression, kind, maybe]
  );

const cursorReads = (initial: unknown, next: unknown) =>
  stepDataAt(
    {
      steps: [
        {
          id: "poll",
          type: "repeat",
          do: [],
          initial,
          next,
          until: { $expr: "true" },
        },
      ],
    },
    "poll",
    "collect"
  ).map(({ expression, kind, maybe }) => [expression, kind, maybe]);

describe("what a call answers, detail by detail", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("rebinds only the cursor and types the post-body rule and collection", () => {
    const document = {
      steps: [
        {
          id: "pages",
          type: "repeat",
          initial: { cursor: "first" },
          if: { $expr: "true" },
          do: [
            {
              id: "page",
              type: "value",
              value: { token: { $expr: "current.cursor" }, done: false },
            },
            {
              id: "inner",
              type: "repeat",
              initial: { start: { $expr: "current.cursor" } },
              do: [{ id: "read", type: "value", value: 1 }],
              until: { $expr: "true" },
            },
          ],
          until: { $expr: "page.done" },
          next: { cursor: "last" },
          collect: { token: { $expr: "page.token" } },
        },
      ],
    };
    const reads = (id: string, inside: false | "collect" = false) =>
      stepDataAt(document, id, inside).map(({ expression, kind }) => [
        expression,
        kind,
      ]);
    expect(reads("pages")).toStrictEqual([]);
    expect(reads("pages", "collect")).toStrictEqual([
      ["current.cursor", "string"],
      ["current", "object"],
      ["page.token", "string"],
      ["page.done", "boolean"],
    ]);
    expect(reads("inner")).toContainEqual(["current.cursor", "string"]);
    expect(reads("read")).toStrictEqual([
      ["current.start", "string"],
      ["current", "object"],
      ["page.token", "string"],
      ["page.done", "boolean"],
    ]);
    expect(stepDataAt(document, null)).toMatchObject([
      {
        expression: "pages",
        maybe: true,
        type: {
          kind: "array",
          item: { kind: "object", fields: { token: { kind: "string" } } },
        },
      },
    ]);
  });

  it("uses the first matching step's ancestry while a draft has duplicate IDs", () => {
    const document = {
      args: { kind: "object", fields: { start: { kind: "string" } } },
      steps: [
        {
          id: "a",
          type: "repeat",
          initial: 1,
          until: { $expr: "true" },
          do: [{ id: "b", type: "value", value: 1 }],
        },
        {
          id: "b",
          type: "repeat",
          initial: "other",
          until: { $expr: "true" },
          do: [{ id: "a", type: "value", value: 2 }],
        },
      ],
    };
    expect(
      stepDataAt(document, "a").map((item) => item.expression)
    ).toStrictEqual(["args.start"]);
    expect(
      stepDataAt(document, "b").map(({ expression, kind }) => [
        expression,
        kind,
      ])
    ).toStrictEqual([
      ["args.start", "string"],
      ["current", "number"],
    ]);
  });

  it("keeps an open connector shape when either turn supplies it", () => {
    const found = { $expr: "find" };
    const fixed = { token: "first" };
    const document = {
      steps: [
        { id: "find", type: "call", connection: "shop", action: "get" },
        {
          id: "pages",
          type: "repeat",
          initial: fixed,
          next: found,
          do: [],
          until: { $expr: "true" },
        },
        {
          id: "jobs",
          type: "repeat",
          initial: found,
          next: fixed,
          do: [],
          until: { $expr: "true" },
        },
      ],
    };
    const called = answer({
      type: "object",
      properties: { token: text },
      required: ["token"],
    });
    for (const id of ["pages", "jobs"]) {
      const current = dataOf(stepDataAt(document, id, true, called), "current");
      expect(current).toMatchObject({
        kind: "object",
        loose: true,
        maybe: false,
      });
      expect(givenType(current)).toStrictEqual({ kind: "json" });
    }
  });

  it("offers optional cursor paths when the next turn can change their shape", () => {
    expect(
      cursorReads({ job: { status: "new" } }, { job: null })
    ).toStrictEqual([
      ["current?.job", undefined, true],
      ["current?.job?.status", undefined, true],
      ["current", "object", true],
    ]);
    expect(cursorReads(1, "abc")).toStrictEqual([["current", undefined, true]]);
    expect(cursorReads(1, 2)).toStrictEqual([["current", "number", false]]);
    expect(
      cursorReads({ token: "first" }, { $expr: "page.next" })
    ).toStrictEqual([
      ["current?.token", undefined, true],
      ["current", undefined, true],
    ]);
  });

  it("offers each completed item's results to collect, then the typed list to later steps", () => {
    const extract = {
      id: "extract",
      type: "generate",
      returns: { kind: "object", fields: { total: { kind: "number" } } },
    };
    const loop = {
      id: "invoices",
      type: "forEach",
      items: { $expr: "args.rows" },
      if: { $expr: "true" },
      do: [
        extract,
        { id: "copy", type: "value", value: { $expr: "extract.total" } },
        {
          id: "notes",
          type: "forEach",
          items: { $expr: "item.notes" },
          do: [],
          collect: { $expr: "item" },
        },
      ],
      collect: {
        invoice: { $expr: "item.id" },
        total: { $expr: "copy" },
        notes: { $expr: "notes" },
      },
    };
    const notes = { kind: "array", item: { kind: "string" } };
    const document = {
      args: {
        kind: "object",
        fields: {
          rows: {
            kind: "array",
            item: { kind: "object", fields: { id: { kind: "string" }, notes } },
          },
        },
      },
      steps: [loop],
    };
    const reads = (inside: true | "collect") =>
      stepDataAt(document, loop.id, inside).map(({ expression }) => expression);
    const start = ["args.rows", "item.id", "item.notes", "item"];
    expect(reads(true)).toStrictEqual(start);
    expect(reads("collect")).toStrictEqual([
      ...start,
      "extract.total",
      "copy",
      "notes",
    ]);
    expect(stepDataAt(document, null).at(-1)).toMatchObject({
      expression: "invoices",
      maybe: true,
      type: {
        kind: "array",
        item: {
          kind: "object",
          fields: {
            invoice: { kind: "string" },
            total: { kind: "number" },
            notes,
          },
        },
      },
    });
    const whole = {
      ...document,
      steps: [{ ...loop, collect: { $expr: "extract" } }],
    };
    expect(stepDataAt(whole, null).at(-1)?.type).toStrictEqual({
      kind: "array",
      item: extract.returns,
    });
  });

  it("keeps the whole guarded result nullable and its required fields required", () => {
    const fields = {
      total: { kind: "number" },
      note: { kind: "string", optional: true },
    };
    const extract = {
      id: "extract",
      type: "generate",
      if: { $expr: "item > 0" },
      returns: { kind: "object", fields },
    };
    const document = {
      steps: [
        {
          id: "invoices",
          type: "forEach",
          items: { $expr: "[0, 1]" },
          do: [extract],
          collect: { $expr: "extract" },
        },
        {
          id: "later",
          type: "forEach",
          items: { $expr: "invoices" },
          do: [],
        },
        {
          id: "prepared",
          type: "value",
          if: { $expr: "true" },
          value: { total: 1, note: { $expr: "args.note" } },
        },
        { id: "copied", type: "value", value: { $expr: "prepared" } },
      ],
      args: { kind: "object", fields: { note: fields.note } },
    };
    const later = stepDataAt(document, "later", true);
    expect(dataOf(later, "item")?.type).toStrictEqual({
      ...extract.returns,
      nullable: true,
    });
    expect(dataOf(later, "item.total")?.expression).toBe("item?.total");
    const copied = dataOf(stepDataAt(document, null), "copied");
    expect(copied?.maybe).toBeTruthy();
    expect(copied?.type).toStrictEqual(extract.returns);
  });

  it("offers each detail its action says it answers, read past one that may be missing, then the whole", () => {
    expect(readsAt(draft(), "last", answer(order))).toStrictEqual([
      ["id", "find.id", "string", false],
      ["total", "find.total", "number", false],
      ["due date", 'find["due date"]', "string", true],
      ["buyer.email", "find.buyer?.email", "string", true],
      ["buyer.full name", 'find.buyer?.["full name"]', "string", true],
      ["lines", "find.lines", "array", false],
      ["note", "find.note", "string", true],
      ["extra", "find.extra", undefined, false],
      [undefined, "find", "object", false],
    ]);
  });

  it("offers the address of the draft a Soul began", () => {
    const asks = { connection: undefined, teammate: "ada", action: "draft" };

    expect(readsAt(draft(asks), "last")).toStrictEqual([
      ["id", "find.id", "string", false],
      ["url", "find.url", "string", false],
      [undefined, "find", "object", false],
    ]);
  });

  it("offers its whole result alone while what it answers isn't known, or says nothing", () => {
    const whole = [[undefined, "find", undefined, false]];

    expect(
      [undefined, answer(null), answer({}), answer({ type: "object" })].map(
        (called) => readsAt(draft(), "last", called)
      )
    ).toStrictEqual([whole, whole, whole, whole]);
  });

  it("reads one that a rule may skip past its absence, and shows what Grasp wrote plainly as the same", () => {
    const data = stepDataAt(
      draft({ if: { $expr: "true" } }),
      "last",
      false,
      answer(order)
    );

    expect(
      ["find?.id", "find.id", "find.buyer.email", "find.nobody"].map(
        (expression) => dataOf(data, expression)?.expression
      )
    ).toStrictEqual(["find?.id", "find?.id", "find?.buyer?.email", undefined]);
  });

  it("reads a loop's item of the list it answers, with what is inside each detail", () => {
    const names = readsAt(draft(), "inner", answer(order)).flatMap(
      ([name, expression]) =>
        String(expression).startsWith("item") ? [[name, expression]] : []
    );

    expect(names).toStrictEqual([
      ["sku", "item.sku"],
      ["price", "item.price"],
      ["price.net", "item.price.net"],
      [undefined, "item"],
    ]);
  });

  it("offers of a read kept as a file nothing the file took, and still its whole", () => {
    const file = {
      type: "object",
      properties: { name: text, content: text, encoding: text },
      required: ["name", "content", "encoding"],
    };

    expect(
      readsAt(draft({ into: "docs" }), "last", answer(file)).map(
        ([, expression]) => expression
      )
    ).toStrictEqual(["find.name", "find"]);
  });

  it("never says a workflow gives back exactly what an app's details or lists may hold more of", () => {
    const data = stepDataAt(draft(), "last", false, answer(order));

    expect(
      ["find", "find.lines", "find.total", "find.note"].map((expression) =>
        givenType(dataOf(data, expression))
      )
    ).toStrictEqual([
      { kind: "json" },
      { kind: "array", item: { kind: "json" } },
      { kind: "number" },
      { kind: "string", nullable: true },
    ]);
  });

  it("carries looseness through Prepare data steps that copy an app's answer or list", () => {
    const source = JSON.stringify({
      steps: [
        { id: "find", type: "call", connection: "shop", action: "get" },
        { id: "copied", type: "value", value: { $expr: "find" } },
        { id: "copiedAgain", type: "value", value: { $expr: "copied" } },
        { id: "copiedLines", type: "value", value: { $expr: "find.lines" } },
        {
          id: "eachCopied",
          type: "forEach",
          items: { $expr: "copiedLines" },
          do: [{ id: "innerCopied", type: "wait", for: "1 day" }],
        },
        {
          id: "wrapped",
          type: "value",
          value: {
            order: { $expr: "find" },
            lines: { $expr: "find.lines" },
            total: { $expr: "find.total" },
          },
        },
        { id: "last", type: "wait", for: "1 day" },
      ],
    });
    const data = stepDataAt(source, null, false, answer(order));
    const inner = stepDataAt(source, "innerCopied", false, answer(order));

    expect({
      atEnd: [
        "copied",
        "copiedAgain",
        "copiedLines",
        "wrapped.order",
        "wrapped.lines",
        "wrapped.total",
      ].map((expression) => givenType(dataOf(data, expression))),
      loopItem: givenType(dataOf(inner, "item")),
    }).toStrictEqual({
      atEnd: [
        { kind: "json" },
        { kind: "json" },
        { kind: "array", item: { kind: "json" } },
        { kind: "json" },
        { kind: "array", item: { kind: "json" } },
        { kind: "number" },
      ],
      loopItem: { kind: "json" },
    });
  });
});
