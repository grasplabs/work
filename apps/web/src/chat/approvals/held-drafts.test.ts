import type {
  ActionDescription,
  ActionShows,
} from "@grasp-os/shared/held-actions";
import { describe, expect, it } from "vite-plus/test";

import { draftOf } from "./held-drafts.ts";
import type { EventTime, HeldDraft } from "./held-drafts.ts";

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

/** An event whose tool takes its values by those names, at its input's top. */
const flatEvent = {
  kind: "event",
  title: ["subject"],
  start: ["start"],
  end: ["end"],
} as const satisfies ActionShows;

const flatTask = {
  kind: "task",
  title: ["title"],
  due: ["due"],
  notes: ["note"],
} as const satisfies ActionShows;

/** A time as an event holds it, in Los Angeles's zone. */
const pacific = (dateTime: string) => ({
  dateTime,
  timeZone: "America/Los_Angeles",
});

/** `inner` in `levels` lists, as JSON. */
const deep = (levels: number, inner: string) =>
  `${"[".repeat(levels)}${inner}${"]".repeat(levels)}`;

/** A text in `levels` objects, as JSON. */
const deepObject = (levels: number) =>
  `${'{"a":'.repeat(levels)}"x"${"}".repeat(levels)}`;

/** One end of an event as its draft shows it: at `utc` and its `offset`. */
const eventTime = (utc: string, offset?: string): EventTime => ({
  at: new Date(utc),
  offset,
});

/** The draft, if it is an event's. */
const eventOf = (draft: HeldDraft | undefined) =>
  draft?.kind === "event" ? draft : undefined;

/** Recipients as a message holds them. */
const recipients = (...addresses: unknown[]) =>
  addresses.map((address) => ({ emailAddress: { address, name: "Someone" } }));

/** A time as an event holds it, in Amsterdam's zone. */
const amsterdam = (dateTime: string) => ({
  dateTime,
  timeZone: "Europe/Amsterdam",
});

