import { you } from "./company.ts";
import { playbookOf, ruleOf } from "./playbooks.ts";
import type {
  Cite,
  Entry,
  Grant,
  Rule,
  SharedFile,
  Teammate,
} from "./teammates.ts";

// The teammates the made-up company of `/agents-look` has at work, each with
// its thread. Times are minutes before now, so the page reads the same on
// any day.

/** `minutes` before `now`, as the page is given times. */
export const ago = (now: Date, minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

const hour = 60;
const day = 24 * hour;

const brain: Grant = {
  id: "brain",
  kind: "brain",
  name: "Company Brain",
  reach: "Reads what everyone at Acme may read",
};

const calendarOf = (name: string): Grant => ({
  id: "calendar",
  kind: "calendar",
  name: `${name}’s calendar`,
  reach: "Sees free or busy, never what a meeting is about",
});

const mailbox = (name: string): Grant => ({
  id: "mail",
  kind: "mail",
  name,
  reach: "Reads and answers mail sent to this address",
});

/** What a new teammate is given to read, by its owner's first name. */
export const firstGrants = (owner: string): readonly Grant[] => [
  brain,
  calendarOf(owner),
];

const cite = (
  id: string,
  kind: Cite["kind"],
  says: string,
  where: string,
  from: string
): Cite => ({ id, kind, says, where, from, words: "" });

/** A teammate as it is as the page opens; what waits and how it looks follow from the rest. */
export type Seed = Omit<Teammate, "address" | "mood" | "waiting"> & {
  starts?: "working" | "paused";
};

const asks = { sends: false, external: false };
const tellsColleagues = { sends: true, external: false };
const sendsAll = { sends: true, external: true };

const guess = ruleOf("guess", "Never guess. If the Brain doesn’t know, ask.");

/** What each thread and playbook is written with, at `now`. */
const pens = (now: Date) => {
  let made = 0;
  const base = (minutes: number) => {
    made += 1;
    return { id: `seed-${made}`, at: ago(now, minutes) };
  };
  return {
    says: (
      minutes: number,
      text: string,
      more: { cites?: readonly Cite[]; file?: SharedFile } = {}
    ): Entry => ({
      ...base(minutes),
      kind: "said",
      from: "teammate",
      text,
      ...more,
    }),
    asked: (minutes: number, text: string): Entry => ({
      ...base(minutes),
      kind: "said",
      from: "you",
      text,
    }),
    passed: (
      minutes: number,
      way: "to" | "from",
      teammate: string,
      what: string
    ): Entry => ({ ...base(minutes), kind: "handoff", way, teammate, what }),
    book: (name: string, by: string, rules: readonly Rule[]) =>
      playbookOf(name, rules, { at: (minutes) => ago(now, minutes), by }),
  };
};

type Pens = ReturnType<typeof pens>;

const chief = ({ says, asked, passed, book }: Pens): Seed => ({
  id: "chief-of-staff",
  name: "Chief of Staff",
  look: { shape: "orb", hue: "violet" },
  owns: "Your day, from first brief to last",
  owner: you,
  primary: true,
  cadence: "active",
  line: "Your kickoff moved to 3:00 PM",
  trust: tellsColleagues,
  generation: 4,
  playbook: book("How I run your day", "Ruben", [
    ruleOf("open", "Start with what only you can decide."),
    ruleOf("length", "Keep every brief under six lines."),
    guess,
  ]),
  routines: [
    {
      id: "brief",
      name: "Morning briefing",
      when: "Every day at 8:00 AM",
      on: true,
    },
    {
      id: "cleanup",
      name: "Calendar cleanup",
      when: "Weekdays at 6:00 PM",
      on: true,
    },
    {
      id: "week",
      name: "Weekly team update",
      when: "Fridays at 4:00 PM",
      on: false,
    },
  ],
  grants: [brain, calendarOf("Ruben"), mailbox("Ruben’s inbox")],
  runs: [
    {
      id: "brief",
      name: "Morning briefing",
      line: "Done before you start",
      steps: [
        { text: "8:00 AM", own: false },
        { text: "Reads your day", own: true },
        { text: "Writes to you", own: true },
      ],
    },
  ],
  stepOf: [
    {
      id: "customer",
      name: "New customer kickoff",
      line: "Step 2 is Chief of Staff",
      steps: [
        { text: "A quote is signed", own: false },
        { text: "Plans the kickoff", own: true },
        { text: "Invites go out", own: false },
      ],
    },
  ],
  screen: {
    kind: "calendar",
    now: "Moved the Brightwater kickoff to 3:00 PM",
    days: [
      {
        name: "Mon",
        blocks: [
          { id: "m1", name: "Team", at: 1, long: 2 },
          { id: "m2", name: "Hiring", at: 8, long: 3 },
        ],
      },
      {
        name: "Tue",
        blocks: [
          { id: "t1", name: "Sales", at: 3, long: 3 },
          { id: "t2", name: "Prep", at: 9, long: 2, own: true },
        ],
      },
      {
        name: "Wed",
        blocks: [
          { id: "w1", name: "Board", at: 0, long: 3 },
          { id: "w2", name: "Kickoff", at: 10, long: 3, own: true, live: true },
        ],
      },
      {
        name: "Thu",
        blocks: [
          { id: "h1", name: "Focus", at: 1, long: 4, own: true },
          { id: "h2", name: "Finance", at: 8, long: 2 },
        ],
      },
      {
        name: "Fri",
        blocks: [
          { id: "f1", name: "Demo", at: 2, long: 2 },
          { id: "f2", name: "Update", at: 11, long: 2, own: true },
        ],
      },
    ],
  },
  thread: [
    says(
      7 * hour,
      "Morning, Ruben. Three things today: the Brightwater kickoff at 2:00 PM, the board numbers to read, and one reply only you can approve."
    ),
    passed(
      7 * hour - 1,
      "to",
      "inbox-triage",
      "Femke’s question before she signs"
    ),
    asked(6 * hour + 40, "Great. Can you get me ready for the kickoff?"),
    says(
      6 * hour + 35,
      "From last week’s call notes: they care most about response times, and want to be live before March. Both are on top of the agenda.",
      {
        cites: [
          cite(
            "notes",
            "brain",
            "Brightwater call notes",
            "Brain · Customers",
            "the call on Thursday"
          ),
          cite(
            "channel",
            "channel",
            "#brightwater",
            "Slack",
            "messages since Monday"
          ),
        ],
        file: { name: "Kickoff Agenda.pdf", about: "12 pages · 1.2 MB" },
      }
    ),
    asked(48, "Perfect. Can we start an hour later?"),
    says(46, "Done. Everyone is free at 3:00 PM, and the invite says so now.", {
      cites: [
        cite(
          "slot",
          "calendar",
          "Wednesday 3:00 PM",
          "Calendar",
          "five calendars, free or busy only"
        ),
      ],
    }),
  ],
});

const inbox = ({ says, asked, passed, book }: Pens): Seed => ({
  id: "inbox-triage",
  name: "Inbox Triage",
  look: { shape: "squircle", hue: "cobalt" },
  owns: "Every customer email",
  owner: you,
  primary: false,
  cadence: "active",
  line: "Inbox at zero",
  trust: asks,
  generation: 2,
  playbook: book("How we answer customers", "Ruben", [
    ruleOf(
      "open",
      "Open with",
      "Thanks for your message, here is your answer right away."
    ),
    ruleOf("sort", "Pass on anything about a contract or a complaint."),
    guess,
    ruleOf("close", "End with", "Let me know what you think."),
  ]),
  routines: [
    {
      id: "morning",
      name: "Morning sort",
      when: "Weekdays at 8:00 AM",
      on: true,
    },
    {
      id: "cleanup",
      name: "Inbox cleanup",
      when: "Weekdays at 6:00 PM",
      on: true,
    },
    {
      id: "digest",
      name: "Newsletter digest",
      when: "Sundays at 10:00 AM",
      on: false,
    },
  ],
  grants: [brain, calendarOf("Ruben"), mailbox("Shared inbox")],
  runs: [
    {
      id: "morning",
      name: "Morning inbox sort",
      line: "Stops once the inbox is empty",
      steps: [
        { text: "8:00 AM", own: false },
        { text: "Sorts and drafts", own: true },
        { text: "You say yes", own: false },
      ],
    },
  ],
  stepOf: [
    {
      id: "contact",
      name: "Website contact form",
      line: "Step 1 is Inbox Triage",
      steps: [
        { text: "Reads the form", own: true },
        { text: "Goes to the right team", own: false },
      ],
    },
  ],
  screen: {
    kind: "list",
    name: "Inbox",
    now: "Holding the reply to Femke for your yes",
    rows: [
      {
        id: "1",
        name: "Femke Aalbers",
        about: "Question before we sign",
        end: "Your yes",
        state: "live",
      },
      {
        id: "2",
        name: "Hugo Maas",
        about: "Invoice 2026-114",
        end: "Passed on",
        state: "done",
      },
      {
        id: "3",
        name: "Joris van der Meer",
        about: "Adding 12 seats",
        end: "Answered",
        state: "done",
      },
      {
        id: "4",
        name: "The Weekly Pallet",
        about: "This week in logistics",
        end: "Archived",
        state: "done",
      },
    ],
  },
  thread: [
    says(
      21 * hour,
      "Inbox at zero. I answered 9 emails, passed on 2 and archived 31 newsletters."
    ),
    asked(20 * hour + 50, "Love it. What did you pass on?"),
    passed(
      20 * hour + 49,
      "to",
      "invoice-collector",
      "Osprey asks for more time on invoice 2026-114"
    ),
    says(
      20 * hour + 48,
      "An invoice question, to Ilse’s Invoice Collector. And a complaint about a late delivery, to Maya."
    ),
    says(
      33,
      "Femke at Brightwater has one question before she signs, and asks for a call. My answer is ready."
    ),
  ],
});

const outreach = ({ says, asked, book }: Pens): Seed => ({
  id: "partner-outreach",
  name: "Partner Outreach",
  look: { shape: "triangle", hue: "tangerine" },
  owns: "First emails to new partners",
  owner: you,
  primary: false,
  cadence: "active",
  line: "Four partners worth an email",
  trust: asks,
  generation: 1,
  playbook: book("How we write to partners", "Ruben", [
    ruleOf(
      "open",
      "Open with",
      "We haven’t met yet, so I will keep this short."
    ),
    ruleOf("proof", "Say why them, in one line."),
    guess,
    ruleOf("close", "End with", "Is that worth a short call?"),
  ]),
  routines: [
    {
      id: "search",
      name: "Partner search",
      when: "Mondays at 9:00 AM",
      on: true,
    },
    { id: "nudge", name: "Second email", when: "After 5 quiet days", on: true },
  ],
  grants: [brain, calendarOf("Ruben"), mailbox("Partner mailbox")],
  runs: [
    {
      id: "first",
      name: "First email, then a nudge",
      line: "Stops as soon as they answer",
      steps: [
        { text: "Finds a partner", own: true },
        { text: "You say yes", own: false },
        { text: "Nudges after 5 days", own: true },
      ],
    },
  ],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Partners",
    now: "Holding the first email for your yes",
    rows: [
      {
        id: "1",
        name: "Ada Lindqvist",
        about: "Lindqvist AB, Stockholm",
        end: "Your yes",
        state: "live",
      },
      {
        id: "2",
        name: "Nordic Desk",
        about: "Oslo",
        end: "Next",
        state: "next",
      },
      {
        id: "3",
        name: "Havn Systems",
        about: "Aarhus",
        end: "Next",
        state: "next",
      },
      {
        id: "4",
        name: "Kuusi Oy",
        about: "Helsinki",
        end: "Next",
        state: "next",
      },
    ],
  },
  thread: [
    says(
      3 * hour,
      "I found 12 partners in the Nordics that fit. Four are worth a first email this week.",
      {
        cites: [
          cite(
            "partners",
            "brain",
            "Who makes a good partner",
            "Brain · Sales",
            "the last eight partner deals"
          ),
        ],
      }
    ),
    asked(2 * hour + 40, "Go ahead. Keep it short and human."),
    says(
      96,
      "Here is the first. The other three wait until you have seen this one."
    ),
  ],
});

