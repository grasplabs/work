import { describe, expect, test } from "vite-plus/test";

import { runValueCases } from "./value-cases.ts";

// The conformance cases of `v` (value-cases.ts) in a real Chromium, where
// a page checks what a person types before the host checks it again: each
// must give what it gives in workerd (values.test.ts).
describe("values in a browser", () => {
  test.each(runValueCases())("$name", ({ actual, expected }) => {
    expect(JSON.parse(actual)).toStrictEqual(JSON.parse(expected));
  });
});
