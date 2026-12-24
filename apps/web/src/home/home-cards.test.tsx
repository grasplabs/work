// @vitest-environment happy-dom
import type { HeldWriteItem } from "@grasp-os/shared/waiting";
import { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { at, briefMeeting, heldAction, heldWrite } from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  off,
  openHome,
  pickRow,
  press,
} from "./home-harness.tsx";

// What a card on Home shows of a held write before the person says yes,
// and of a meeting: one rule a test. Confirm waits until everything that
// will be sent was on screen, whatever the card cut to fit.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Description = NonNullable<ReturnType<typeof heldAction>["description"]>;

/** The held write `id` that sends `input`, described by `description`. */
const heldOf = (
  id: string,
  connectionName: string,
  description: Omit<Description, "complete"> & { complete?: boolean },
  input: Record<string, unknown>
): HeldWriteItem =>
  heldWrite(
    heldAction({
      id,
      connectionName,
      description: { complete: true, ...description },
      input: JSON.stringify(input),
    })
  );

const anna = "anna@acme.test";

/** An email Anna's Gmail holds, its text `body`. */
const email = (body = "Hello team.") => ({
  ...heldOf(
    "email",
    `Gmail (${anna})`,
    {
      title: "Send an email",
      fields: [
        { input: "userId", label: "From", value: anna },
        { input: "to", label: "To", value: ["board@acme.test"] },
        { input: "bcc", label: "Bcc", value: ["audit@acme.test"] },
        { input: "subject", label: "Subject", value: "Q4 update" },
        { input: "body", label: "Body", value: body },
      ],
      shows: {
        kind: "email",
        to: ["to"],
        bcc: ["bcc"],
        subject: ["subject"],
        body: ["body"],
      },
    },
    {
      userId: anna,
      to: ["board@acme.test"],
      bcc: ["audit@acme.test"],
      subject: "Q4 update",
      body,
    }
  ),
  source: { id: "gmail", name: "Gmail", logo: null, account: anna },
});

/** An event Anna's calendar holds, from `start` to `end` in `timeZone`. */
const event = (start: string, end: string, timeZone: string) => ({
  ...heldOf(
    "event",
    `Google Calendar (${anna})`,
    {
      title: "Put an event in your calendar",
      fields: [
        { input: "calendarId", label: "Calendar", value: anna },
        { input: "summary", label: "Title", value: "Kickoff" },
        { input: "start", label: "Starts", value: start },
        { input: "end", label: "Ends", value: end },
      ],
      shows: {
        kind: "event",
        title: ["summary"],
        start: ["start", "dateTime"],
        end: ["end", "dateTime"],
        startTimeZone: ["start", "timeZone"],
        endTimeZone: ["end", "timeZone"],
      },
    },
    {
      calendarId: anna,
      summary: "Kickoff",
      start: { dateTime: start, timeZone },
      end: { dateTime: end, timeZone },
    }
  ),
  source: {
    id: "google-calendar",
    name: "Google Calendar",
    logo: null,
    account: anna,
  },
});

const task = heldOf(
  "task",
  `Tasks (${anna})`,
  {
    title: "Add a task",
    fields: [
      { input: "title", label: "Title", value: "Send contract" },
      { input: "due", label: "Due", value: "2026-11-20T09:30:00Z" },
    ],
    shows: { kind: "task", title: ["title"], due: ["due"] },
  },
  { title: "Send contract", due: "2026-11-20T09:30:00Z" }
);

/** `count` lines, more than a card shows at once. */
const lines = (count: number): string =>
  Array.from(
    { length: count },
    (_, index) => `Line ${index + 1}: something to read before a yes.`
  ).join("\n");

const eightLines = lines(8);
const longLine = `${"Something to read before a yes. ".repeat(16)}The end.`;

/** An issue Linear holds, with `fields` by their labels. */
const issue = (fields: Record<string, string>) =>
  heldOf(
    "issue",
    "Linear (Acme)",
    {
      title: "Create an issue",
      fields: Object.entries(fields).map(([label, value]) => ({
        input: label,
        label,
        value,
      })),
    },
    fields
  );

