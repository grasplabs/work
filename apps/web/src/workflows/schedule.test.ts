import { i18n } from "@lingui/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  cronOfParts,
  ownTimeZone,
  schedulePartsOf,
  scheduleWords,
} from "./schedule.ts";

// A schedule as a person picks it and as core keeps it: what is read from a
// cron writes the same one back, and any the fields can't say stays its
// cron, never bent into one they can.

/** What `cron` reads as, written back. */
const again = (cron: string): string | undefined => {
  const parts = schedulePartsOf(cron);
  return parts === undefined ? undefined : cronOfParts(parts);
};

describe("a workflow's schedule", () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it.each([
    ["0 9 * * 1-5", "week", "Every weekday at 09:00"],
    ["30 7 * * *", "week", "Every day at 07:30"],
    [
      "0 8 * * 1,3,0",
      "week",
      "Every week on Monday, Wednesday, and Sunday at 08:00",
    ],
    ["15 18 28 * *", "month", "On day 28 of every month at 18:15"],
    ["0 * * * *", "hour", "Every hour"],
  ])("reads, says and writes back %s", (cron, rhythm, words) => {
    expect({
      rhythm: schedulePartsOf(cron)?.rhythm,
      again: again(cron),
      words: scheduleWords({ cron, timeZone: ownTimeZone() }, i18n),
    }).toStrictEqual({ rhythm, again: cron, words });
  });

  it.each([
    "*/15 * * * *",
    "0 9 1 1 *",
    "0 9 1 * 1",
    "0 9,17 * * 1-5",
    "nonsense",
  ])("keeps %s as it is written, under Custom", (cron) => {
    expect({
      rhythm: schedulePartsOf(cron)?.rhythm,
      again: again(cron),
      words: scheduleWords({ cron, timeZone: "UTC" }, i18n),
    }).toStrictEqual({
      rhythm: "custom",
      again: cron,
      words: `On the schedule ${cron}, in UTC`,
    });
  });

  it("is no schedule until a day and a time are chosen", () => {
    const weekdays = schedulePartsOf("0 9 * * 1-5");
    if (weekdays === undefined) {
      throw new TypeError("A schedule on weekdays reads as one.");
    }

    expect({
      none: schedulePartsOf(" "),
      noDay: cronOfParts({ ...weekdays, days: weekdays.days.map(() => false) }),
      noTime: cronOfParts({ ...weekdays, time: "" }),
    }).toStrictEqual({ none: undefined, noDay: "", noTime: "" });
  });
});
