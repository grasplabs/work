import { describe, it, expect } from "vite-plus/test";

import { teammateInputs } from "../src/teammates.ts";

const valid = (...files: { name: string; bytes: Uint8Array }[]) =>
  teammateInputs.assign.shape.files.safeParse(files).success;

describe("Assignment documents", () => {
  it("counts the aggregate bytes of supported references before extraction", () => {
    const bytes = new Uint8Array(10 * 1024 * 1024 + 1);
    const exact = { name: "Terms.pdf", bytes: bytes.subarray(1) };
    const tiny = { name: "Terms.md", bytes: bytes.subarray(0, 1) };
    expect({
      exact: valid(exact),
      oversized: valid({ ...exact, bytes }),
      aggregate: valid(exact, tiny),
      unsupported: valid({ ...tiny, name: "Terms.doc" }),
      many: valid(tiny, tiny, tiny, tiny, tiny, tiny),
      types: ["md", "csv", "pdf", "docx", "txt"].map((ext) =>
        valid({ ...tiny, name: `Terms.${ext}` })
      ),
    }).toStrictEqual({
      exact: true,
      oversized: false,
      aggregate: false,
      unsupported: false,
      many: false,
      types: [true, true, true, true, true],
    });
  });
});
