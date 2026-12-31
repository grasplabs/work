import { describe, expect, it } from "vite-plus/test";

import { sampleMailbox } from "../src/apps/drafts/sample-mailbox.ts";
import type { SampleClock } from "../src/apps/drafts/sample-mailbox.ts";
import { searchMatches } from "../src/apps/drafts/sample-search.ts";

// The made-up mailbox and calendar by a clock passed in
// (apps/drafts/sample-mailbox.ts), and its search
// (apps/drafts/sample-search.ts).

const clocks = {
  winter: {
    now: Date.parse("2026-12-19T08:20:00Z"),
    timeZone: "Europe/Amsterdam",
  },
  // The day before the clocks change there.
  spring: {
    now: Date.parse("2026-03-28T12:00:00Z"),
    timeZone: "Europe/Amsterdam",
  },
  // Already tomorrow there, over a year's end and the date line.
  ahead: {
    now: Date.parse("2026-12-31T12:00:00Z"),
    timeZone: "Pacific/Auckland",
  },
  behind: {
    now: Date.parse("2027-01-01T03:00:00Z"),
    timeZone: "America/Los_Angeles",
  },
} satisfies Record<string, SampleClock>;

/** The wall clock at `at` in `timeZone`: `2026-12-19 09:30`. */
const wallClock = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    dateStyle: "short",
    timeStyle: "short",
  }).format(at);

describe("the made-up mailbox", () => {
  it("has the same messages and meetings whenever it is read, the newest mail just in and none from the future", () => {
    const read = Object.entries(clocks).map(([name, clock]) => {
      const { mail, meetings } = sampleMailbox(clock);
      const newest = mail[0]?.at ?? 0;
      return {
        name,
        ids: [...mail, ...meetings].map(({ id }) => id).toSorted(),
        recent: newest <= clock.now && clock.now - newest < 2 * 60 * 60 * 1000,
        ordered: mail.every(
          ({ at }, index) => index === 0 || at <= (mail[index - 1]?.at ?? 0)
        ),
      };
    });
    const [first] = read;
    expect(read).toStrictEqual(
      Object.keys(clocks).map((name) => ({
        name,
        ids: first?.ids,
        recent: true,
        ordered: true,
      }))
    );
  });

  it("puts each meeting on the company's own wall clock, across a change of the clocks, the date line and a weekend nobody meets in, and one on New York's", () => {
    const times = Object.fromEntries(
      Object.entries(clocks).map(([name, clock]) => {
        const { meetings } = sampleMailbox(clock);
        const at = (id: string, timeZone = clock.timeZone): string =>
          wallClock(
            meetings.find((each) => each.id === id)?.start ?? 0,
            timeZone
          );
        return [
          name,
          [
            at("sample-supplier-call"),
            at("sample-renewal-talk"),
            at("sample-leave"),
            at("sample-new-york", "America/New_York"),
          ],
        ];
      })
    );
    expect(times).toStrictEqual({
      winter: [
        "2026-12-19 11:00",
        "2026-12-21 10:00",
        "2026-12-21 00:00",
        "2026-12-22 10:00",
      ],
      spring: [
        "2026-03-28 11:00",
        "2026-03-30 10:00",
        "2026-03-30 00:00",
        "2026-03-31 10:00",
      ],
      ahead: [
        "2027-01-01 11:00",
        "2027-01-04 10:00",
        "2027-01-04 00:00",
        "2027-01-05 10:00",
      ],
      behind: [
        "2026-12-31 11:00",
        "2027-01-01 10:00",
        "2027-01-01 00:00",
        "2027-01-04 10:00",
      ],
    });
  });

  it("holds nobody's address: each ends in one kept for examples", () => {
    const text = JSON.stringify(sampleMailbox(clocks.winter));
    const real = [...text.matchAll(/[\w.-]+@(?<domain>[\w.-]+)/gu)]
      .map(({ groups }) => groups?.domain ?? "")
      .filter((domain) => !/(?:^|\.)example(?:\.com)?$/u.test(domain));
    expect(real).toStrictEqual([]);
  });
});

describe("a search of the made-up mailbox", () => {
  const clock = clocks.winter;
  const { mail } = sampleMailbox(clock);
  const found = (query: string): string[] =>
    mail.filter(searchMatches(query, clock.now)).map(({ id }) => id);
  const everything = mail.length;

  it.each([
    ["from:jo", ["sample-question"]],
    ["to:jo@sample-customer.example", ["sample-jo-answered"]],
    ["from:me to:jo", ["sample-jo-answered"]],
    ['"order 1007"', ["sample-question"]],
    ["subject:(trip insurance) OR subject:scan", ["sample-scan"]],
    ["subject:{trip insurance}", ["sample-trip", "sample-renewal"]],
    ["from:(jo OR alex) is:unread", ["sample-invoice", "sample-question"]],
    ["has:attachment -filename:pdf", ["sample-trip"]],
    ["hasAttachments:true NOT from:alex", ["sample-trip", "sample-scan"]],
    ["in:archive category:updates", ["sample-terms"]],
    ["older_than:20d", ["sample-party"]],
    ["after:2026/12/19 is:starred", ["sample-invoice"]],
    ["before:2026-12-01", ["sample-party"]],
    ["rfc822msgid:<sample-scan@example.com>", ["sample-scan"]],
    // Words in the middle of others, an operator it doesn't have and a
    // value it can't read find nothing, never everything.
    ["invoic", []],
    ["larger:1M", []],
    ["newer_than:soon", []],
    ["is:purple", []],
  ])("finds what %s says", (query, ids) => {
    expect(found(query)).toStrictEqual(ids);
  });

  it("finds a whole conversation by its label, and everything but one by its name", () => {
    expect({
      labelled: found("label:suppliers").length,
      rest: found("-from:jo").length,
    }).toStrictEqual({ labelled: 31, rest: everything - 1 });
  });
});
