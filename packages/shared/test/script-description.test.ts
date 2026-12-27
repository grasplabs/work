import { describe, expect, it } from "vite-plus/test";

import {
  chatCodeDescriptionMax,
  scriptDescription,
} from "../src/chat-tools.ts";

// What the chat shows of a code step (chat-tools.ts `scriptDescription`): the
// first comment line of its script, which the model writes. Starts from
// the ways it can mislead: words hidden or turned by characters nobody
// sees, a label past what a line holds, pi's own options read as one.

describe("a code step's label", () => {
  it("is the script's first comment line, after pi's options line", () => {
    expect([
      scriptDescription("// Counting this month's invoices\nreturn 1;"),
      scriptDescription(
        '// @options: {"max_output_tokens": 100}\n// Counting\nreturn 1;'
      ),
      scriptDescription("return 1;"),
    ]).toStrictEqual(["Counting this month's invoices", "Counting", ""]);
  });

  it("drops what nobody sees: a turned direction, a zero-width space, a control character", () => {
    expect(scriptDescription("// Sending‮ the​ invoice\u0007\nreturn 1;")).toBe(
      "Sending the invoice"
    );
  });

  it("is cut between characters past what a label may hold", () => {
    const label = scriptDescription(`// ${"😀".repeat(150)}\nreturn 1;`);
    expect(label).toBe("😀".repeat(chatCodeDescriptionMax));
  });
});