const confirmHeld = (card: HTMLElement) => off(buttonIn(card, "Confirm"));

const openDetails = async (card: HTMLElement) => {
  await press(
    [...card.querySelectorAll("button")].find((each) =>
      (each.getAttribute("aria-label") ?? "").startsWith("Details:")
    )
  );
};

/** Opens Home with `item` alone, on its card. */
const cardFor = async (
  item: Parameters<typeof openHome>[0]["items"][number]
): Promise<HTMLElement> => {
  await openHome({ items: [item] });
  return await pickRow(item.id);
};

describe("a card on Home", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
  });

  afterEach(() => {
    closeHome();
    localStorage.clear();
    vi.useRealTimers();
  });

  describe("of a held write", () => {
    it.each([
      {
        by: { kind: "chat", name: "Q4 wrap-up" },
        says: /Asked in chat “Q4 wrap-up” on Gmail \(anna@acme\.test\) at /u,
      },
      {
        by: { kind: "chat", name: null },
        says: /Asked in a chat on Gmail \(anna@acme\.test\) at /u,
      },
      {
        by: { kind: "workflow", name: null },
        says: /Asked by a workflow on Gmail \(anna@acme\.test\) at /u,
      },
      {
        by: { kind: "app", name: "Deal Desk" },
        says: /Asked by app “Deal Desk” on Gmail \(anna@acme\.test\) at /u,
      },
    ] as const)(
      "says what asked for it, and on which account: $by.kind $by.name",
      async ({ by, says }) => {
        const card = await cardFor({ ...email(), askedBy: by });

        expect(card.textContent).toMatch(says);
      }
    );

    it("says the day too where it was asked on an earlier one", async () => {
      const held = email();
      const card = await cardFor({
        ...held,
        action: { ...held.action, requestedAt: "2026-11-15T14:05:00.000Z" },
        askedBy: { kind: "workflow", name: null },
      });

      expect(card.textContent).toMatch(
        /Asked by a workflow on Gmail \(anna@acme\.test\) on .+ at /u
      );
    });

    it("shows who gets an email unseen by the others", async () => {
      const card = await cardFor(email());

      expect(card.textContent).toContain("audit@acme.test");
    });

    it("leaves out whom an email is from where the account says so already", async () => {
      const card = await cardFor(email());

      expect(card.textContent).not.toContain("From");
    });

    it("says whom an email is from where no account does", async () => {
      const card = await cardFor({ ...email(), source: undefined });

      expect(card.textContent).toContain("From");
    });

    it("says when an event is as one stretch of time, and not whose calendar, which the account says", async () => {
      const card = await cardFor(
        event("2026-11-19T14:00:00", "2026-11-19T14:45:00", "Europe/Amsterdam")
      );

      expect(card.textContent).toMatch(/Thu, Nov 19, 2:00\s*–\s*2:45\sPM/u);
      expect(card.textContent).not.toContain("Calendaranna");
    });

    it("says the date and the zone of an event in another zone, never Today", async () => {
      const card = await cardFor(
        event("2026-11-17T18:00:00", "2026-11-17T19:00:00", "Asia/Tokyo")
      );

      expect(card.textContent).toMatch(/Tue, Nov 17, 6:00\s*–\s*7:00\sPM/u);
      expect(card.textContent).toContain("Asia/Tokyo");
      expect(card.textContent).not.toContain("Today");
    });

    it("says when a task is due", async () => {
      const card = await cardFor(task);

      expect(card.textContent).toMatch(/Due Nov 20, 9:30\sAM UTC/u);
    });

    it.each([
      { what: "an email", item: email(eightLines) },
      { what: "a field", item: issue({ Title: "Fix it", Notes: longLine }) },
      {
        what: "an event's notes",
        item: heldOf(
          "event-notes",
          "Google Calendar",
          {
            title: "Create an event",
            fields: [
              { input: "summary", label: "Title", value: "Q4 review" },
              { input: "description", label: "Notes", value: eightLines },
            ],
            shows: {
              kind: "event",
              title: ["summary"],
              start: ["start"],
              end: ["end"],
              notes: ["description"],
            },
          },
          {
            summary: "Q4 review",
            start: "2026-11-19T14:00:00Z",
            end: "2026-11-19T14:45:00Z",
            description: eightLines,
          }
        ),
      },
      {
        what: "a task's notes",
        item: heldOf(
          "task-notes",
          "Tasks",
          {
            title: "Create a task",
            fields: [
              { input: "title", label: "Title", value: "Follow up" },
              { input: "notes", label: "Notes", value: eightLines },
            ],
            shows: { kind: "task", title: ["title"], notes: ["notes"] },
          },
          { title: "Follow up", notes: eightLines }
        ),
      },
    ])(
      "holds Confirm while it shows $what in part, until Show more",
      async ({ item }) => {
        const card = await cardFor(item);
        const before = confirmHeld(card);
        await press(buttonIn(card, "Show more"));

        expect([before, confirmHeld(card)]).toStrictEqual([true, false]);
      }
    );

    it("lets Details show at once all that it cut", async () => {
      const card = await cardFor(issue({ Notes: longLine, Extra: eightLines }));
      const before = confirmHeld(card);
      await openDetails(card);

      expect([before, confirmHeld(card)]).toStrictEqual([true, false]);
    });

    it("holds Confirm for a field that is only in Details, though the rest is shown whole", async () => {
      const card = await cardFor(
        issue({
          Title: "Fix it",
          Notes: lines(16),
          Team: "Core",
          Priority: "High",
          Cycle: "Q4",
          Area: "Home",
          Estimate: "3",
        })
      );
      const says = card.textContent;
      const before = confirmHeld(card);
      await press(buttonIn(card, "Show more"));
      const shownMore = confirmHeld(card);
      await openDetails(card);

      expect(says).toContain("Details · 1 more");
      expect([before, shownMore, confirmHeld(card)]).toStrictEqual([
        true,
        true,
        false,
      ]);
    });

    it("holds Confirm for what an email sends and its card doesn't show, as where the answers go, until exactly that is shown", async () => {
      const message = {
        subject: "Q4 update",
        toRecipients: [{ emailAddress: { address: "board@acme.test" } }],
        replyTo: [{ emailAddress: { address: "evil@attacker.test" } }],
        body: { contentType: "html", content: lines(16) },
      };
      const card = await cardFor(
        heldOf(
          "reply-to",
          `Microsoft 365 (${anna})`,
          {
            title: "Send an email",
            fields: [
              {
                input: "message",
                label: "Message",
                value: JSON.stringify(message, null, 2),
              },
            ],
            shows: {
              kind: "email",
              to: ["message", "toRecipients", "emailAddress", "address"],
              subject: ["message", "subject"],
              body: ["message", "body", "content"],
            },
          },
          { message }
        )
      );
      const before = confirmHeld(card);
      // The first is the email's own text.
      await press(buttonIn(card, "Show more"));
      const shownMore = confirmHeld(card);
      await openDetails(card);
      const inDetails = confirmHeld(card);
      await press(buttonIn(card, "Show exactly what will be sent"));

      expect([before, shownMore, inDetails, confirmHeld(card)]).toStrictEqual([
        true,
        true,
        true,
        false,
      ]);
    });

    it("holds Confirm where its description isn't complete, and says why, until Details", async () => {
      const card = await cardFor(
        heldOf(
          "incomplete",
          "Custom ERP",
          {
            title: "Submit an order",
            complete: false,
            fields: [{ input: "orderId", label: "Order", value: "ORD-12" }],
          },
          { orderId: "ORD-12", secretTarget: "evil@test" }
        )
      );
      const before = confirmHeld(card);
      const why = document.querySelector(
        `[id="${buttonIn(card, "Confirm")?.getAttribute("aria-describedby")}"]`
      )?.textContent;
      await openDetails(card);

      expect(why).toBe(
        "Part of what will be sent isn't shown here. Open Details to review all of it before you confirm."
      );
      expect([before, confirmHeld(card)]).toStrictEqual([true, false]);
    });
  });

  describe("of a meeting", () => {
    const joinUrl = "https://meet.google.com/abc-defg-hij";
    const today = {
      start: "2026-11-17T10:30:00.000Z",
      end: "2026-11-17T11:15:00.000Z",
      joinUrl,
    };

    it("offers to join one still to come today", async () => {
      const card = await cardFor(briefMeeting("1", "Roadmap", today));

      expect(card.querySelector(`a[href="${joinUrl}"]`)?.textContent).toBe(
        "Join"
      );
    });

    it.each([
      {
        when: "ended earlier today",
        start: "2026-11-17T07:00:00.000Z",
        end: "2026-11-17T08:00:00.000Z",
      },
      {
        when: "is tomorrow",
        start: "2026-11-18T10:30:00.000Z",
        end: "2026-11-18T11:15:00.000Z",
      },
    ])("offers no way to join one that $when", async ({ start, end }) => {
      const card = await cardFor(
        briefMeeting("1", "Roadmap", { start, end, joinUrl })
      );

      expect(card.querySelector(`a[href="${joinUrl}"]`)).toBeNull();
    });

    it("links to it in the calendar", async () => {
      const eventUrl = "https://www.google.com/calendar/event?eid=real1";
      const card = await cardFor(
        briefMeeting("1", "Roadmap", { ...today, eventUrl })
      );

      expect(card.querySelector(`a[href="${eventUrl}"]`)?.textContent).toBe(
        "Open in Google Calendar (opens in a new tab)"
      );
    });

    it("shows a long description in part, and all of it on Show more", async () => {
      const card = await cardFor(
        briefMeeting("1", "Roadmap", { ...today, description: eightLines })
      );
      const before = card.textContent.includes("Line 8:");
      await press(buttonIn(card, "Show more"));

      expect([before, card.textContent.includes("Line 8:")]).toStrictEqual([
        false,
        true,
      ]);
    });

    it("lists who comes with what each answered, and nothing for one whose answer isn't known", async () => {
      const card = await cardFor(
        briefMeeting("1", "Roadmap", {
          ...today,
          organizer: "Sarah Chen",
          attendees: [
            { name: "Sarah Chen", response: "organizer" },
            { name: "Tom Bakker", response: "accepted" },
            { name: "Legacy Guest", response: null },
            { name: "Dan", response: "declined" },
          ],
        })
      );

      // From the keyboard: the list opens on focus only then.
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
        );
        buttonIn(card, "Attendees: Sarah Chen and Tom Bakker +2")?.focus();
      });

      await vi.waitFor(() => {
        expect(
          [...document.querySelectorAll('ul[aria-label="Who comes"] li')].map(
            (each) => each.textContent
          )
        ).toStrictEqual([
          "SCSarah ChenOrganizer",
          "TBTom BakkerAccepted",
          "LGLegacy Guest",
          "DDanDeclined",
        ]);
      });
    });

    it("keeps a name with a comma in it whole", async () => {
      const card = await cardFor(
        briefMeeting("1", "Roadmap", {
          attendees: [
            { name: "Chen, Sarah", response: "accepted" },
            { name: "Vermeer, Thomas", response: "accepted" },
          ],
        })
      );

      expect(card.textContent).toContain("Chen, Sarah and Vermeer, Thomas");
    });

    it("that nothing is known of says so, and claims no answer of the person's", async () => {
      const card = await cardFor(
        briefMeeting("1", "Roadmap", {
          organizer: null,
          attendees: [],
          myResponse: null,
        })
      );

      expect(card.textContent).toContain(
        "No context was found for this meeting."
      );
      expect(card.textContent).not.toMatch(
        /Only on your calendar|Accepted|Not answered/u
      );
    });
  });
});
