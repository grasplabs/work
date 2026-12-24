import { describe, expect, it } from "vite-plus/test";

import { monthSpan, unansweredIn } from "../src/stephen-requests.ts";
import type { StephenRequest } from "../src/stephen-requests.ts";

const today = "2026-10-27";
const month = monthSpan(today);

/** One request of a person, done unless said otherwise. */
const request = (
  day: string,
  personId: string,
  extra: Partial<StephenRequest> = {}
): StephenRequest => ({
  day,
  personId,
  outcome: "done",
  topic: "policies",
  question: null,
  ...extra,
});

/** `n` people asking the same question, each once. */
const asked = (
  n: number,
  question: string,
  extra: Partial<StephenRequest> = {}
) =>
  Array.from({ length: n }, (_, index) =>
    request("2026-10-08", `${question}-${index}`, { question, ...extra })
  );

describe("Stephen's requests", () => {
  it("bill by the calendar month", () => {
    expect([
      month,
      monthSpan("2026-02-10"),
      monthSpan("2026-12-31"),
    ]).toStrictEqual([
      { from: "2026-10-01", to: "2026-10-31" },
      { from: "2026-02-01", to: "2026-02-28" },
      { from: "2026-12-01", to: "2026-12-31" },
    ]);
  });

  it("name what he didn't know only once five people asked it, never one person five times", () => {
    const unanswered = unansweredIn(
      [
        ...asked(6, "bonus", { outcome: "unanswered" }),
        ...asked(4, "rooms", { outcome: "unanswered" }),
        // Five people asked, but he answered.
        ...asked(5, "leave"),
        ...Array.from({ length: 5 }, () =>
          request("2026-10-08", "one", {
            question: "parking",
            outcome: "unanswered",
          })
        ),
        // Outside the span.
        ...asked(5, "september", { outcome: "unanswered" }).map((each) => ({
          ...each,
          day: "2026-09-30",
        })),
      ],
      month
    );
    expect(unanswered).toStrictEqual([
      { topic: "policies", question: "bonus", requests: 6, people: 6 },
    ]);
  });
});
