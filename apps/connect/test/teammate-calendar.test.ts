import { describe, expect, it } from "vite-plus/test";

import { busyProjection } from "../src/calls/teammate-calendar.ts";

// What a Desk learns of its owner's calendar: when they are busy, and
// nothing of what it is about. Each suite's calls through connect are in
// google-workspace.test.ts and microsoft-365-calendar.test.ts.

/** What a Desk gets of `items`, answered to `action`. */
const project = (action: string, items: unknown[]): unknown =>
  JSON.parse(
    busyProjection(action, {
      output: JSON.stringify({ items, next: "page" }),
      provenance: [],
    }).output
  );

describe(busyProjection, () => {
  it("keeps only occupied intervals and the page cursor for a Desk", () => {
    const end = "2026-03-09";
    const start = "2026-03-08";
    const appointment = {
      summary: "Private",
      location: "Room",
      organizer: { email: "user@example.com" },
      start: { date: start },
      end: { date: end },
    };
    const graph = {
      subject: "Private",
      isAllDay: true,
      start: { dateTime: `${start}T00:00:00`, timeZone: "UTC" },
      end: { dateTime: `${end}T00:00:00`, timeZone: "UTC" },
    };
    expect(() =>
      project("me.calendarView.list", [
        { ...graph, start: graph.end, end: graph.start },
      ])
    ).toThrow("Invalid interval");
    const expected = { busy: [{ start, end }], next: "page", complete: false };
    expect(
      project("calendar.calendars.primary.events.list", [
        appointment,
        { ...appointment, end: appointment.start },
        { ...appointment, transparency: "transparent" },
        { status: "cancelled" },
      ])
    ).toStrictEqual(expected);
    expect(
      project("me.calendarView.list", [
        graph,
        { ...graph, end: graph.start },
        { ...graph, showAs: "workingElsewhere" },
        { ...graph, isCancelled: true },
      ])
    ).toStrictEqual(expected);
  });
});
