import { describe, expect, it } from "vite-plus/test";

import { addressIn, subjectFrom } from "./request-words.ts";

describe("the address in a pasted message", () => {
  it.each([
    ["From: Noa <Noa@buyer.example>\n\nHi!", "noa@buyer.example"],
    ["Please answer noa@buyer.example.", "noa@buyer.example"],
    ["noa@buyer.example wrote; cc noa@buyer.example", "noa@buyer.example"],
    ["From: noa@buyer.example\nTo: sales@acme.example", undefined],
    ["Meet me @ noon", undefined],
  ])("of %j is the one that stands in it", (text, address) => {
    expect(addressIn(text)).toBe(address);
  });
});

describe("what a pasted message is about", () => {
  it.each([
    ["From: noa@buyer.example\nSubject: Moving\n\nHi!", "Moving"],
    ["Onderwerp: Verhuizing\nHoi", "Verhuizing"],
    ["\n  Can we   move?\nThanks", "Can we move?"],
    ["", ""],
  ])("is in %j its subject line, else its first words", (text, subject) => {
    expect(subjectFrom(text)).toBe(subject);
  });

  it("stays one short line, cut between words", () => {
    const subject = subjectFrom("move our subscription ".repeat(10));

    expect(subject).toMatch(/^(?:move our subscription )+.*\w…$/u);
    expect(subject.length).toBeLessThanOrEqual(81);
  });
});