const meetings = ({ says, asked, passed, book }: Pens): Seed => ({
  id: "meeting-prep",
  name: "Meeting Prep",
  look: { shape: "cloud", hue: "amber" },
  owns: "A brief before every meeting",
  owner: you,
  primary: false,
  cadence: "daily",
  line: "Reading up for Thursday’s finance call",
  starts: "working",
  trust: asks,
  generation: 1,
  playbook: book("How we prepare a meeting", "Ruben", [
    ruleOf("who", "Say who joins, and what they asked last time."),
    ruleOf("length", "Keep it to one page."),
    guess,
  ]),
  routines: [
    {
      id: "evening",
      name: "Briefs for tomorrow",
      when: "Every day at 5:00 PM",
      on: true,
    },
    {
      id: "notes",
      name: "Notes after a call",
      when: "When a meeting ends",
      on: true,
    },
  ],
  grants: [brain, calendarOf("Ruben")],
  runs: [
    {
      id: "brief",
      name: "Brief before a meeting",
      line: "Starts a day ahead",
      steps: [
        { text: "Meeting tomorrow", own: false },
        { text: "Reads up", own: true },
        { text: "Writes the brief", own: true },
      ],
    },
  ],
  stepOf: [],
  screen: {
    kind: "flow",
    now: "Reading last quarter’s numbers",
    steps: [
      { id: "1", name: "Finance call", state: "done" },
      { id: "2", name: "Reads past notes", state: "done" },
      { id: "3", name: "Reads the numbers", state: "live" },
      { id: "4", name: "Writes your brief", state: "next" },
    ],
  },
  thread: [
    says(
      22 * hour,
      "Your board call brief is ready. Eva will ask about margins, as she did last time.",
      { file: { name: "Board call brief.pdf", about: "1 page · 84 KB" } }
    ),
    asked(21 * hour + 30, "That saved me an hour. Thanks!"),
    passed(
      5 * hour,
      "from",
      "chief-of-staff",
      "Get ready for Thursday’s finance call"
    ),
    says(5 * hour - 2, "On it. You have the brief at five o’clock."),
  ],
});

