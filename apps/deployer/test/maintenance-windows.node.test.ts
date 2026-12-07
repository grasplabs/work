import { maintenanceWindowSchema } from "@grasp-os/shared/deployer/rollout";
import type { MaintenanceWindow } from "@grasp-os/shared/deployer/rollout";
import { describe, expect, it } from "vite-plus/test";

import {
  isWindowOpen,
  nextWindowOpening,
  windowClosing,
} from "../src/rollout/windows.ts";

// When an organization's maintenance window is open (src/rollout/windows.ts).
// How it can go wrong:
// - a window across midnight read as closing the same day, or its night
//   counted from the wrong day;
// - its opening or closing minute on the wrong side;
// - its time zone ignored, or the clocks' change stretching or skipping it;
// - a window that can't be one (no day, under an hour, a zone that isn't
//   one) stored;
// - the hour the clocks go back opening it twice.

/** Weeknights from 22:00 to 02:00 the next day, in Amsterdam (UTC+1 in November). */
const weeknights: MaintenanceWindow = {
  days: ["mon", "tue", "wed", "thu", "fri"],
  from: "22:00",
  to: "02:00",
  timeZone: "Europe/Amsterdam",
};

/** Sunday morning, 06:00 to 12:00, in Amsterdam. */
const sundayMorning: MaintenanceWindow = {
  days: ["sun"],
  from: "06:00",
  to: "12:00",
  timeZone: "Europe/Amsterdam",
};

/** Whether `window` is open at each of `times`, by time. */
const openAt = (window: MaintenanceWindow, times: readonly string[]) =>
  Object.fromEntries(
    times.map((time) => [time, isWindowOpen(window, new Date(time))])
  );

const weeknightsWindow = (from: string, to: string) => ({
  ...weeknights,
  from,
  to,
});

