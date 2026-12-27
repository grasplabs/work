import { describe, it, expect } from "vite-plus/test";

import { teammateInputs, teammateText } from "../src/teammates.ts";
import { stripIgnorables } from "../src/visible-text.ts";
import { tagged } from "./tagged-text.ts";

describe("Teammate text", () => {
  it("keeps joiners and selectors only in standard emoji and removes even flag tags", () => {
    const emoji = "👩🏽\u200D💻 ❤\uFE0F 1\uFE0F\u20E3";
    const hidden = "\u200B\u200C\u200D\uFE0F\u202E\u034F\u{E0101}\u3164";
    const flag = `🏴${tagged("gbsct")}\u{E007F}`;
    const text = `A${hidden}da ${emoji} ${flag}${tagged("hidden")}`;
    expect(teammateText(60).parse(text)).toBe(`Ada ${emoji} 🏴`);
    expect(teammateText(60).safeParse(hidden).success).toBeFalsy();
    expect(stripIgnorables(text, "plain")).toBe("Ada 👩🏽💻 ❤ 1\u20E3 🏴");
  });
});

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
