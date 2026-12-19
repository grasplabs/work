import { connectErrors } from "@grasp-os/shared/connect";
import { nextScheduledRun } from "@grasp-os/shared/workflows";

// The made-up mailbox and calendar a draft App's preview reads in place of
// anyone's own (sample-resources.ts): one small story, told the same by
// Google's and Microsoft's answers (sample-google.ts, sample-microsoft.ts),
// so the people who write are the people in the meetings. No one in it is
// real, and nothing in it comes from a client, the request or the person
// asking: every name says it is an example, and every address ends in
// `example.com` or `.example`, which nobody can own (RFC 2606, RFC 6761).
//
// Its moments move with the clock it is read by, so today always has
// meetings and the newest mail is always recent, while its IDs never
// change: a message opened later is the one that was listed. Mail is
// placed before the whole hour `now` falls in, meetings on the company's
// own wall clock.
//
// It holds on purpose what App code gets wrong: a conversation of thirty
// messages, a message without a subject, one without a body, one with only
// HTML, attachments, a meeting without a title, two at once, one that was
// cancelled, one all day, one over several days and one in another time
// zone.

/** When a mailbox is read, and the time zone its meetings are in. */
export interface SampleClock {
  readonly now: number;
  readonly timeZone: string;
}

/** Someone in the story. */
export interface SamplePerson {
  readonly name: string;
  readonly address: string;
}

const person = (name: string, address: string): SamplePerson => ({
  name,
  address,
});

/**
 * Whose mailbox and calendar it is: the same made-up address whichever the
 * App asks for, so no real address ever stands among made-up mail.
 */
export const sampleOwner = person("You Example", "you@example.com");

const kim = person("Kim Example", "kim@example.com");
const robin = person("Robin Example", "robin@example.com");
const alex = person("Alex Example", "alex@example.com");
const noor = person("Noor Sample", "noor@sample-supplies.example");
const jo = person("Jo Customer", "jo@sample-customer.example");
const desk = person("Example Travel", "desk@example-travel.example");
const insurer = person(
  "Placeholder Insurance",
  "renewals@placeholder-insurance.example"
);
const weekly = person("Example Weekly", "news@example-weekly.example");
const printer = person("Office Printer", "printer@example.com");
const tickets = person("Sample Helpdesk", "tickets@sample-helpdesk.example");

/** A file a message carries. */
export interface SampleFile {
  /** Its place in the message, which names it there. */
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** A message of the mailbox. */
export interface SampleMail {
  readonly id: string;
  readonly thread: string;
  readonly at: number;
  readonly from: SamplePerson;
  readonly to: readonly SamplePerson[];
  readonly cc: readonly SamplePerson[];
  readonly subject: string;
  /** What it says, as text; empty for one that is only its attachment. */
  readonly text: string;
  /** Sent as HTML alone, with no text beside it. */
  readonly htmlOnly: boolean;
  readonly folder: "inbox" | "sent" | "archive";
  readonly unread: boolean;
  readonly starred: boolean;
  readonly important: boolean;
  readonly category?: "promotions" | "updates";
  /** Filed under the mailbox's own label, `sampleLabel`. */
  readonly labelled: boolean;
  readonly files: readonly SampleFile[];
}

/** The one label the mailbox's owner made. */
export const sampleLabel = { id: "Label_sample_1", name: "Suppliers" };

/** How someone answered a meeting. */
type Answer = "accepted" | "tentative" | "declined" | "none";

/** When a meeting starts or ends: a moment, or, all day, a date alone. */
interface SampleSpan {
  readonly start: number;
  readonly end: number;
  /** Its dates (`2026-12-19`), the end's the day after its last. */
  readonly allDay?: { readonly start: string; readonly end: string };
}

/** A meeting in the calendar. */
export interface SampleMeeting extends SampleSpan {
  readonly id: string;
  /** Null for one nobody gave a title. */
  readonly title: string | null;
  readonly notes: string;
  readonly place: string | null;
  readonly timeZone: string;
  readonly organizer: SamplePerson;
  readonly guests: readonly {
    readonly person: SamplePerson;
    readonly answer: Answer;
  }[];
  readonly answer: Answer;
  readonly online: boolean;
  /** It leaves the person free. */
  readonly free: boolean;
  readonly cancelled: boolean;
  /** The series it is one of, if it repeats. */
  readonly series?: string;
}

/** The whole story: whose mailbox it is, its mail and its meetings. */
export interface SampleMailbox {
  readonly owner: SamplePerson;
  /** Newest first. */
  readonly mail: readonly SampleMail[];
  /** Earliest first. */
  readonly meetings: readonly SampleMeeting[];
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const encoder = new TextEncoder();

/** `date`, days after the date `now` falls on in `timeZone`, as `2026-12-19`. */
const dateIn = ({ now, timeZone }: SampleClock, days: number): string => {
  // `en-CA` writes a date as ISO 8601 does.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * day)
    .toISOString()
    .slice(0, "2026-12-19".length);
};

/**
 * How many days from today the `workdays`th working day from it is, before
 * it when negative: the story's people don't meet or deliver at weekends.
 * Today is today, whatever day it is, so a calendar always has something on.
 */
const daysTo = (clock: SampleClock, workdays: number): number => {
  const step = Math.sign(workdays);
  let days = 0;
  for (let left = Math.abs(workdays); left > 0;) {
    days += step;
    const weekday = new Date(dateIn(clock, days)).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      left -= 1;
    }
  }
  return days;
};

/** The moment it is `time` (`09:30`) on `date` in `timeZone`. */
const momentOf = (date: string, time: string, timeZone: string): number => {
  const [, month = "", dayOfMonth = ""] = date.split("-").map(Number);
  const [hours = "", minutes = ""] = time.split(":").map(Number);
  const moment = nextScheduledRun(
    { cron: `${minutes} ${hours} ${dayOfMonth} ${month} *`, timeZone },
    // Before that day has begun anywhere.
    new Date(Date.parse(`${date}T00:00:00Z`) - day)
  );
  if (moment === undefined) {
    throw new Error("A sample meeting's time never comes");
  }
  return moment.getTime();
};

/** The weekday of `date`, as a sentence names it: `Friday`. */
const weekdayOf = (date: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
  }).format(Date.parse(`${date}T00:00:00Z`));