const weekly = ({ says, asked, book }: Pens): Seed => ({
  id: "weekly-update",
  name: "Weekly Update",
  look: { shape: "pill", hue: "mint" },
  owns: "One honest update every Friday",
  owner: you,
  primary: false,
  cadence: "weekly",
  line: "Collecting this week’s wins",
  trust: tellsColleagues,
  generation: 1,
  playbook: book("How we write the update", "Ruben", [
    ruleOf("open", "Start with the number that moved most."),
    ruleOf("length", "Keep it readable in two minutes."),
    guess,
  ]),
  routines: [
    {
      id: "friday",
      name: "Weekly team update",
      when: "Fridays at 4:00 PM",
      on: true,
    },
  ],
  grants: [brain],
  runs: [],
  stepOf: [
    {
      id: "month",
      name: "Month in review",
      line: "Step 1 is Weekly Update",
      steps: [
        { text: "Gathers four updates", own: true },
        { text: "Eva checks it", own: false },
      ],
    },
  ],
  screen: {
    kind: "flow",
    now: "Collecting wins until Friday",
    steps: [
      { id: "1", name: "Collects wins", state: "live" },
      { id: "2", name: "Writes the update", state: "next" },
      { id: "3", name: "Sends it to everyone", state: "next" },
    ],
  },
  thread: [
    says(
      5 * day,
      "Friday’s update went to 14 people, and 12 have read it. The Brightwater news was the favourite.",
      { file: { name: "Weekly update.pdf", about: "2 pages · 210 KB" } }
    ),
    asked(5 * day - 20, "Nice. Put the new hires on top next week."),
    says(5 * day - 21, "Noted. Yara’s team starts with two."),
  ],
});

