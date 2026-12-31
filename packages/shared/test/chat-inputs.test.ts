import { describe, it, expect } from "vite-plus/test";

import { chatSecretInputSchema, chatAskSchema } from "../src/chat-asks.ts";

const request = {
  target: "example",
  label: "Sign in",
  reason: "Read orders",
  fields: [{ name: "key", label: "API key", secret: true }],
};

const accepts = (length: number) =>
  chatAskSchema.safeParse({
    questions: [
      {
        kind: "select",
        id: "region",
        label: "Region",
        options: Array.from({ length }, (_, i) => ({
          label: String(i),
          value: String(i),
        })),
      },
    ],
  }).success;

describe("declarative chat cards", () => {
  it.each([
    ["javascript", "alert(1)"].join(":"),
    "http://example.org",
    "https://user:password@example.org",
    "https://@example.org",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.22.0.1",
    "https://[::1]/",
    "https://metadata.goog.",
    "https://169.254.169.254/",
    "https://localhost..",
    "https://7f000001.nip.io.",
    "https://169-254-169-254.example.org",
    "https://10.0.0.1.example.org",
    "https://0x7f000001",
  ])("refuses unsafe help address %s", (helpUrl) => {
    expect(
      chatSecretInputSchema.safeParse({ ...request, helpUrl }).success
    ).toBeFalsy();
  });

  it("accepts at most twenty distinct select options", () => {
    expect([accepts(20), accepts(21)]).toStrictEqual([true, false]);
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
