import { describe, expect, it } from "vite-plus/test";

import { syncContentResultSchemaOf } from "./brain-content.ts";
import { fitContents } from "./brain-item.ts";
import { maxContentBytes } from "./content.ts";

const id = "message";
const content = { type: "text", text: "Review" };
const about = {
  at: "2026-12-01T10:00:00Z",
  title: "Review",
  thread: "thread",
  sent: null,
  from: "buyer@example.test",
  to: ["sales@example.test"],
  automated: false,
};
const answer = (entry: unknown) =>
  syncContentResultSchemaOf([id]).safeParse({
    resultType: "complete",
    contents: [entry],
  }).success;

describe("mail and event content answers", () => {
  it("takes only bounded mail and event facts with text", () => {
    expect(answer({ id, content, about })).toBeTruthy();
    for (const invalid of [
      { ...about, extra: true },
      { ...about, pending: true },
      { ...about, at: "today" },
      { ...about, to: Array.from({ length: 51 }, () => "a@example.test") },
      { ...about, to: ["A@example.test"] },
      { ...about, thread: "x".repeat(1025) },
    ]) {
      expect(answer({ id, content, about: invalid })).toBeFalsy();
    }
    expect(answer({ id, content: null, about })).toBeFalsy();
    expect(
      answer({
        id,
        content: { type: "file", contentType: "text/plain", base64: "YQ==" },
        about,
      })
    ).toBeFalsy();
  });

  it("charges facts to the same byte budget in the isolate and at connect", () => {
    const entry = { id, content, about };
    const bytes = new TextEncoder().encode(JSON.stringify(content)).length;
    expect(fitContents([id], [entry], bytes)).toStrictEqual([
      { id, content: null },
    ]);
    expect(fitContents([id], [entry], maxContentBytes)).toStrictEqual([entry]);
    const full = { type: "text", text: "x".repeat(maxContentBytes - 50) };
    expect(answer({ id, content: full })).toBeTruthy();
    expect(answer({ id, content: full, about })).toBeFalsy();
  });
});
