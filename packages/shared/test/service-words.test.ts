import { describe, expect, it } from "vite-plus/test";

import { serviceOutputMaxUnits, serviceWordsOf } from "../src/service-words.ts";

/** What core sends a page of `reply`: its cut words, as a JSON string. */
const sent = (reply: string): string =>
  JSON.stringify(serviceWordsOf(reply) ?? "");

// What a service says when its tool fails can run to megabytes; what core
// passes on of it, and what a page reads, is the cut, at most
// `serviceOutputMaxUnits` once written as JSON, however it is made up.
describe("what a service said, as core passes it on", () => {
  it("is never longer than a page reads, for a reply of megabytes of any kind", () => {
    const megabytes = 4 * 1024 * 1024;
    const replies = [
      JSON.stringify(`Bad team: ${"x".repeat(megabytes)}`),
      // Each unit escaped as \uXXXX: the longest JSON a unit can make.
      JSON.stringify("\u0001".repeat(megabytes)),
      // One letter with marks enough on it to be a flood as one character.
      `Bad team: a${"́".repeat(megabytes)}`,
      // Astral characters: never split in two.
      "😀".repeat(megabytes),
    ];

    expect(
      replies.map((reply) => sent(reply).length <= serviceOutputMaxUnits)
    ).toStrictEqual([true, true, true, true]);
  });

  it("is cut before a character that would run on past the limit, never inside one", () => {
    expect([
      serviceWordsOf(`Bad team: a${"́".repeat(10_000)}`),
      serviceWordsOf("😀".repeat(900))?.endsWith("😀…"),
    ]).toStrictEqual(["Bad team: …", true]);
  });

  it("is nothing when what would be shown is only blanks", () => {
    expect([
      serviceWordsOf(JSON.stringify("   ")),
      serviceWordsOf(" ".repeat(1024 * 1024)),
    ]).toStrictEqual([undefined, undefined]);
  });
});
