import { describe, expect, test } from "vite-plus/test";

import { schemaManifest } from "../src/app/host.ts";
import { defineSchema } from "../src/app/schema/define-schema.ts";
import { defineTable } from "../src/app/schema/define-table.ts";
import { readSchemaAnswers } from "../src/app/schema/schema-answer.ts";
import { v } from "../src/common/values.ts";

// An App's answers, as `defineApp({ answers })` and a manifest read back check
// them: pure, so unit tests; the store giving the value to the records
// that don't fit is tested through the store
// (apps/core/test/schema-changes.test.ts).

const schema = schemaManifest(
  defineSchema({
    notes: defineTable({ title: v.string(), size: v.number() }).access({
      read: "owner",
      write: "owner",
    }),
  })
);

/** Refuses with `message`, as `app` does. */
const refuse = (message: string): never => {
  throw new Error(message);
};

/** Whether an App's answers may hold `value`. */
const accepts = (value: unknown): boolean => {
  try {
    readSchemaAnswers(
      [{ table: "notes", field: "size", value }],
      schema,
      refuse
    );
    return true;
  } catch {
    return false;
  }
};

describe("an App's answers", () => {
  test("each give a field of the schema a JSON value, once", () => {
    expect(
      readSchemaAnswers(
        [{ table: "notes", field: "size", value: 0 }],
        schema,
        refuse
      )
    ).toStrictEqual([{ table: "notes", field: "size", value: 0 }]);
    for (const [answers, message] of [
      [{}, /a list/u],
      [[{ table: "tags", field: "size", value: 1 }], /table/u],
      [[{ table: "notes", field: "colour", value: 1 }], /colour/u],
      [[{ table: "notes", field: "size", value: 1, kind: "map" }], /value \}/u],
      [[{ table: "notes", field: "size" }], /value \}/u],
      [[{ table: "notes", field: "size", value: Number.NaN }], /JSON/u],
      [
        [
          { table: "notes", field: "size", value: 1 },
          { table: "notes", field: "size", value: 2 },
        ],
        /Two/u,
      ],
    ] as const) {
      expect(() => readSchemaAnswers(answers, schema, refuse)).toThrow(message);
    }
  });

  test("nest no deeper than a record's field may", () => {
    const nested = (depth: number): unknown =>
      depth === 0 ? 1 : [nested(depth - 1)];
    for (let depth = 1; depth <= 70; depth += 1) {
      expect({ depth, accepted: accepts(nested(depth)) }).toStrictEqual({
        depth,
        accepted:
          v.json()["~standard"].validate(nested(depth)).issues === undefined,
      });
    }
  });
});