const nights = ({ says, asked, book }: Pens): Seed => ({
  id: "night-shift",
  name: "Night Shift",
  look: { shape: "oval", hue: "slate" },
  owns: "Urgent mail after six",
  owner: you,
  primary: false,
  cadence: "daily",
  line: "Off until you wake it",
  starts: "paused",
  trust: asks,
  generation: 2,
  playbook: book("What counts as urgent", "Ruben", [
    ruleOf("urgent", "Urgent means a customer can’t work."),
    guess,
  ]),
  routines: [
    {
      id: "watch",
      name: "Evening watch",
      when: "Every day from 6:00 PM",
      on: true,
    },
  ],
  grants: [brain, mailbox("Shared inbox")],
  runs: [],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Last night",
    now: "Nothing while it sleeps",
    rows: [
      {
        id: "1",
        name: "Server alert",
        about: "Solved by itself",
        end: "02:14",
        state: "done",
      },
      {
        id: "2",
        name: "Van der Meer",
        about: "Could wait till morning",
        end: "23:40",
        state: "done",
      },
    ],
  },
  thread: [
    says(2 * day, "A quiet night. Two emails came in, and neither needed you."),
    asked(2 * day - 30, "Take a few days off. We are closed."),
    says(2 * day - 31, "Good night. Wake me when you need me."),
  ],
});

