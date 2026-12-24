import { describe, expect, it } from "vite-plus/test";

import { queryRequestSchema, readRequestSchema } from "../src/store-queries.ts";
import { searchTerms } from "../src/store-reads.ts";

// The host's schema of a read: the store checks every descriptor App code
// built with it, so it must refuse what is malformed or oversized without
// being overrun by it. Pure parsing, so unit tests.

const query = (changes: Record<string, unknown> = {}) => ({
  descriptorVersion: 1,
  table: "notes",
  index: "by_author_rank",
  range: [],
  filter: null,
  order: "asc",
  terminal: { kind: "collect" },
  ...changes,
});

const accepts = (value: unknown): boolean =>
  queryRequestSchema.safeParse(value).success;

/** A filter `depth` levels of `not` deep. */
const deepFilter = (depth: number): unknown => {
  let node: unknown = { field: "title", op: "eq", value: "a" };
  for (let level = 0; level < depth; level += 1) {
    node = { not: node };
  }
  return node;
};

/** A condition binding one value. */
const leaf = (index: number) => ({
  field: "title",
  op: "neq",
  value: `v${index}`,
});

/** An equality bound on `field`. */
const eq = (field: string) => ({ field, op: "eq", value: "a" });

const conditions = (count: number) =>
  Array.from({ length: count }, (_, index) => leaf(index));

describe("a query descriptor", () => {
  it("is accepted when well formed", () => {
    expect(
      accepts(
        query({
          range: [
            { field: "author", op: "eq", value: "p1" },
            { field: "rank", op: "gte", value: 1 },
            { field: "rank", op: "lt", value: 5 },
          ],
          filter: {
            and: [
              { field: "title", op: "neq", value: "a" },
              { not: { field: "rank", op: "in", values: [1, null] } },
              { field: "rank", op: "exists", value: false },
            ],
          },
          terminal: {
            kind: "paginate",
            pageSize: 20,
            cursor: null,
            endCursor: null,
          },
        })
      )
    ).toBeTruthy();
  });

  it("refuses unknown keys and versions, anywhere", () => {
    expect(accepts(query({ sql: "SELECT 1" }))).toBeFalsy();
    expect(accepts(query({ descriptorVersion: 2 }))).toBeFalsy();
    expect(
      accepts(
        query({ filter: { field: "title", op: "eq", value: "a", raw: 1 } })
      )
    ).toBeFalsy();
    expect(
      accepts(
        query({
          range: [{ field: "author", op: "eq", value: "a", tableId: "t" }],
        })
      )
    ).toBeFalsy();
    expect(
      accepts(query({ terminal: { kind: "take", count: 1, all: true } }))
    ).toBeFalsy();
  });

  it("refuses names that aren't identifiers", () => {
    expect(accepts(query({ table: "notes; DROP TABLE x" }))).toBeFalsy();
    expect(
      accepts(query({ filter: { field: "a')--", op: "eq", value: 1 } }))
    ).toBeFalsy();
    expect(accepts(query({ index: "_hidden" }))).toBeFalsy();
  });

  it("refuses a range that isn't shaped as an index range", () => {
    for (const range of [
      [{ field: "rank", op: "lt", value: 5 }, eq("author")],
      [eq("author"), eq("author")],
      [
        { field: "rank", op: "lt", value: 5 },
        { field: "rank", op: "gt", value: 1 },
      ],
      [
        { field: "rank", op: "gt", value: 1 },
        { field: "rank", op: "gte", value: 2 },
      ],
      [
        { field: "rank", op: "gt", value: 1 },
        { field: "other", op: "lt", value: 2 },
      ],
      [eq("author"), { field: "author", op: "gt", value: "b" }],
      Array.from({ length: 18 }, (_, index) => eq(`f${index}`)),
    ]) {
      expect(accepts(query({ range }))).toBeFalsy();
    }
    expect(
      accepts(
        query({
          range: Array.from({ length: 16 }, (_, index) => eq(`f${index}`)),
        })
      )
    ).toBeTruthy();
  });

  it("refuses empty filter parts, and takes long lists and texts", () => {
    // An `in` binds its list as one value, and a text is one value: their
    // length costs a read nothing its scan bound doesn't count.
    expect(
      accepts(
        query({
          filter: {
            field: "rank",
            op: "in",
            values: Array.from({ length: 1000 }, (_, index) => index),
          },
        })
      )
    ).toBeTruthy();
    expect(
      accepts(
        query({ filter: { field: "title", op: "eq", value: "x".repeat(5000) } })
      )
    ).toBeTruthy();
    expect(accepts(query({ filter: { and: [] } }))).toBeFalsy();
    expect(accepts(query({ filter: { or: [] } }))).toBeFalsy();
    expect(
      accepts(query({ filter: { field: "rank", op: "gt", value: Number.NaN } }))
    ).toBeFalsy();
  });

  it("refuses a deep filter before reading it recursively", () => {
    expect(accepts(query({ filter: deepFilter(8) }))).toBeTruthy();
    expect(accepts(query({ filter: deepFilter(9) }))).toBeFalsy();
    // Deep enough to overflow a recursive reading: refused, never thrown.
    expect(() =>
      queryRequestSchema.safeParse(query({ filter: deepFilter(100_000) }))
    ).not.toThrow();
    expect(accepts(query({ filter: deepFilter(100_000) }))).toBeFalsy();
  });

  it("refuses a wide filter before visiting its members", () => {
    const condition = { field: "title", op: "eq", value: "a" };
    let read = 0;
    const wide = new Proxy(
      Array.from({ length: 1000 }, () => condition),
      {
        get: (members, key, receiver): unknown => {
          read += Number(typeof key === "string" && /^\d+$/u.test(key));
          return Reflect.get(members, key, receiver);
        },
      }
    );
    expect(accepts(query({ filter: { or: wide } }))).toBeFalsy();
    // Refused from its list's length, no member read.
    expect(read).toBe(0);
    expect(
      accepts(
        query({ filter: { or: Array.from({ length: 63 }, () => condition) } })
      )
    ).toBeTruthy();
    expect(
      accepts(
        query({ filter: { or: Array.from({ length: 64 }, () => condition) } })
      )
    ).toBeFalsy();
  });

  it("refuses a long range before reading its bounds", () => {
    const long = Array.from({ length: 1_000_000 }, () => "not a bound");
    const result = queryRequestSchema.safeParse(query({ range: long }));
    expect(result.error?.issues.map(({ message }) => message)).toStrictEqual([
      "An index range holds at most 17 bounds",
    ]);
  });

  it("binds at most 64 values across its range and filter, an `in` counting once", () => {
    const range = [
      ...Array.from({ length: 15 }, (_, index) => eq(`f${index}`)),
      { field: "f15", op: "gt", value: 1 },
      { field: "f15", op: "lt", value: 9 },
    ];
    const longIn = {
      field: "rank",
      op: "in",
      values: [...Array.from({ length: 99 }, (_, index) => index), null],
    };
    // 17 range values, 46 conditions and one `in`: 64.
    expect(
      accepts(query({ range, filter: { and: [...conditions(46), longIn] } }))
    ).toBeTruthy();
    expect(
      accepts(query({ range, filter: { and: [...conditions(47), longIn] } }))
    ).toBeFalsy();
    // Null binds nothing, and neither does `exists`.
    expect(
      accepts(
        query({
          range,
          filter: {
            and: [
              ...conditions(47),
              { field: "rank", op: "eq", value: null },
              { field: "rank", op: "exists", value: true },
            ],
          },
        })
      )
    ).toBeTruthy();
  });

  it("refuses terminals out of bounds", () => {
    for (const terminal of [
      { kind: "take", count: 10_001 },
      { kind: "take", count: -1 },
      { kind: "paginate", pageSize: 0, cursor: null, endCursor: null },
      { kind: "paginate", pageSize: 10_001, cursor: null, endCursor: null },
      { kind: "paginate", pageSize: 10, cursor: "", endCursor: null },
      {
        kind: "paginate",
        pageSize: 10,
        cursor: "c".repeat(4097),
        endCursor: null,
      },
      { kind: "paginate", pageSize: 10, cursor: null, endCursor: "" },
      { kind: "paginate", pageSize: 10, cursor: null },
      { kind: "aggregate", operation: "count", field: "rank" },
      { kind: "aggregate", operation: "avg", field: "rank" },
      { kind: "all" },
    ]) {
      expect(accepts(query({ terminal }))).toBeFalsy();
    }
  });
});

