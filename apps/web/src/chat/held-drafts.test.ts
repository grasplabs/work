import type { ActionDescription, ActionShows } from "@grasp-os/shared/connect";
import { describe, expect, it } from "vite-plus/test";

import { draftOf } from "./held-drafts.ts";

/** A held call whose tool declares `shows`, with `input`. */
const held = (
  shows: ActionShows | undefined,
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

/** An email whose tool takes its values by those names, at its input's top. */
const flatEmail: ActionShows = {
  kind: "email",
  to: ["to"],
  cc: ["cc"],
  bcc: ["bcc"],
  subject: ["subject"],
  body: ["body"],
};

/** An email whose tool takes a message, its recipients each an object. */
const nestedEmail: ActionShows = {
  kind: "email",
  to: ["message", "toRecipients", "emailAddress", "address"],
  cc: ["message", "ccRecipients", "emailAddress", "address"],
  subject: ["message", "subject"],
  body: ["message", "body", "content"],
};

/** An event whose tool takes each time with its own zone. */
const zonedEvent: ActionShows = {
  kind: "event",
  title: ["subject"],
  start: ["start", "dateTime"],
  end: ["end", "dateTime"],
  startTimeZone: ["start", "timeZone"],
  endTimeZone: ["end", "timeZone"],
  location: ["location", "displayName"],
  notes: ["body", "content"],
};

const flatTask: ActionShows = {
  kind: "task",
  title: ["title"],
  due: ["due"],
  notes: ["note"],
};

/** Recipients as a message holds them. */
const recipients = (...addresses: unknown[]) =>
  addresses.map((address) => ({ emailAddress: { address, name: "Someone" } }));

/** A time as an event holds it, in Amsterdam's zone. */
const amsterdam = (dateTime: string) => ({
  dateTime,
  timeZone: "Europe/Amsterdam",
});

describe(draftOf, () => {
  it("shows an email as one, read where its tool says, value for value, and names what of the input it shows all of", () => {
    expect([
      draftOf(
        held(flatEmail, {
          mailbox: "sanne@noordkade.test",
          to: ["ben@acme.test"],
          cc: ["jo@acme.test"],
          subject: "Invoice​",
          body: "Hi Ben,\n\nAttached.",
          bodyType: "text",
        })
      ),
      draftOf(
        held(nestedEmail, {
          message: {
            subject: "Invoice",
            body: { content: "Hi Ben,\n\nAttached." },
            toRecipients: recipients("ben@acme.test", "cleo@acme.test"),
          },
          saveToSentItems: true,
        })
      ),
    ]).toStrictEqual([
      {
        kind: "email",
        to: ["ben@acme.test"],
        cc: ["jo@acme.test"],
        bcc: [],
        subject: "Invoice\\u{200B}",
        body: "Hi Ben,\n\nAttached.",
        shown: ["to", "cc", "subject", "body"],
      },
      {
        kind: "email",
        to: ["ben@acme.test", "cleo@acme.test"],
        cc: [],
        bcc: [],
        subject: "Invoice",
        body: "Hi Ben,\n\nAttached.",
        // Not its recipients' names: the message is listed beside it.
        shown: [],
      },
    ]);
  });

  it("names a property shown when the draft shows every value it holds", () => {
    const draft = draftOf(
      held(
        {
          kind: "email",
          to: ["message", "toRecipients"],
          subject: ["message", "subject"],
          body: ["message", "body", "content"],
        },
        {
          message: {
            subject: "Invoice",
            body: { content: "Hi" },
            toRecipients: ["ben@acme.test"],
          },
        }
      )
    );
    expect(draft?.shown).toStrictEqual(["message"]);
  });

  it("shows an event by its own wall-clock times and zone, with seconds, a fraction or an offset, and a task by its due day", () => {
    const event = (start: unknown, end: unknown) =>
      draftOf(
        held(zonedEvent, {
          subject: "Review",
          start,
          end,
          location: { displayName: "Room 4" },
        })
      );
    expect([
      event(amsterdam("2026-12-04T14:00"), amsterdam("2026-12-04T14:30:15")),
      event(
        amsterdam("2026-12-04T14:00:00.0000000"),
        amsterdam("2026-12-04T15:00:00.0000000")
      ),
      event(
        { dateTime: "2026-12-04T14:00:00+01:00" },
        { dateTime: "2026-12-04T15:00:00+01:00" }
      ),
      event(
        { dateTime: "2026-12-04T13:00:00Z" },
        { dateTime: "2026-12-04T14:00:00z" }
      ),
      draftOf(
        held(flatTask, {
          list: "Tasks",
          title: "Chase Kestrel",
          due: "2026-12-07",
          note: "",
        })
      ),
      draftOf(
        held(
          { kind: "task", title: ["title"], due: ["dueDateTime", "dateTime"] },
          {
            title: "Chase Kestrel",
            dueDateTime: { dateTime: "2026-12-07T00:00:00", timeZone: "UTC" },
          }
        )
      ),
    ]).toStrictEqual([
      {
        kind: "event",
        title: "Review",
        // As those instants on a UTC clock: in UTC, the input's own digits.
        start: new Date(Date.UTC(2026, 11, 4, 14, 0)),
        end: new Date(Date.UTC(2026, 11, 4, 14, 30, 15)),
        timeZone: "Europe/Amsterdam",
        location: "Room 4",
        notes: undefined,
        shown: ["subject", "start", "end", "location"],
      },
      {
        kind: "event",
        title: "Review",
        start: new Date(Date.UTC(2026, 11, 4, 14, 0)),
        end: new Date(Date.UTC(2026, 11, 4, 15, 0)),
        timeZone: "Europe/Amsterdam",
        location: "Room 4",
        notes: undefined,
        shown: ["subject", "start", "end", "location"],
      },
      {
        kind: "event",
        title: "Review",
        start: new Date(Date.UTC(2026, 11, 4, 14, 0)),
        end: new Date(Date.UTC(2026, 11, 4, 15, 0)),
        timeZone: "+01:00",
        location: "Room 4",
        notes: undefined,
        shown: ["subject", "start", "end", "location"],
      },
      {
        kind: "event",
        title: "Review",
        start: new Date(Date.UTC(2026, 11, 4, 13, 0)),
        end: new Date(Date.UTC(2026, 11, 4, 14, 0)),
        timeZone: "UTC",
        location: "Room 4",
        notes: undefined,
        shown: ["subject", "start", "end", "location"],
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        due: "2026-12-07",
        notes: undefined,
        shown: ["title", "due", "note"],
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        due: "2026-12-07",
        notes: undefined,
        // Its zone isn't shown: the due day is as written.
        shown: ["title"],
      },
    ]);
  });

  it("makes no draft of a call whose tool doesn't say what it makes, or whose input doesn't read as that", () => {
    const event = (start: unknown, end: unknown = "2026-12-04T15:00") =>
      draftOf(
        held(
          {
            kind: "event",
            title: ["subject"],
            start: ["start"],
            end: ["end"],
            startTimeZone: ["timeZone"],
            endTimeZone: ["timeZone"],
          },
          { subject: "S", start, end, timeZone: "Europe/Amsterdam" }
        )
      );
    const task = (due: string) => draftOf(held(flatTask, { title: "T", due }));
    const email = (input: unknown) => draftOf(held(nestedEmail, input));
    const earlier = held(flatEmail, {
      to: ["b@acme.test"],
      subject: "S",
      body: "B",
    });
    Reflect.set(earlier.description, "shows", "email");
    expect({
      undeclared: draftOf(
        held(undefined, { to: ["ben@acme.test"], subject: "S", body: "B" })
      ),
      // As connect of the release before this one declares it.
      otherShape: draftOf(earlier),
      notJson: draftOf({
        description: held(flatTask, {}).description,
        input: "not json",
      }),
      noSubject: email({ message: { body: { content: "B" } } }),
      recipientNotText: email({
        message: {
          subject: "S",
          body: { content: "B" },
          toRecipients: recipients(7),
        },
      }),
      // A recipient the draft can't show: it would be left out unseen.
      recipientWithout: email({
        message: {
          subject: "S",
          body: { content: "B" },
          toRecipients: [...recipients("ben@acme.test"), { emailAddress: {} }],
        },
      }),
      notAnObject: email({ message: "S" }),
      words: event("tomorrow", "later"),
      hour: event("2026-12-04T25:00"),
      day: event("2026-02-30T10:00"),
      dayOnly: event("2026-12-04"),
      // Its offset and its zone both: which it is in isn't the input's to say twice.
      zonedTwice: event("2026-12-04T14:00:00+01:00"),
      dueMonth: task("2026-13-01"),
      dueDay: task("2026-02-30"),
    }).toStrictEqual({
      undeclared: undefined,
      otherShape: undefined,
      notJson: undefined,
      noSubject: undefined,
      recipientNotText: undefined,
      recipientWithout: undefined,
      notAnObject: undefined,
      words: undefined,
      hour: undefined,
      day: undefined,
      dayOnly: undefined,
      zonedTwice: undefined,
      dueMonth: undefined,
      dueDay: undefined,
    });
  });

  it("makes no draft of an event whose times are in two zones", () => {
    expect(
      draftOf(
        held(zonedEvent, {
          subject: "Review",
          start: { dateTime: "2026-12-04T14:00", timeZone: "Europe/Amsterdam" },
          end: { dateTime: "2026-12-04T15:00", timeZone: "Europe/London" },
        })
      )
    ).toBeUndefined();
  });
});