/**
 * A one-page PDF that says `lines`, written out: its objects, then where
 * each one starts (ISO 32000-1, 7.5). Only for text of letters, digits and
 * plain punctuation, without parentheses, which would end its strings.
 */
const pdfOf = (lines: readonly string[]): Uint8Array => {
  const content = `BT /F1 12 Tf 72 760 Td 16 TL ${lines
    .map((line) => `(${line}) Tj T*`)
    .join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let file = "%PDF-1.4\n";
  const starts = objects.map((object, index) => {
    const start = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts
    .map((start) => `${String(start).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  return encoder.encode(`${file}startxref\n${table}\n%%EOF\n`);
};

/** A message as the story writes it down: what it leaves out is the usual. */
type Written = Pick<SampleMail, "id" | "from" | "subject" | "text"> & {
  /** How long before the clock's whole hour it arrived, in minutes. */
  readonly ago: number;
} & Partial<Omit<SampleMail, "at">>;

const written =
  (hourNow: number) =>
  ({ ago, ...mail }: Written): SampleMail => ({
    thread: `thread-${mail.id}`,
    at: hourNow - ago * minute,
    to: [sampleOwner],
    cc: [],
    htmlOnly: false,
    folder: mail.from === sampleOwner ? "sent" : "inbox",
    unread: false,
    starred: false,
    important: false,
    labelled: false,
    files: [],
    ...mail,
  });

/**
 * The long conversation with a supplier, oldest first: who wrote, how many
 * hours before the hour, and what.
 */
const orderThread: readonly (readonly [SamplePerson, number, string])[] = [
  [noor, 290, "Hello, here is our offer for the autumn order: 40 desk lamps."],
  [sampleOwner, 288, "Thanks, Noor. Can you also do 12 office chairs?"],
  [noor, 286, "Yes. Chairs take about three weeks, lamps one."],
  [kim, 284, "We need the chairs before the new colleagues start."],
  [noor, 266, "Understood. How many colleagues, and when do they start?"],
  [kim, 264, "Six, at the start of next month."],
  [sampleOwner, 262, "Then let us order 12 chairs and split the delivery."],
  [noor, 242, "Splitting is fine. Delivery costs go up by 45 euros."],
  [robin, 240, "That is fine for me, as long as it stays within budget."],
  [noor, 218, "The total is now 3,180 euros, delivery included."],
  [sampleOwner, 216, "Is there a discount if we also take the footrests?"],
  [noor, 214, "With 12 footrests I can take 5 percent off the chairs."],
  [kim, 212, "Nobody asked for footrests, I think."],
  [sampleOwner, 210, "Right, no footrests then."],
  [noor, 194, "Which colour for the chairs: grey or dark green?"],
  [kim, 192, "Green please!"],
  [robin, 190, "Grey goes better with the desks."],
  [sampleOwner, 170, "Let us do six of each."],
  [noor, 168, "Six grey, six green. I will update the order."],
  [noor, 146, "The factory is out of green until next month."],
  [kim, 144, "Then all grey, so we do not have to wait."],
  [sampleOwner, 142, "Agreed: 12 grey chairs, 40 lamps."],
  [noor, 122, "Confirmed. Where should the driver go?"],
  [sampleOwner, 120, "To the back entrance, Example Street 1."],
  [noor, 98, "Is there someone before nine in the morning?"],
  [kim, 96, "I am there from eight."],
  [noor, 74, "Good. The lamps left our warehouse today."],
  [sampleOwner, 50, "The lamps arrived, thank you. One box was dented."],
  [noor, 48, "Sorry about that! Send me a photo and I will replace it."],
  [sampleOwner, 26, "All lamps work, so no need. When do the chairs come?"],
];

const orderSubject = "Autumn order: chairs and lamps";
const orderFolk = [noor, sampleOwner, kim];

/** The mailbox's mail as `clock` has it, newest first. */
const mailOf = (clock: SampleClock): SampleMail[] => {
  const hourNow = Math.floor(clock.now / hour) * hour;
  const mail = written(hourNow);
  const next = weekdayOf(dateIn(clock, daysTo(clock, 1)));
  const later = weekdayOf(dateIn(clock, daysTo(clock, 2)));
  const order = orderThread.map(([from, hours, text], index) =>
    mail({
      id: `sample-order-${index + 1}`,
      thread: "sample-thread-order",
      from,
      to: orderFolk.filter((each) => each !== from),
      cc: from === robin ? [] : [robin],
      subject: index === 0 ? orderSubject : `Re: ${orderSubject}`,
      text,
      ago: hours * 60,
      labelled: true,
      folder: from === sampleOwner ? "sent" : "inbox",
    })
  );
  return [
    mail({
      id: "sample-order-last",
      thread: "sample-thread-order",
      from: noor,
      to: [sampleOwner, kim],
      cc: [robin],
      subject: `Re: ${orderSubject}`,
      text: `The chairs are on the truck for ${next}, between nine and eleven. Can someone sign for them? I will also bring it up in our call today.`,
      ago: 12,
      unread: true,
      important: true,
      labelled: true,
    }),
    mail({
      id: "sample-invoice",
      from: alex,
      subject: "Invoice 2044 needs your approval",
      text: `Hi,\n\nSample Supplies sent invoice 2044 for the lamps: 1,240.00 euros. Can you approve it by ${later}? Payment is due in 14 days.\n\nThanks,\nAlex`,
      ago: 55,
      unread: true,
      starred: true,
      important: true,
      files: [
        {
          id: "2",
          name: "invoice-2044.pdf",
          type: "application/pdf",
          bytes: pdfOf([
            "Sample Supplies - sample data, not a real invoice",
            "Invoice 2044",
            "40 desk lamps at 31.00 euros",
            "Total: 1,240.00 euros",
            "Due in 14 days",
          ]),
        },
      ],
    }),
    mail({
      id: "sample-trip",
      from: desk,
      subject: "Your trip to New York: please check the times",
      text: `Hello,\n\nYour itinerary is attached. The meeting on ${later} starts at 10:00 New York time. Reply before tomorrow evening if anything should change.\n\nExample Travel`,
      ago: 130,
      important: true,
      files: [
        {
          id: "2",
          name: "itinerary.csv",
          type: "text/csv",
          bytes: encoder.encode(
            "day,from,to,leaves,arrives\n1,Amsterdam,New York,10:40,12:55\n4,New York,Amsterdam,18:20,07:35\n"
          ),
        },
      ],
    }),
    mail({
      id: "sample-no-subject",
      from: kim,
      subject: "",
      text: "Can you call me when you have a minute? It is about the interview.",
      ago: 185,
      unread: true,
    }),
    mail({
      id: "sample-newsletter",
      from: weekly,
      subject: "This week: five ways to run shorter meetings",
      text: "Five ways to run shorter meetings\n\n1. Start on time.\n2. Write down what you want to decide.\n3. Invite fewer people.\n4. Stand up.\n5. Stop when you are done.\n\nYou get this because you signed up for Example Weekly.",
      ago: 310,
      htmlOnly: true,
      category: "promotions",
      unread: true,
    }),
    mail({
      id: "sample-question",
      from: jo,
      subject: "Where is my delivery?",
      text: "Hello,\n\nI ordered two sample boxes last week, order 1007, and nothing has arrived yet. Can you tell me when they come?\n\nKind regards,\nJo",
      ago: 1140,
      unread: true,
      important: true,
    }),
    mail({
      id: "sample-renewal",
      from: insurer,
      subject: "Your insurance ends next month: two options",
      text: "Dear customer,\n\nYour office insurance ends next month. You can renew it as it is for 480 euros a year, or take the wider cover for 560 euros. Tell us which you prefer before the end of the month.\n\nPlaceholder Insurance",
      ago: 1480,
      important: true,
    }),
    mail({
      id: "sample-scan",
      from: printer,
      subject: "Scan from the office printer",
      text: "",
      ago: 1620,
      files: [
        {
          id: "1",
          name: "scan-0007.pdf",
          type: "application/pdf",
          bytes: pdfOf([
            "Sample data, not a real document",
            "Signed delivery note, order 1006",
          ]),
        },
      ],
    }),
    mail({
      id: "sample-ticket",
      from: tickets,
      subject: "[Ticket 318] Password reset: solved",
      text: "Ticket 318 was solved by Sample Helpdesk. Reply to open it again.",
      ago: 1700,
      category: "updates",
    }),
    mail({
      id: "sample-budget",
      from: robin,
      to: [sampleOwner, alex],
      cc: [kim],
      subject: "Budget for next year",
      text: "Hi both,\n\nThanks for yesterday. Two things are still open: the training budget, and whether we replace the laptops in spring or in autumn. Could you each send me your view this week?\n\nRobin",
      ago: 2760,
    }),
    mail({
      id: "sample-budget-answer",
      thread: "thread-sample-budget",
      from: sampleOwner,
      to: [robin],
      cc: [alex],
      subject: "Re: Budget for next year",
      text: "Hi Robin,\n\nI would replace the laptops in spring: four of them no longer get updates. I will send the training numbers later.",
      ago: 2640,
    }),
    mail({
      id: "sample-jo-answered",
      from: sampleOwner,
      to: [jo],
      subject: "Your order 1006",
      text: "Hello Jo,\n\nYour order 1006 was delivered this morning. Thank you for ordering with us.",
      ago: 7260,
    }),
    mail({
      id: "sample-candidate",
      from: kim,
      subject: "Notes on the candidate for office assistant",
      text: "I liked the first talk: clear, friendly, asked good questions. Two points to check in the interview: working on Fridays, and experience with the order system.",
      ago: 4400,
    }),
    mail({
      id: "sample-terms",
      from: insurer,
      subject: "Changes to our terms",
      text: "We changed our terms. Nothing changes for your current insurance. You do not have to do anything.",
      ago: 20_200,
      category: "updates",
      folder: "archive",
    }),
    mail({
      id: "sample-party",
      from: robin,
      to: [sampleOwner, kim, alex],
      subject: "Team dinner: which evening suits you?",
      text: "Shall we go for a team dinner next month? Tell me which evenings do not work for you.",
      ago: 30_300,
      folder: "archive",
    }),
    ...order,
  ].toSorted((a, b) => b.at - a.at);
};

/** A meeting as the story writes it down. */
type Planned = Pick<SampleMeeting, "id" | "title"> & {
  /** Working days from today. */
  readonly on: number;
  /** From and until, `[09:30, 10:00]`, or for how many days, all day. */
  readonly when: readonly [string, string] | number;
} & Partial<Omit<SampleMeeting, "start" | "end" | "allDay">>;

const spanOf = (
  clock: SampleClock,
  { on, when, timeZone = clock.timeZone }: Planned
): SampleSpan => {
  const days = daysTo(clock, on);
  const start = dateIn(clock, days);
  if (typeof when === "number") {
    const end = dateIn(clock, days + when);
    return {
      start: momentOf(start, "00:00", timeZone),
      end: momentOf(end, "00:00", timeZone),
      allDay: { start, end },
    };
  }
  return {
    start: momentOf(start, when[0], timeZone),
    end: momentOf(start, when[1], timeZone),
  };
};

/** The calendar's meetings as `clock` has them, earliest first. */
const meetingsOf = (clock: SampleClock): SampleMeeting[] => {
  const planned: readonly Planned[] = [
    ...[-10, -5, 0, 5, 10].map((on, index): Planned => ({
      id: `sample-catch-up-${index + 1}`,
      title: "Team catch-up",
      notes: "What is everyone working on, and who needs help?",
      on,
      when: ["09:30", "10:00"],
      organizer: robin,
      guests: [
        { person: robin, answer: "accepted" },
        { person: kim, answer: "accepted" },
        { person: alex, answer: on < 0 ? "declined" : "none" },
      ],
      online: true,
      series: "sample-catch-up",
    })),
    {
      id: "sample-supplier-call",
      title: "Call with Sample Supplies about the autumn order",
      notes: "Chairs: when do they arrive, and who signs?",
      on: 0,
      when: ["11:00", "11:45"],
      guests: [
        { person: noor, answer: "accepted" },
        { person: kim, answer: "tentative" },
      ],
      online: true,
    },
    {
      id: "sample-interview",
      title: "Interview: office assistant",
      notes: "Kim's notes are in your mail.",
      on: 0,
      when: ["11:30", "12:15"],
      place: "Meeting room 2",
      organizer: kim,
      guests: [{ person: kim, answer: "accepted" }],
      answer: "none",
    },
    { id: "sample-untitled", title: null, on: 0, when: ["15:00", "16:00"] },
    {
      id: "sample-leave",
      title: "Alex on leave",
      on: 1,
      when: 1,
      organizer: alex,
      free: true,
    },
    {
      id: "sample-renewal-talk",
      title: "Insurance: which option do we take?",
      notes: "Renew as it is for 480 euros a year, or wider cover for 560.",
      on: 1,
      when: ["10:00", "10:30"],
      guests: [{ person: alex, answer: "declined" }],
    },
    {
      id: "sample-new-york",
      title: "Quarterly review with Example Travel, New York",
      notes: "Starts at 10:00 in New York.",
      place: "Example Travel, New York",
      on: 2,
      when: ["10:00", "11:30"],
      timeZone: "America/New_York",
      organizer: desk,
      guests: [
        { person: desk, answer: "accepted" },
        { person: robin, answer: "accepted" },
      ],
      online: true,
    },
    {
      id: "sample-cancelled",
      title: "Workshop: new order system",
      on: 3,
      when: ["13:00", "16:00"],
      organizer: kim,
      guests: [{ person: kim, answer: "accepted" }],
      cancelled: true,
    },
    {
      id: "sample-fair",
      title: "Example Trade Fair",
      place: "Example Hall",
      on: 5,
      when: 3,
    },
    {
      id: "sample-budget-talk",
      title: "Budget for next year",
      on: -2,
      when: ["14:00", "15:00"],
      place: "Meeting room 1",
      organizer: robin,
      guests: [
        { person: robin, answer: "accepted" },
        { person: alex, answer: "accepted" },
      ],
    },
  ];
  return planned
    .map(({ on, when, ...meeting }): SampleMeeting => ({
      notes: "",
      place: null,
      timeZone: clock.timeZone,
      organizer: sampleOwner,
      guests: [],
      answer: "accepted",
      online: false,
      free: false,
      cancelled: false,
      ...meeting,
      ...spanOf(clock, { ...meeting, on, when }),
    }))
    .toSorted((a, b) => a.start - b.start);
};

/** The made-up mailbox and calendar as `clock` has them. */
export const sampleMailbox = (clock: SampleClock): SampleMailbox => ({
  owner: sampleOwner,
  mail: mailOf(clock),
  meetings: meetingsOf(clock),
});

/** Where a link into the made-up mailbox leads: nowhere, on an example site. */
export const sampleLink = (
  kind: "mail" | "event" | "meeting",
  id: string
): string => `https://example.com/sample/${kind}/${id}`;

const escapes: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/** What `mail` says, as the HTML it was sent with. */
export const htmlOf = ({ text }: Pick<SampleMail, "text">): string =>
  `<html><body>${text
    .split("\n\n")
    .map(
      (paragraph) =>
        `<p>${paragraph
          .replaceAll(/[&<>"]/gu, (character) => escapes[character] ?? "")
          .replaceAll("\n", "<br>")}</p>`
    )
    .join("")}</body></html>`;

/** The first `length` characters of what `mail` says, on one line. */
export const previewOf = (
  { text }: Pick<SampleMail, "text">,
  length: number
): string => text.replaceAll(/\s+/gu, " ").trim().slice(0, length).trim();

/**
 * How a request the real tool would fail is refused: as that tool's failure
 * reaches core from connect.
 */
export const sampleRefusal = () =>
  connectErrors.create("connect.action_failed");

/** The sample `id` names among `all`; refused as an ID nobody gave. */
export const namedIn = <Named extends { readonly id: string }>(
  all: readonly Named[],
  id: string
): Named => {
  const found = all.find((each) => each.id === id);
  if (found === undefined) {
    throw sampleRefusal();
  }
  return found;
};

/** One page of `all`, from `start`, and where the next one starts, if any. */
export const pageFrom = <Item>(
  all: readonly Item[],
  start: number,
  size: number
): { items: Item[]; next: number | null } => ({
  items: all.slice(start, start + size),
  next: start + size < all.length ? start + size : null,
});
