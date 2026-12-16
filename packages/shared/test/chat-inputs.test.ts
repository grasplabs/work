import { describe, it, expect } from "vite-plus/test";

import { chatSecretInputSchema, chatAskSchema } from "../src/chat.ts";

const request = {
  target: "example",
  label: "Sign in",
  reason: "Read orders",
  fields: [{ name: "key", label: "API key", secret: true }],
};

describe("declarative chat cards", () => {
  it.each([
    ["javascript", "alert(1)"].join(":"),
    "http://example.org",
    "https://user:password@example.org",
    "https://@example.org",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.22.0.1",
    "https://[::1]",
    "https://0x7f000001",
  ])("refuses unsafe help address %s", (helpUrl) => {
    expect(
      chatSecretInputSchema.safeParse({ ...request, helpUrl }).success
    ).toBeFalsy();
  });

  it("checks number ranges, select values and visible labels", () => {
    const base = { id: "test", label: "Choose" };
    for (const question of [
      { ...base, kind: "number", min: 10, max: 1 },
      { ...base, kind: "text", placeholder: "Bad\u202E" },
      { ...base, kind: "select", options: [{ label: "One", value: "1\n" }] },
      { ...base, kind: "boolean", description: "Hidden\u200B" },
    ]) {
      expect(
        chatAskSchema.safeParse({ questions: [question] }).success
      ).toBeFalsy();
    }
  });
});
