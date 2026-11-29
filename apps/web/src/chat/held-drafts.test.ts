import type { ActionDescription } from "@grasp-os/shared/connect";
import { describe, expect, it } from "vite-plus/test";

import { draftOf } from "./held-drafts.ts";

/** A held call whose tool says it makes `shows`, with `input`. */
const held = (
  shows: ActionDescription["shows"],
  input: unknown
): { description: ActionDescription; input: string } => ({
  description: {
    title: "Make it",
    fields: [],
    complete: false,
    ...(shows === undefined ? {} : { shows }),
  },
  input: JSON.stringify(input),
});

describe(draftOf, () => {
  it("shows an email as one, value for value, and names what of the input it shows", () => {
    expect(
      draftOf(
        held("email", {
          mailbox: "sanne@noordkade.test",
          to: ["ben@acme.test"],
          cc: ["jo@acme.test"],
          subject: "Invoice​",
          body: "Hi Ben,\n\nAttached.",
          bodyType: "text",
        })
      )
    ).toStrictEqual({
      kind: "email",
      to: ["ben@acme.test"],
      cc: ["jo@acme.test"],
      bcc: [],
      subject: "Invoice\\u{200B}",
      body: "Hi Ben,\n\nAttached.",
      shown: ["to", "cc", "subject", "body"],
    });
  });

  it("shows an event by its own wall-clock times and zone, with seconds or without, and a task by its due day", () => {
    expect([
      draftOf(
        held("event", {
          mailbox: "sanne@noordkade.test",
          subject: "Review",
          start: "2026-12-04T14:00",
          end: "2026-12-04T14:30:15",
          timeZone: "Europe/Amsterdam",
        })
      ),
      draftOf(
        held("task", {
          list: "Tasks",
          title: "Chase Kestrel",
          due: "2026-12-07",
        })
      ),
    ]).toStrictEqual([
      {
        kind: "event",
        title: "Review",
        // As those instants on a UTC clock: in UTC, the input's own digits.
        start: new Date(Date.UTC(2026, 11, 4, 14, 0)),
        end: new Date(Date.UTC(2026, 11, 4, 14, 30, 15)),
        timeZone: "Europe/Amsterdam",
        location: undefined,
        notes: undefined,
        shown: ["subject", "start", "end", "timeZone"],
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        due: "2026-12-07",
        note: undefined,
        shown: ["title", "due"],
      },
    ]);
  });

  it("makes no draft of a call whose tool doesn't say what it makes, or whose input doesn't read as that: a day or time not on the calendar, or a time in a shape the calendar tools don't take (in UTC, with an offset, with a fraction of a second) too", () => {
    const event = (start: string) =>
      draftOf(held("event", { subject: "S", start, end: "2026-12-04T15:00" }));
    const task = (due: string) => draftOf(held("task", { title: "T", due }));
    expect([
      draftOf(
        held(undefined, { to: ["ben@acme.test"], subject: "S", body: "B" })
      ),
      draftOf(held("email", { to: "ben@acme.test", subject: "S", body: "B" })),
      draftOf(held("event", { subject: "S", start: "tomorrow", end: "later" })),
      draftOf({ description: held("task", {}).description, input: "not json" }),
      event("2026-12-04T25:00"),
      event("2026-02-30T10:00"),
      event("2026-12-04T14:00:00Z"),
      event("2026-12-04T14:00+01:00"),
      event("2026-12-04T14:00:00.000"),
      event("2026-12-04"),
      task("2026-13-01"),
      task("2026-02-30"),
    ]).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