const quotes = ({ says, book }: Pens): Seed => ({
  id: "quotes",
  name: "Quotes & Follow-up",
  look: { shape: "drop", hue: "coral" },
  owns: "Quotes that went quiet",
  owner: "sophie",
  primary: true,
  cadence: "active",
  line: "Watching 6 open quotes",
  trust: sendsAll,
  generation: 6,
  playbook: book("How we follow up a quote", "Sophie", [
    ruleOf("open", "Open with", "I wanted to see how our quote landed."),
    ruleOf("price", "Take prices from the price book, never from an email."),
    ruleOf("stop", "Stop as soon as the customer says no."),
  ]),
  routines: [
    { id: "quiet", name: "Quiet quotes", when: "After 4 days", on: true },
    { id: "recap", name: "Quote recap", when: "Fridays at 4:00 PM", on: true },
  ],
  grants: [brain, calendarOf("Sophie"), mailbox("Sales mailbox")],
  runs: [],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Open quotes",
    now: "Watching 6 open quotes",
    rows: [
      {
        id: "1",
        name: "Noordkade Customs",
        about: "4 days quiet",
        end: "Today",
        state: "live",
      },
      {
        id: "2",
        name: "Kestrel",
        about: "2 days quiet",
        end: "Thursday",
        state: "next",
      },
      {
        id: "3",
        name: "Halden Optics",
        about: "They answered",
        end: "Stopped",
        state: "done",
      },
    ],
  },
  thread: [
    says(
      2 * day,
      "Hi Ruben, I work for Sophie. Ask me how any quote stands, and I will tell you."
    ),
  ],
});

