import type { Card } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import {
  listsToReplace,
  needsOtherWords,
  priceTrouble,
} from "./price-trouble.ts";
import type { Trouble } from "./price-trouble.ts";

const file = (name: string, excerpt = ""): Card["sources"][number] => ({
  name,
  index: 1,
  kind: "reference",
  excerpt,
  cited: false,
});
const list = file("prices.csv", "Oak desk,EUR,450\nPine desk,EUR,300");

type Told = Partial<
  Pick<Card, "reasons" | "sources" | "unmatched" | "unreadableFiles">
>;
type Found = Partial<Trouble> & {
  /** It has to be asked in other words. */
  words: boolean;
  /** The files another list takes the place of. */
  replaces?: number[];
};

const nothing = {
  missing: [],
  several: [],
  twice: [],
  clash: [],
  unclear: [],
  unnamed: false,
  unreadable: [],
  without: [],
  noList: false,
  replaces: [],
} satisfies Omit<Trouble & Required<Found>, "words">;
/** What is wrong with the quote for `task`, as core tells it, and what would help. */
const troubleWith = (task: string, told: Told) => {
  const card = {
    failure: "prices",
    reasons: ["missing"],
    sources: [list],
    unmatched: [],
    unreadableFiles: [],
    task,
    ...told,
  } satisfies Parameters<typeof priceTrouble>[0];
  const trouble = priceTrouble(card);
  return trouble === undefined
    ? undefined
    : {
        ...trouble,
        words: needsOtherWords(trouble),
        replaces: listsToReplace(card, trouble),
      };
};
const bought = "We bought 10 oak desks last year, now 5 oak desks";
const oak = { item: "Oak desk", currency: "EUR", amount: 450 };
const pine = { item: "Pine desk", currency: "EUR", amount: 300 };

describe("why a quote has no total", () => {
  it.each<[string, string, Told, Found]>([
    [
      "a product in no list",
      "We need 3 lamps.",
      { unmatched: ["3 lamps"] },
      { missing: ["3 lamps"], words: false },
    ],
    [
      "two counts of one product",
      bought,
      {
        reasons: ["conflict", "missing"],
        unmatched: ["10 oak desks", "5 oak desks"],
      },
      { unclear: ["10 oak desks", "5 oak desks"], words: true },
    ],
    [
      "a request with no count in it",
      "Some desks please",
      { reasons: ["conflict"], unmatched: ["Some desks please"] },
      { unnamed: true, words: true },
    ],
    [
      "a request that is one such product",
      "3 lamps",
      { unmatched: ["3 lamps"] },
      { missing: ["3 lamps"], words: false },
    ],
    [
      "a request read without any list",
      "Can you quote desks?",
      { sources: [], unmatched: ["Can you quote desks?"] },
      { noList: true, words: false },
    ],
    [
      "two products that fit, beside one that none does",
      "We need 2 desks and 3 lamps.",
      {
        reasons: ["conflict"],
        unmatched: [
          "2 desks",
          "Oak desk EUR 450",
          "Pine desk EUR 300",
          "3 lamps",
        ],
      },
      {
        several: [{ asked: "2 desks", rows: [oak, pine] }],
        missing: ["3 lamps"],
        words: true,
      },
    ],
    [
      "two prices for one product, in one of the lists",
      "We need 2 oak desks.",
      {
        reasons: ["conflict"],
        unmatched: ["2 oak desks", "Oak desk EUR 450", "Oak desk EUR 89.5"],
        sources: [file("lamps.csv", "Lamp,EUR,40"), list],
      },
      {
        twice: [[oak, { ...oak, amount: 89.5 }]],
        replaces: [1],
        words: false,
      },
    ],
    [
      "a price in another currency",
      "We need 2 oak desks.",
      {
        reasons: ["conflict"],
        unmatched: ["2 oak desks", "Oak desk EUR 450"],
      },
      { clash: [oak], words: true },
    ],
    [
      "a list whose amounts aren't clear, beside the customer's own file",
      "We need 2 oak desks.",
      {
        unmatched: ["2 oak desks"],
        unreadableFiles: ["drawing.pdf", "prices.csv"],
        sources: [file("drawing.pdf"), list],
      },
      {
        unreadable: ["prices.csv"],
        without: ["drawing.pdf"],
        replaces: [1],
        words: false,
      },
    ],
    [
      "a product in no list, beside the customer's own file",
      "We need 3 lamps.",
      {
        unmatched: ["3 lamps"],
        unreadableFiles: ["drawing.pdf"],
        sources: [list, file("drawing.pdf")],
      },
      { missing: ["3 lamps"], without: ["drawing.pdf"], words: false },
    ],
    [
      "one of two lists with the same name, not known which",
      "We need 3 lamps.",
      {
        unmatched: ["3 lamps"],
        unreadableFiles: ["prices.csv"],
        sources: [list, list],
      },
      { missing: ["3 lamps"], unreadable: ["prices.csv"], words: false },
    ],
  ])("is %s", (_why, task, told, expected) => {
    expect(troubleWith(task, told)).toStrictEqual({ ...nothing, ...expected });
  });

  it("is not said of one that has to be written again first", () => {
    expect(
      troubleWith("3 lamps", { reasons: ["changed", "missing"] })
    ).toBeUndefined();
  });
});