describe("a maintenance window", () => {
  it("opens on its days at its time in its own zone, and closes the next day when it crosses midnight", () => {
    expect(
      openAt(weeknights, [
        // Tuesday 22:30 in Amsterdam.
        "2026-11-24T21:30:00Z",
        // Friday night, 01:30 on Saturday.
        "2026-11-28T00:30:00Z",
        // Saturday 02:00: it closed at that minute.
        "2026-11-28T01:00:00Z",
        // Saturday 22:30: not a day it opens on.
        "2026-11-28T21:30:00Z",
        // Sunday night, 01:00 on Monday: Sunday isn't one either.
        "2026-11-30T00:00:00Z",
        // Monday 22:00: it opened at that minute.
        "2026-11-30T21:00:00Z",
      ])
    ).toStrictEqual({
      "2026-11-24T21:30:00Z": true,
      "2026-11-28T00:30:00Z": true,
      "2026-11-28T01:00:00Z": false,
      "2026-11-28T21:30:00Z": false,
      "2026-11-30T00:00:00Z": false,
      "2026-11-30T21:00:00Z": true,
    });
  });

  it("says when it next opens, by its own clock", () => {
    expect({
      weeknights: nextWindowOpening(
        weeknights,
        new Date("2026-11-28T10:00:00Z")
      )?.toISOString(),
      sunday: nextWindowOpening(
        sundayMorning,
        new Date("2026-11-29T05:30:00Z")
      )?.toISOString(),
      morning: openAt(sundayMorning, [
        "2026-11-29T05:00:00Z",
        "2026-11-29T10:59:00Z",
        "2026-11-29T11:00:00Z",
      ]),
    }).toStrictEqual({
      // Monday 22:00 in Amsterdam.
      weeknights: "2026-11-30T21:00:00.000Z",
      // Open now: the next is a week on.
      sunday: "2026-12-06T05:00:00.000Z",
      morning: {
        "2026-11-29T05:00:00Z": true,
        "2026-11-29T10:59:00Z": true,
        "2026-11-29T11:00:00Z": false,
      },
    });
  });

  it("lasts its hours on the night the clocks go back", () => {
    // 25 October 2026: 03:00 summer time is 02:00 winter time again.
    const night: MaintenanceWindow = {
      days: ["sun"],
      from: "01:00",
      to: "05:00",
      timeZone: "Europe/Amsterdam",
    };

    expect(
      openAt(night, [
        // 01:00 summer time.
        "2026-10-24T23:00:00Z",
        "2026-10-25T02:59:00Z",
        // 4 hours on: 04:00 by the clock then.
        "2026-10-25T03:00:00Z",
      ])
    ).toStrictEqual({
      "2026-10-24T23:00:00Z": true,
      "2026-10-25T02:59:00Z": true,
      "2026-10-25T03:00:00Z": false,
    });
  });

  it("opens an hour later on the night the clocks go forward, when its opening time doesn't exist, and lasts its hours from then", () => {
    // 29 March 2026: 02:00 winter time is 03:00 summer time.
    const night: MaintenanceWindow = {
      days: ["sun"],
      from: "02:30",
      to: "04:30",
      timeZone: "Europe/Amsterdam",
    };

    expect(
      openAt(night, [
        // 03:29 summer time.
        "2026-03-29T01:29:00Z",
        // 03:30 summer time: the hour after 02:30, which never was.
        "2026-03-29T01:30:00Z",
        "2026-03-29T03:29:00Z",
        // 2 hours on: 05:30 by the clock then.
        "2026-03-29T03:30:00Z",
      ])
    ).toStrictEqual({
      "2026-03-29T01:29:00Z": false,
      "2026-03-29T01:30:00Z": true,
      "2026-03-29T03:29:00Z": true,
      "2026-03-29T03:30:00Z": false,
    });
  });

  it("opens once in the hour the clocks go back repeat, at its first, and lasts its length in real time, never twice", () => {
    // 25 October 2026: 02:00 to 03:00 Amsterdam time happens twice, first
    // in summer time (00:00 to 01:00 UTC), then in winter time (01:00 to
    // 02:00 UTC).
    const repeated: MaintenanceWindow = {
      days: ["sun"],
      from: "02:15",
      to: "03:15",
      timeZone: "Europe/Amsterdam",
    };

    expect(
      openAt(repeated, [
        // 02:15 summer time, the first.
        "2026-10-25T00:14:00Z",
        "2026-10-25T00:15:00Z",
        "2026-10-25T01:14:00Z",
        // 02:15 winter time, the second: closed, it ran already.
        "2026-10-25T01:15:00Z",
        // 03:10 by the clock then, within 02:15 to 03:15, still closed.
        "2026-10-25T02:10:00Z",
      ])
    ).toStrictEqual({
      "2026-10-25T00:14:00Z": false,
      "2026-10-25T00:15:00Z": true,
      "2026-10-25T01:14:00Z": true,
      "2026-10-25T01:15:00Z": false,
      "2026-10-25T02:10:00Z": false,
    });
  });

  it("is open at least an hour: a shorter one is refused, as it could be missed every week", () => {
    expect(
      [
        weeknightsWindow("22:00", "22:30"),
        weeknightsWindow("23:30", "00:29"),
        weeknightsWindow("22:00", "23:00"),
        weeknightsWindow("23:30", "00:30"),
      ].map((each) => maintenanceWindowSchema.safeParse(each).success)
    ).toStrictEqual([false, false, true, true]);
  });

  it("closes its length after it opened, as the rollout reads it: an hour before its set time when the clocks go back, an hour after when they go forward", () => {
    // Sunday 01:00 to 05:00, Amsterdam time: four hours.
    const night: MaintenanceWindow = {
      days: ["sun"],
      from: "01:00",
      to: "05:00",
      timeZone: "Europe/Amsterdam",
    };

    expect({
      // 25 October 2026, open since 01:00 summer time: closes at 04:00
      // winter time, four hours on.
      back: windowClosing(
        night,
        new Date("2026-10-25T01:00:00Z")
      )?.toISOString(),
      // 29 March 2026, open since 01:00 winter time: closes at 06:00
      // summer time.
      forward: windowClosing(
        night,
        new Date("2026-03-29T01:00:00Z")
      )?.toISOString(),
      // Closed, the next one's closing: Sunday 1 November, 05:00.
      next: windowClosing(
        night,
        new Date("2026-10-28T12:00:00Z")
      )?.toISOString(),
    }).toStrictEqual({
      back: "2026-10-25T03:00:00.000Z",
      forward: "2026-03-29T04:00:00.000Z",
      next: "2026-11-01T04:00:00.000Z",
    });
  });

  it("refuses a window with no day, one that closes as it opens, and a zone that isn't one", () => {
    const refused = [
      { ...weeknights, days: [] },
      { ...weeknights, to: "22:00" },
      { ...weeknights, timeZone: "Europe/Atlantis" },
      { ...weeknights, from: "24:00" },
    ].map((window) => maintenanceWindowSchema.safeParse(window).success);

    expect({
      refused,
      kept: maintenanceWindowSchema.safeParse(weeknights).success,
    }).toStrictEqual({ refused: [false, false, false, false], kept: true });
  });
});
