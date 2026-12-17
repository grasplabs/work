import { rewriteResultSchema } from "@grasp-os/shared/home-preferences";
import { describe, expect, it } from "vite-plus/test";

import { protectedParts } from "../src/home-mail-facts.ts";

describe("the facts a rewrite must preserve", () => {
  it.each([
    ["Pay at acme.com/pay.", "Pay at acme.com/refund."],
    ["See https://acme.test/pay?a=b", "See https://other.test/pay?a=b"],
    ["[Pay](https://acme.test/pay)", "[Pay](https://acme.test/refund)"],
    ["Email ann+work@acme.test", "Email bob+work@acme.test"],
    ["Meet Tuesday", "Meet Thursday"],
    ["In March", "In May"],
    ["Op dinsdag", "Op vrijdag"],
    ["En décembre", "En janvier"],
    ["Invoice 10-12", "Invoice 10-13"],
  ])("rejects changing %j to %j", (before, after) => {
    expect(protectedParts(after)).not.toBe(protectedParts(before));
  });

  it.each([
    ["Invoice 456, ref 456", "Invoice 456"],
    ["From 10-12", "10–12"],
    ["From 10–12", "10—12"],
    ["See acme.com/pay.", "Visit acme.com/pay"],
  ])("allows shortening %j to %j", (before, after) => {
    expect(protectedParts(after)).toBe(protectedParts(before));
  });
});

describe("plain text from a rewrite", () => {
  it("keeps emoji, tabs and line breaks", () => {
    const replacement = "Hello 👩‍💻\n\tThanks!";
    expect(rewriteResultSchema.parse({ replacement })).toStrictEqual({
      replacement,
    });
  });

  it.each([
    "\0",
    "\r",
    "\u000B",
    "\u007F",
    "\u0085",
    "\u061C",
    "\u200E",
    "\u200F",
    "\u202A",
    "\u202E",
    "\u2066",
    "\u2069",
  ])("rejects control %j even at the edge", (control) => {
    expect(
      rewriteResultSchema.safeParse({ replacement: `Hello${control}` }).success
    ).toBeFalsy();
  });
});