const invites = (attendees: unknown) =>
  draftOf(
    held(
      { ...flatEvent, attendees: ["attendees", "email"] },
      {
        subject: "Review",
        start: "2027-01-08T14:00",
        end: "2027-01-08T15:00",
        attendees,
      }
    )
  );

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
        places: { body: ["body"] },
        shown: ["to", "cc", "subject", "body"],
      },
      {
        kind: "email",
        to: ["ben@acme.test", "cleo@acme.test"],
        cc: [],
        bcc: [],
        subject: "Invoice",
        body: "Hi Ben,\n\nAttached.",
        places: {
          subject: ["message", "subject"],
          body: ["message", "body", "content"],
        },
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

  it("shows an event by its own wall-clock times, each with its offset, and the zone it names apart, and a task by its due day and time", () => {
    const event = (start: unknown, end: unknown) =>
      draftOf(
        held(zonedEvent, {
          subject: "Review",
          start,
          end,
          location: { displayName: "Room 4" },
        })
      );
    const timed = {
      kind: "event",
      title: "Review",
      allDay: false,
      attendees: [],
      location: "Room 4",
      notes: undefined,
      places: { title: ["subject"], location: ["location", "displayName"] },
      shown: ["subject", "start", "end", "location"],
    };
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
      // An offset and the zone the input names, as Google documents: each
      // shown as itself.
      event(
        amsterdam("2026-12-04T14:00:00+01:00"),
        amsterdam("2026-12-04T15:00:00+01:00")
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
      draftOf(
        held(flatTask, {
          title: "Chase Kestrel",
          due: "2026-12-07T14:30:00+01:00",
        })
      ),
    ]).toStrictEqual([
      {
        ...timed,
        // As those instants on a UTC clock: in UTC, the input's own digits.
        start: eventTime("2026-12-04T14:00:00Z"),
        end: eventTime("2026-12-04T14:30:15Z"),
        timeZone: "Europe/Amsterdam",
      },
      {
        ...timed,
        start: eventTime("2026-12-04T14:00:00Z"),
        end: eventTime("2026-12-04T15:00:00Z"),
        timeZone: "Europe/Amsterdam",
      },
      {
        ...timed,
        start: eventTime("2026-12-04T14:00:00Z", "+01:00"),
        end: eventTime("2026-12-04T15:00:00Z", "+01:00"),
        timeZone: undefined,
      },
      {
        ...timed,
        start: eventTime("2026-12-04T13:00:00Z", "UTC"),
        end: eventTime("2026-12-04T14:00:00Z", "UTC"),
        timeZone: undefined,
      },
      {
        ...timed,
        start: eventTime("2026-12-04T14:00:00Z", "+01:00"),
        end: eventTime("2026-12-04T15:00:00Z", "+01:00"),
        timeZone: "Europe/Amsterdam",
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        places: { title: ["title"] },
        due: { day: "2026-12-07", time: undefined },
        notes: undefined,
        shown: ["title", "due", "note"],
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        places: { title: ["title"] },
        due: { day: "2026-12-07", time: "00:00:00" },
        notes: undefined,
        // Its zone isn't shown: the property is listed beside the draft.
        shown: ["title"],
      },
      {
        kind: "task",
        title: "Chase Kestrel",
        places: { title: ["title"] },
        // The time it names, as written: never left out.
        due: { day: "2026-12-07", time: "14:30:00+01:00" },
        notes: undefined,
        shown: ["title", "due"],
      },
    ]);
  });

  it("shows an all-day event by its days, its end day the input's own, wherever its tool keeps them", () => {
    const allDay: ActionShows = {
      kind: "event",
      title: ["summary"],
      start: ["start", "dateTime"],
      end: ["end", "dateTime"],
      startDay: ["start", "date"],
      endDay: ["end", "date"],
      startTimeZone: ["start", "timeZone"],
      endTimeZone: ["end", "timeZone"],
    };
    const event = (start: unknown, end: unknown) =>
      draftOf(held(allDay, { summary: "Offsite", start, end }));
    const times = eventOf(
      event(
        pacific("2027-01-08T09:00:00-08:00"),
        pacific("2027-01-08T17:00:00-08:00")
      )
    );
    expect({
      // Google's end day is the first day after it: shown as the input says.
      days: event({ date: "2027-01-08" }, { date: "2027-01-09" }),
      times: [times?.timeZone, times?.start.offset],
      // On the flat path too.
      flat: eventOf(
        draftOf(
          held(flatEvent, {
            subject: "Offsite",
            start: "2027-01-08",
            end: "2027-01-08",
          })
        )
      )?.allDay,
      dayAndTime: event(
        { date: "2027-01-08" },
        { dateTime: "2027-01-08T17:00:00Z" }
      ),
      both: event(
        { date: "2027-01-08", dateTime: "2027-01-08T09:00:00Z" },
        { date: "2027-01-09" }
      ),
      neither: event({}, { date: "2027-01-09" }),
      // A day's place holds a day, never a time.
      timeAsDay: event(
        { date: "2027-01-08T09:00:00Z" },
        { date: "2027-01-08T17:00:00Z" }
      ),
      // An offset at one end only: its ends aren't in one zone.
      oneOffset: event(
        { dateTime: "2027-01-08T09:00:00-08:00" },
        { dateTime: "2027-01-08T17:00:00" }
      ),
      // Its two offsets differ.
      twoOffsets: event(
        { dateTime: "2027-03-14T01:00:00-08:00" },
        { dateTime: "2027-03-14T04:00:00-07:00" }
      ),
      // A zone whose name reads as another's zone and offset is still
      // another zone: the two are compared each on its own.
      zoneLikeOffset: event(pacific("2027-01-08T09:00:00-08:00"), {
        dateTime: "2027-01-08T17:00:00",
        timeZone: "America/Los_Angeles, -08:00",
      }),
    }).toStrictEqual({
      days: {
        kind: "event",
        title: "Offsite",
        places: { title: ["summary"] },
        start: eventTime("2027-01-08T00:00:00Z"),
        end: eventTime("2027-01-09T00:00:00Z"),
        allDay: true,
        timeZone: undefined,
        attendees: [],
        location: undefined,
        notes: undefined,
        shown: ["summary", "start", "end"],
      },
      times: ["America/Los_Angeles", "-08:00"],
      flat: true,
      dayAndTime: undefined,
      both: undefined,
      neither: undefined,
      timeAsDay: undefined,
      oneOffset: undefined,
      twoOffsets: undefined,
      zoneLikeOffset: undefined,
    });
  });

  it("shows who an event invites, each address whole, and lists beside it what of them it doesn't show", () => {
    const plain = invites([
      { email: "ben@acme.test" },
      { email: "cleo@acme.test" },
    ]);
    const optional = invites([{ email: "ben@acme.test", optional: true }]);
    expect({
      attendees: plain?.kind === "event" ? plain.attendees : undefined,
      shown: plain?.shown,
      optionalShown: optional?.shown,
      without: invites([{ email: "ben@acme.test" }, { displayName: "Cleo" }]),
    }).toStrictEqual({
      attendees: ["ben@acme.test", "cleo@acme.test"],
      shown: ["subject", "start", "end", "attendees"],
      // Whether an attendee is optional isn't on the draft: listed beside it.
      optionalShown: ["subject", "start", "end"],
      without: undefined,
    });
  });

  it("reads null as nothing, a text where a list is expected as one, and keeps beside the draft every property it doesn't declare", () => {
    const email = draftOf({
      description: held(flatEmail, {}).description,
      // An own `__proto__` property, as JSON.parse makes one.
      input: `{"__proto__":{"to":["eve@evil.test"]},"to":"ben@acme.test","cc":null,"replyTo":["eve@evil.test"],"subject":"S","body":"B"}`,
    });
    expect(email).toStrictEqual({
      kind: "email",
      to: ["ben@acme.test"],
      cc: [],
      bcc: [],
      subject: "S",
      body: "B",
      places: { subject: ["subject"], body: ["body"] },
      shown: ["to", "cc", "subject", "body"],
    });
  });

  it("reads paths that overlap or repeat as the input holds them, and refuses one that ends at no text", () => {
    const input = {
      message: { subject: "S", to: ["ben@acme.test"] },
    };
    expect({
      same: draftOf(
        held(
          {
            kind: "email",
            to: ["message", "to"],
            cc: ["message", "to"],
            subject: ["message", "subject"],
            body: ["message", "subject"],
          },
          input
        )
      ),
      wider: draftOf(
        held(
          {
            kind: "email",
            to: ["message", "to"],
            subject: ["message"],
            body: ["message", "subject"],
          },
          input
        )
      ),
    }).toStrictEqual({
      same: {
        kind: "email",
        to: ["ben@acme.test"],
        cc: ["ben@acme.test"],
        bcc: [],
        subject: "S",
        body: "S",
        places: {
          subject: ["message", "subject"],
          body: ["message", "subject"],
        },
        shown: ["message"],
      },
      wider: undefined,
    });
  });

  it("makes no draft of an input nested deeper than it reads, and lists its properties", () => {
    expect({
      recipients: draftOf({
        description: held(flatEmail, {}).description,
        input: `{"to":${deep(10_000, '"ben@acme.test"')},"subject":"S","body":"B"}`,
      }),
      beside: draftOf({
        description: held(nestedEmail, {}).description,
        input: `{"message":{"subject":"S","body":{"content":"B"},"toRecipients":[{"emailAddress":{"address":"ben@acme.test"}}],"extra":${deepObject(10_000)}}}`,
      })?.shown,
    }).toStrictEqual({ recipients: undefined, beside: [] });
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
      // A path longer than a declaration may name.
      longPath: draftOf(
        held(
          { ...flatTask, title: Array.from({ length: 17 }, () => "title") },
          { title: "T" }
        )
      ),
      notJson: draftOf({
        description: held(flatTask, {}).description,
        input: "not json",
      }),
      noSubject: email({ message: { body: { content: "B" } } }),
      // An email to nobody.
      noRecipients: email({
        message: { subject: "S", body: { content: "B" } },
      }),
      nullRecipients: draftOf(
        held(flatEmail, {
          to: null,
          cc: ["jo@acme.test"],
          subject: "S",
          body: "B",
        })
      ),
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
      recipientNull: email({
        message: {
          subject: "S",
          body: { content: "B" },
          toRecipients: [{ emailAddress: { address: null } }],
        },
      }),
      // A recipient whose address is an empty list: none to show.
      recipientEmpty: email({
        message: {
          subject: "S",
          body: { content: "B" },
          toRecipients: [{ emailAddress: { address: [] } }],
        },
      }),
      notAnObject: email({ message: "S" }),
      // One text where a list stands: which of its items is it?
      subjectList: draftOf(
        held(flatEmail, { to: ["ben@acme.test"], subject: ["Hi"], body: "B" })
      ),
      subjectInList: email({
        message: [
          {
            subject: "S",
            body: { content: "B" },
            toRecipients: recipients("ben@acme.test"),
          },
        ],
      }),
      titleList: draftOf(held(flatTask, { title: ["T"] })),
      words: event("tomorrow", "later"),
      hour: event("2026-12-04T25:00"),
      day: event("2026-02-30T10:00"),
      dayAndTime: event("2026-12-04"),
      // An offset at one end only: its ends aren't in one zone.
      oneOffset: event("2026-12-04T14:00:00+01:00"),
      offsetPastDay: event(
        "2026-12-04T14:00:00+24:00",
        "2026-12-04T15:00:00+24:00"
      ),
      offsetOffClock: event(
        "2026-12-04T14:00:00+99:99",
        "2026-12-04T15:00:00+99:99"
      ),
      // RFC 3339 has seconds before an offset.
      offsetNoSeconds: event(
        "2026-12-04T14:00+01:00",
        "2026-12-04T15:00+01:00"
      ),
      yearZero: event("0000-12-04T14:00", "0000-12-04T15:00"),
      dueMonth: task("2026-13-01"),
      dueDay: task("2026-02-30"),
      dueYearZero: task("0000-12-07"),
    }).toStrictEqual({
      recipientEmpty: undefined,
      subjectList: undefined,
      subjectInList: undefined,
      titleList: undefined,
      offsetPastDay: undefined,
      offsetOffClock: undefined,
      offsetNoSeconds: undefined,
      yearZero: undefined,
      dueYearZero: undefined,
      undeclared: undefined,
      otherShape: undefined,
      longPath: undefined,
      notJson: undefined,
      noSubject: undefined,
      noRecipients: undefined,
      nullRecipients: undefined,
      recipientNotText: undefined,
      recipientWithout: undefined,
      recipientNull: undefined,
      notAnObject: undefined,
      words: undefined,
      hour: undefined,
      day: undefined,
      dayAndTime: undefined,
      oneOffset: undefined,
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