describe("a read request", () => {
  it("is a record by ID or a query, nothing else", () => {
    expect(
      readRequestSchema.safeParse({
        kind: "get",
        table: "notes",
        id: "r1",
      }).success
    ).toBeTruthy();
    expect(
      readRequestSchema.safeParse({ kind: "query", query: query() }).success
    ).toBeTruthy();
    expect(
      readRequestSchema.safeParse({
        kind: "get",
        table: "notes",
        id: "r1",
        // A read asserts nothing of the record.
        expectedRevision: 1,
      }).success
    ).toBeFalsy();
    expect(
      readRequestSchema.safeParse({ kind: "sql", text: "SELECT 1" }).success
    ).toBeFalsy();
  });
});

describe("a search's words", () => {
  it("are the tokens the full-text index reads: letters, numbers, private-use characters and the accents it drops", () => {
    expect({
      // Split at punctuation, so an invoice number is three words.
      invoice: searchTerms("INV-2024-001"),
      // An accent as a combining mark stays within its word, as unicode61
      // keeps it before dropping it; a spacing mark (Mc) splits.
      accent: searchTerms("cafe\u0301s"),
      mark: searchTerms("\u0915\u093F\u0924\u093E\u092C"),
      // Private-use characters are word characters.
      privateUse: searchTerms("\uE000x y"),
      // Letters of any script, and numbers.
      scripts: searchTerms("日本 Ünïcode ٣"),
      // Nothing to look for.
      none: searchTerms(" -- \u0301 "),
    }).toStrictEqual({
      invoice: ["INV", "2024", "001"],
      accent: ["cafe\u0301s"],
      mark: ["\u0915", "\u0924", "\u092C"],
      privateUse: ["\uE000x", "y"],
      scripts: ["日本", "Ünïcode", "٣"],
      none: [],
    });
  });
});
