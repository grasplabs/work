import { describe, expect, it } from "vite-plus/test";

import { brainLog } from "./brain-log.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The brain's log, on the brain's test company: what came in and what
// Grasp asked, newest first, this week, last week and before; interviews
// only as a week's count.

describe(brainLog, () => {
  const ws = testWorkspace();
  const brain = buildBrain(ws);
  // A Wednesday: its week started on Monday 31 August.
  const log = brainLog(ws, brain, "2026-09-02");
  const entries = [...log.thisWeek, ...log.lastWeek, ...log.earlier];

  it("counts a week's interviews on its Monday, and never shows one conversation, its day or who gave it", () => {
    const conversations = new Set(
      ws.sources
        .filter(({ kind }) => kind === "interview" || kind === "chat")
        .map(({ id }) => id)
    );
    expect({
      weeks: entries
        .filter((entry) => entry.interviews !== undefined)
        .map(({ day, interviews, title }) => ({ day, interviews, title })),
      conversations: entries.filter(({ id }) => conversations.has(id)),
    }).toStrictEqual({
      weeks: [
        {
          day: "2026-08-31",
          interviews: { count: 12, week: 36 },
          title: "",
        },
        {
          day: "2026-08-24",
          interviews: { count: 9, week: 35 },
          title: "",
        },
      ],
      conversations: [],
    });
  });

  it("dates an answered question on the day it was closed, and keeps the days newest first", () => {
    const closed = ws.gaps.find((gap) => gap.closedAt === "2026-09-15");
    const answered = entries.find(
      (entry) =>
        entry.question?.step === "answered" && entry.question.gap === closed?.id
    );
    expect({
      day: answered?.day,
      newestFirst: entries
        .map(({ day }) => day)
        .every((day, index, days) => (days[index - 1] ?? day) >= day),
    }).toStrictEqual({
      day: "2026-09-15",
      newestFirst: true,
    });
  });

  /** The log's steps of the invoice question once it is at `step`. */
  const stepsAt = (step: "closedUnanswered" | "answerRemoved") => {
    const gaps = ws.gaps.map((gap) => {
      if (gap.id !== "gap-invoice-limit") {
        return gap;
      }
      const { answer: _answer, answeredAs: _role, ...closed } = gap;
      return { ...closed, step };
    });
    const changed = { ...ws, gaps };
    const logged = brainLog(changed, buildBrain(changed), "2026-09-02");
    return [...logged.thisWeek, ...logged.lastWeek, ...logged.earlier]
      .filter(({ question }) => question?.gap === "gap-invoice-limit")
      .map(({ day, question }) => [day, question?.step]);
  };

  it("logs a question closed without an answer as closed, and one whose answer was removed as answered that day", () => {
    expect({
      closed: stepsAt("closedUnanswered"),
      removed: stepsAt("answerRemoved"),
    }).toStrictEqual({
      closed: [
        ["2026-09-15", "closed"],
        ["2026-08-28", "noticed"],
      ],
      removed: [
        ["2026-09-15", "answered"],
        ["2026-08-28", "noticed"],
      ],
    });
  });

  it("counts a Sunday in the week that began on the Monday before it", () => {
    const sunday = brainLog(ws, brain, "2026-09-06");
    expect(
      [sunday.thisWeek, sunday.lastWeek].map(
        (stretch) =>
          stretch.find((entry) => entry.interviews !== undefined)?.interviews
            ?.week
      )
    ).toStrictEqual([36, 35]);
  });

  it("puts each line in its week: this week from Monday, last week, and before", () => {
    expect({
      thisWeek:
        log.thisWeek.length > 0 &&
        log.thisWeek.every(({ day }) => day >= "2026-08-31"),
      lastWeek:
        log.lastWeek.length > 0 &&
        log.lastWeek.every(
          ({ day }) => day >= "2026-08-24" && day < "2026-08-31"
        ),
      earlier:
        log.earlier.length > 0 &&
        log.earlier.every(({ day }) => day < "2026-08-24"),
    }).toStrictEqual({
      thisWeek: true,
      lastWeek: true,
      earlier: true,
    });
  });
});
