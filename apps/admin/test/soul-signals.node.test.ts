/**
 * Which of a client's Souls' signals are over their bar
 * (src/clients/soul-signals.ts). Written from how it could mislead staff: a
 * company whose Souls fail, or suddenly need changing much more, not
 * flagged; or one flagged on too few drafts to say anything by, for a low
 * share that was always low, for mail nobody waits for an answer to, or for
 * the few that never got written, once an owner left with all that were or
 * while those wait to be checked.
 */
import type { AdminSoulSignals } from "@grasp-os/shared/admin-snapshot";
import { describe, expect, it } from "vite-plus/test";

import { soulsOverBars } from "../src/clients/soul-signals.ts";

type Drafts = AdminSoulSignals["lately"];

const drafts = (
  asWritten: number,
  changed: number,
  more: Partial<Drafts> = {}
): Drafts => ({
  asWritten,
  changed,
  unused: 0,
  noAnswer: 0,
  unknown: 0,
  ...more,
});

/** The kinds over their bar for `lately`, with `unwritten` ones and those `waiting`, after `before`. */
const over = (lately: Drafts, before: Drafts, unwritten = 0, waiting = 0) => [
  ...soulsOverBars({
    days: 7,
    daysBefore: 28,
    lately,
    before,
    waiting,
    unwritten,
  }),
];

describe("each of a client's Souls' bars", () => {
  it("is over once they often fail, or are used as written much less than before, and under for few drafts or a share that was always low", () => {
    const usual = drafts(80, 20);
    expect({
      quiet: over(drafts(16, 4), usual, 2),
      failing: over(drafts(16, 4), usual, 3),
      backlog: over(drafts(4, 0), usual, 1, 40),
      allFailing: over(drafts(0, 0), usual, 5),
      fewFailing: over(drafts(0, 0), usual, 4),
      changedMore: over(drafts(12, 8), usual),
      unusedMore: over(drafts(12, 0, { unused: 8 }), usual),
      bitLess: over(drafts(13, 7), usual),
      few: over(drafts(5, 14), usual),
      fewBefore: over(drafts(5, 15), drafts(19, 0)),
      alwaysLow: over(drafts(5, 15), drafts(25, 75)),
      nobodyWaits: over(drafts(16, 4, { noAnswer: 40 }), usual),
      ownerLeft: over(drafts(0, 0, { unknown: 90 }), usual, 5),
      none: over(drafts(0, 0), drafts(0, 0)),
    }).toStrictEqual({
      quiet: [],
      failing: ["souls_failing"],
      backlog: [],
      allFailing: ["souls_failing"],
      fewFailing: [],
      changedMore: ["souls_worse"],
      unusedMore: ["souls_worse"],
      bitLess: [],
      few: [],
      fewBefore: [],
      alwaysLow: [],
      nobodyWaits: [],
      ownerLeft: [],
      none: [],
    });
  });
});
