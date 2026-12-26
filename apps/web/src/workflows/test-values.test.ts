import { sampleRunFileId } from "@grasp-os/shared/run-files";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import { filledIn } from "./test-values.ts";

// What a simulated call would have been given, as far as the draft's own
// expressions only pass a sample on or put it in words.

const unknown = "Worked out as it runs";

const scope = {
  args: { invoice: { id: sampleRunFileId }, tags: ["paid"] },
  details: { number: "INV-1", total: 825, note: null },
};

const read = (expression: string): unknown =>
  filledIn({ $expr: expression }, scope, unknown);

describe("what a simulated call would have been given", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("fills in the input and samples, inside lists and fields, and names the sample file", () => {
    expect(
      filledIn(
        {
          subject: { $expr: '"To pay: " + details.number' },
          to: [{ address: "books@example.com" }],
          attachments: [{ file: { $expr: "args.invoice.id" } }],
        },
        scope,
        unknown
      )
    ).toStrictEqual({
      subject: "To pay: INV-1",
      to: [{ address: "books@example.com" }],
      attachments: [{ file: "sample.txt" }],
    });
  });

  it("puts values in words as a run would, and takes the other for a missing one", () => {
    expect([
      // oxlint-disable-next-line no-template-curly-in-string -- an expression of the draft's
      read("`${details.number}: ${details.total}`"),
      read("details?.total"),
      read('details.note ?? "none"'),
      read("args.tags[0]"),
    ]).toStrictEqual(["INV-1: 825", 825, "none", "paid"]);
  });

  it("guesses nothing it can't read: a sum, a call, a missing field or a step with no sample", () => {
    expect(
      [
        "details.total + 1",
        "details.number.toUpperCase()",
        "details.gone",
        "other.total",
        '"Owes " + details.note',
      ].map(read)
    ).toStrictEqual([unknown, unknown, unknown, unknown, unknown]);
  });
});
