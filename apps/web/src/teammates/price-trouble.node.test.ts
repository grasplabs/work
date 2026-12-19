import type { Card } from "@grasp-os/shared/teammates";
import { describe, expect, it } from "vite-plus/test";

import { needsOnlyPrices, priceTrouble } from "./price-trouble.ts";

const list = {
  name: "prices.csv",
  index: 1,
  kind: "reference",
  excerpt: "",
  cited: false,
} as const;

type Told = Partial<
  Pick<Card, "reasons" | "sources" | "unmatched" | "unreadableFiles">
>;

/** What is wrong with the quote for `task`, as core tells it, and whether one more list helps. */
const troubleWith = (task: string, told: Told) => {
  const trouble = priceTrouble({
    failure: "prices",
    reasons: ["missing"],
    sources: [list],
    unmatched: [],
    unreadableFiles: [],
    task,
    ...told,
  });
  const { missing, unclear, unnamed, clash, unreadable } = trouble ?? {
    missing: [],
    unclear: [],
    unnamed: false,
    clash: [],
    unreadable: [],
  };
  return {
    missing,
    unclear,
    unnamed,
    clash,
    unreadable,
    adds: trouble !== undefined && needsOnlyPrices(trouble),
  };
};
const nothing = {
  missing: [],
  unclear: [],
  unnamed: false,
  clash: [],
  unreadable: [],
};
const bought = "We bought 10 oak desks last year, now 5 oak desks";

describe("why a quote has no total", () => {
  it.each<[string, string, Told, Partial<ReturnType<typeof troubleWith>>]>([
    [
      "a product in no list",
      "We need 3 lamps.",
      { unmatched: ["3 lamps"] },
      { missing: ["3 lamps"], adds: true },
    ],
    [
      "two counts of one product",
      bought,
      {
        reasons: ["conflict", "missing"],
        unmatched: ["10 oak desks", "5 oak desks"],
      },
      { unclear: ["10 oak desks", "5 oak desks"], adds: false },
    ],
    [
      "a request with no count in it",
      "Some desks please",
      { reasons: ["conflict"], unmatched: ["Some desks please"] },
      { unnamed: true, adds: false },
    ],
    [
      "a request that is one such product",
      "3 lamps",
      { unmatched: ["3 lamps"] },
      { missing: ["3 lamps"], adds: true },
    ],
    [
      "a request read without any list",
      "Can you quote desks?",
      { sources: [], unmatched: ["Can you quote desks?"] },
      { adds: true },
    ],
    [
      "two prices for one product",
      "We need 2 desks.",
      {
        reasons: ["conflict"],
        unmatched: ["2 desks", "Oak desk EUR 450", "Pine desk EUR 300"],
      },
      { clash: ["Oak desk EUR 450", "Pine desk EUR 300"], adds: false },
    ],
    [
      "a list whose amounts aren't clear",
      "We need 2 oak desks.",
      { unmatched: ["2 oak desks"], unreadableFiles: ["prices.csv"] },
      { unreadable: ["prices.csv"], adds: false },
    ],
  ])("is %s", (_why, task, told, expected) => {
    expect(troubleWith(task, told)).toStrictEqual({ ...nothing, ...expected });
  });
});
