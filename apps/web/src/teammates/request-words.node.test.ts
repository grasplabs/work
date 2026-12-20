import { describe, expect, it } from "vite-plus/test";

import {
  hasWords,
  isFrom,
  senderOf,
  subjectFrom,
  withoutGaps,
} from "./request-words.ts";

describe("whom a pasted message is from", () => {
  it.each([
    ["From: Noa <Noa@buyer.example>\n\nHi!", "noa@buyer.example"],
    ["\nVan: noa@buyer.example\nAan: sales@acme.example", "noa@buyer.example"],
    ["*From:* Noa <noa@buyer.example>", "noa@buyer.example"],
    ["**Van**: noa@buyer.example", "noa@buyer.example"],
    ["Van: Eva Jansen <eva_jansen@buyer.example>", "eva_jansen@buyer.example"],
    ["Van: eva_jansen@buyer.example", "eva_jansen@buyer.example"],
    ["*Van: Eva Jansen <eva_jansen@buyer.example>*", null],
    ["From: _eva@buyer.example", "_eva@buyer.example"],
    ['From: "Jansen, Eva" <eva@buyer.example>', "eva@buyer.example"],
    ["From:_eva@buyer.example", null],
    ["_From: eva@buyer.example_", null],
    ["From: Noa <noa@buyer.example> for jo@buyer.example\nHi!", null],
    ["From: noa@buyer.example, jo@buyer.example", null],
    ["From: noa@buyer.example <jo@buyer.example>", null],
    ["From: Noa", null],
    ["From:\nChris <chris@old.example>\n\nHi!", null],
    ["Subject: Moving\nFrom: noa@buyer.example", null],
    ["Subject:\nMoving\n\nFrom:\nnoa@buyer.example", null],
    ["To: noa@buyer.example\n\nHi!", undefined],
    ["Please answer noa@buyer.example.", undefined],
    ["Please move it.\n\nFrom: Chris <chris@old.example>\nHi", undefined],
    ["Please move it.\n\nFrom:\nChris <chris@old.example>\nHi", undefined],
    ["Can I?\n\nOn Mon, Jess <jess@old.example> wrote:\n> Hi", undefined],
  ])(
    "is in %j only what its first line says, null where the head names someone it can't read",
    (text, address) => {
      const sender = senderOf(text);

      expect(sender && (sender.address ?? null)).toBe(address);
    }
  );

  it.each([
    ["From: Noa <noa@buyer.example>", "Noa@buyer.example ", true],
    ['From: "jo@buyer.example" <noa@buyer.example>', "jo@buyer.example", false],
    ["From:\nJo <jo@buyer.example>", "jo@buyer.example", true],
    ["From:\nJo <jo_jo@buyer.example>", "jo@buyer.example", false],
    ["From: Jo", "jo@buyer.example", false],
  ])("in %j can be %j: %j", (text, to, can) => {
    const sender = senderOf(text);

    expect(sender && isFrom(sender, to)).toBe(can);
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
    ["From:\nNoa\nSubject:\nMoving\n\nHi!", "Moving"],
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
