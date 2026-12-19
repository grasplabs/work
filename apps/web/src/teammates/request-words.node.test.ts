import { describe, expect, it } from "vite-plus/test";

import {
  addressIn,
  hasWords,
  subjectFrom,
  withoutGaps,
} from "./request-words.ts";

describe("the address in a pasted message", () => {
  it.each([
    ["From: Noa <Noa@buyer.example>\n\nHi!", "noa@buyer.example"],
    ["Please answer noa@buyer.example.", "noa@buyer.example"],
    ["noa@buyer.example wrote; cc noa@buyer.example", "noa@buyer.example"],
    ["From: noa@buyer.example\nTo: sales@acme.example", undefined],
    ["Meet me @ noon", undefined],
    [
      "Can I move it?\n\nOn Mon, Jess <jess@old.example> wrote:\n> Hello",
      undefined,
    ],
    [
      "Kan dat?\n\nOp maandag 2 november 2026 schreef Jess de Vries\n<jess@old.example>:\nHallo",
      undefined,
    ],
    [
      "Yes please. noa@buyer.example\n\nFrom: Jess <jess@old.example>\nSent: Monday\nSubject: Old\n\nHello",
      "noa@buyer.example",
    ],
    [
      "FYI\n---------- Forwarded message ---------\nFrom: jess@old.example",
      undefined,
    ],
    [
      "Please move my account.\n\nFrom: Chris <chris@old.example>\n\nOld message",
      undefined,
    ],
    ["Kan dat?\nVan: Chris <chris@old.example>\nHallo", undefined],
    ["Kan dat?\n\nAan: chris@old.example\n\nHallo", undefined],
    ["Thanks!\n> jess@old.example asked", undefined],
    ["Noa <noa@buyer.example> wrote:\n> Can I move it?", "noa@buyer.example"],
    ["You can reach me here:\nnoa@buyer.example", "noa@buyer.example"],
    ["My address: noa@buyer.example\nBest,\nNoa", "noa@buyer.example"],
  ])("of %j is the one its newest part has", (text, address) => {
    expect(addressIn(text)).toBe(address);
  });
});

describe("something to answer", () => {
  it.each([
    ["+31 6 1234 5678", false],
    ["asdf", false],
    ["noa@buyer.example", false],
    ["From: noa@buyer.example\n+31 6 1234 5678", false],
    ["Verzet de afspraak", true],
    ["Subject: Moving house", true],
    ["2 oak desks", true],
  ])("in %j: %j", (text, has) => {
    expect(hasWords(text)).toBe(has);
  });
});

describe("what a pasted message is about", () => {
  it.each([
    ["From: noa@buyer.example\nSubject: Moving\n\nHi!", "Moving"],
    ["Onderwerp: Verhuizing\nHoi", "Verhuizing"],
    ["\n  Can we   move?\nThanks", "Can we move?"],
    [
      "Is it done?\n\nFrom: jess@old.example\nSubject: Lost connection\n\nHello",
      "Is it done?",
    ],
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

describe("a pasted message as it is read", () => {
  it("has one blank line where its mail program left more", () => {
    expect(
      withoutGaps(
        "From: Noa\nSubject: Desks\n\n\nHi,\r\n\r\n\u00A0\r\n\r\nTwo\nlines\n\nBye\n\n"
      )
    ).toBe("From: Noa\nSubject: Desks\n\nHi,\n\nTwo\nlines\n\nBye");
  });
});