const radar = ({ says, book }: Pens): Seed => ({
  id: "account-radar",
  name: "Account Radar",
  look: { shape: "hex", hue: "leaf" },
  owns: "Customers who go quiet",
  owner: "daan",
  primary: true,
  cadence: "daily",
  line: "Watching 38 accounts",
  trust: asks,
  generation: 2,
  playbook: book("What a quiet account looks like", "Daan", [
    ruleOf("quiet", "Two weeks without a login is quiet."),
    guess,
  ]),
  routines: [
    {
      id: "scan",
      name: "Account scan",
      when: "Every day at 7:00 AM",
      on: true,
    },
  ],
  grants: [brain, calendarOf("Daan")],
  runs: [],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Accounts",
    now: "Checking who went quiet",
    rows: [
      {
        id: "1",
        name: "Calder",
        about: "9 days quiet",
        end: "Looking",
        state: "live",
      },
      {
        id: "2",
        name: "Marlow",
        about: "Busier than ever",
        end: "Fine",
        state: "done",
      },
    ],
  },
  thread: [
    says(
      2 * day,
      "Hi Ruben, I work for Daan. I keep an eye on 38 accounts, and say so when one goes quiet."
    ),
  ],
});

const collector = ({ says, passed, book }: Pens): Seed => ({
  id: "invoice-collector",
  name: "Invoice Collector",
  look: { shape: "pill", hue: "espresso" },
  owns: "Unpaid invoices",
  owner: "ilse",
  primary: true,
  cadence: "daily",
  line: "Watching 4 unpaid invoices",
  trust: asks,
  generation: 3,
  playbook: book("How we chase an invoice", "Ilse", [
    ruleOf("kind", "Stay friendly. Most late payers forgot."),
    ruleOf("extra", "Give 14 extra days at most, and only once."),
  ]),
  routines: [
    {
      id: "chase",
      name: "Friendly reminders",
      when: "Weekdays at 10:00 AM",
      on: true,
    },
  ],
  grants: [brain, mailbox("Finance mailbox")],
  runs: [],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Invoices",
    now: "Giving Osprey 14 more days",
    rows: [
      {
        id: "1",
        name: "Osprey",
        about: "2026-114",
        end: "€4,200",
        state: "live",
      },
      {
        id: "2",
        name: "Tern",
        about: "2026-109",
        end: "€1,150",
        state: "next",
      },
      { id: "3", name: "Juno", about: "2026-101", end: "Paid", state: "done" },
    ],
  },
  thread: [
    says(
      2 * day,
      "Hi Ruben, I work for Ilse. Pass me any question about an invoice, and I pick it up."
    ),
    passed(
      20 * hour + 49,
      "from",
      "inbox-triage",
      "Osprey asks for more time on invoice 2026-114"
    ),
    says(
      20 * hour + 40,
      "Got it. Osprey has 14 more days, as our policy allows."
    ),
  ],
});

const tickets = ({ says, book }: Pens): Seed => ({
  id: "ticket-sorter",
  name: "Ticket Sorter",
  look: { shape: "orb", hue: "rose" },
  owns: "New support tickets",
  owner: "maya",
  primary: true,
  cadence: "active",
  line: "Sorting 3 new tickets",
  starts: "working",
  trust: tellsColleagues,
  generation: 2,
  playbook: book("How we sort a ticket", "Maya", [
    ruleOf("urgent", "A customer who can’t work goes first."),
    guess,
  ]),
  routines: [
    { id: "sort", name: "Ticket sort", when: "Every 10 minutes", on: true },
  ],
  grants: [brain, mailbox("Support mailbox")],
  runs: [],
  stepOf: [],
  screen: {
    kind: "list",
    name: "Tickets",
    now: "Sorting 3 new tickets",
    rows: [
      {
        id: "1",
        name: "Can’t sign in",
        about: "Juno",
        end: "First",
        state: "live",
      },
      {
        id: "2",
        name: "Export is slow",
        about: "Tern",
        end: "Next",
        state: "next",
      },
    ],
  },
  thread: [
    says(
      2 * day,
      "Hi Ruben, I work for Maya. I read every new ticket, and put the most urgent on top."
    ),
  ],
});

/** Everyone's teammates, the person's own first. */
export const teammatesAt = (now: Date): Seed[] => {
  const write = pens(now);
  return [
    chief,
    inbox,
    outreach,
    meetings,
    weekly,
    nights,
    quotes,
    radar,
    collector,
    tickets,
  ].map((each) => each(write));
};
