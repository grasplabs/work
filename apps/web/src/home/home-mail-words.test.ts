// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import { firstLines, receiptWords, whoGets } from "./home-mail-words.ts";

describe(whoGets, () => {
  const lena = { name: "Lena de Vries", address: "lena@client.test" };

  it.each([
    {
      to: "who wrote, whatever the capitals",
      people: { to: ["Lena@Client.test"], cc: [], bcc: [] },
      says: "Lena de Vries",
    },
    {
      to: "the address they asked for an answer at (Reply-To)",
      people: { to: ["support@client.test"], cc: [], bcc: [] },
      says: "support@client.test",
    },
    {
      to: "whom they introduced, with themself in Bcc",
      people: {
        to: ["Kim@partner.test"],
        cc: [],
        bcc: ["lena@client.test"],
      },
      says: "kim@partner.test and 1 more",
    },
    {
      to: "who wrote and others",
      people: {
        to: ["lena@client.test", "sam@client.test"],
        cc: ["kim@partner.test"],
        bcc: [],
      },
      says: "Lena de Vries and 2 more",
    },
  ])("names $to", ({ people, says }) => {
    expect(whoGets(people, lena)).toBe(says);
  });

  it("gives nobody a name while the address it stands for isn't known", () => {
    expect(
      whoGets(
        { to: ["lena@client.test"], cc: [], bcc: [] },
        { ...lena, address: null }
      )
    ).toBe("lena@client.test");
  });
});

describe(receiptWords, () => {
  it.each([
    { until: new Date(2026, 11, 17, 20, 7), says: "Back at 8:07 PM" },
    {
      until: new Date(2026, 11, 18, 9, 0),
      says: "Back on Dec 18, 2026, 9:00 AM",
    },
  ])("says $says of a mail put off", ({ until, says }) => {
    const words = receiptWords(
      {
        kind: "setAside",
        state: {
          status: "snoozed",
          snoozeUntil: until.toISOString(),
          updatedAt: until.toISOString(),
        },
      },
      new Date(2026, 11, 17, 19, 7)
    );
    expect(words.replaceAll("\u202F", " ")).toBe(says);
  });
});

describe("a long mail's first lines", () => {
  const fold = { letters: 10, kept: 2, whole: 3 };

  it.each([
    ["one line", undefined],
    ["one\n\ntwo", undefined],
    ["one\ntwo\nthree\nfour", "one\ntwo"],
    ["one\n\ntwo\nthree", "one"],
    ["a line of words that goes on for long", "a line of words that"],
    [`short\n${"b".repeat(40)}`, `short\n${"b".repeat(10)}`],
  ])("folds %j to %j", (text, first) => {
    expect(firstLines(text, fold)).toBe(first);
  });
});
