import { company, mailDomain, you } from "./company.ts";
import { playbookOf, ruleOf } from "./playbooks.ts";
import type {
  Cite,
  DisclosurePolicy,
  Entry,
  Grant,
  Look,
  Mail,
  Proposal,
  Routine,
  Rule,
  SharedFile,
  Step,
  Playbook,
  TrustMode,
} from "./teammates.ts";

// The teammates the made-up company of `/agents-look` has at work, each with
// its thread. Times are minutes before now, so the page reads the same on
// any day.

/** `minutes` before `now`, as the page is given times. */
export const ago = (now: Date, minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

const hour = 60;
const day = 24 * hour;

/** A teammate as it is as the page opens; what waits and how it looks follow from the rest. */
export interface Seed {
  id: string;
  name: string;
  chief?: boolean;
  look: Look;
  role: string;
  owner: string;
  handle: string;
  line: string;
  starts?: "working" | "paused";
  mode: TrustMode;
  policy: DisclosurePolicy;
  /** Drafts approved unchanged before those its thread still shows. */
  approved: number;
  playbook: Playbook;
  routines: readonly Routine[];
  grants: readonly Grant[];
  thread: readonly Entry[];
  /** Who else may read its desk, without deciding anything there. */
  readers?: readonly string[];
}

const brain: Grant = {
  id: "brain",
  kind: "brain",
  name: "Company Brain",
  reach: `Reads what everyone at ${company} may read`,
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

const connector = (name: string, reach: string): Grant => ({
  id: `connector-${name}`,
  kind: "connector",
  name,
  reach,
});

/** What a new teammate is given, by its owner's first name. */
export const firstGrants = (
  owner: string,
  address: string
): readonly Grant[] => [brain, calendarOf(owner), mailbox(address)];

const cite = (
  id: string,
  kind: Cite["kind"],
  says: string,
  where: string,
  from: string
): Cite => ({ id, kind, says, where, from, words: "" });

const guess = ruleOf("guess", "Never guess. If the Brain doesn’t know, ask.");

/** A proposal as a seed gives it: the rest is the same for all of them. */
type Written = Pick<Proposal, "status" | "subject" | "to"> &
  Partial<Proposal> & { text: string };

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
    came: (minutes: number, mail: Mail): Entry => ({
      ...base(minutes),
      kind: "mail",
      mail,
      rehearsal: false,
    }),
    checked: (
      minutes: number,
      steps: readonly Pick<Step, "kind" | "says">[]
    ): Entry => {
      const { id, at } = base(minutes);
      return {
        id,
        at,
        kind: "checks",
        done: true,
        steps: steps.map((step, index) => ({
          ...step,
          at,
          id: `${id}-${index}`,
        })),
      };
    },
    wrote: (minutes: number, { text, ...proposal }: Written): Entry => {
      const { id, at } = base(minutes);
      return {
        id,
        at,
        kind: "proposal",
        proposal: {
          id: `${id}-draft`,
          hash: `${id}-hash`,
          revision: 1,
          generation: 1,
          reply: { text, sentences: [], cites: [], fills: {} },
          canUndo: false,
          rehearsal: false,
          ...proposal,
        },
      };
    },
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

const stephen = ({ says, asked, passed, checked, book }: Pens): Seed => ({
  id: "stephen",
  name: "Stephen",
  chief: true,
  look: { shape: "orb", hue: "leaf" },
  role: "Chief of Staff",
  owner: you,
  handle: "stephen",
  line: "Your kickoff moved to 3:00 PM",
  mode: "does_it_then_tells_you",
  policy: "confirm_each",
  approved: 3,
  playbook: book("How I run your day", "Ruben", [
    ruleOf("open", "Start with what only you can decide."),
    ruleOf("length", "Keep every brief under six lines."),
    ruleOf("pass", "Pass work to the teammate that owns it."),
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
      id: "home",
      name: "Home priorities",
      when: "When new mail or a meeting comes in",
      on: true,
    },
    {
      id: "welcome",
      name: "New colleague’s first week",
      when: "When someone joins",
      on: true,
    },
  ],
  grants: [brain, calendarOf("Ruben"), mailbox("Ruben’s inbox")],
  thread: [
    says(
      7 * hour,
      "Morning, Ruben. Three things today:\n\n1. The **Brightwater kickoff** at 2:00 PM\n2. The board numbers to read\n3. One reply only you can approve"
    ),
    passed(
      7 * hour - 1,
      "to",
      "inbox-triage",
      "Femke’s question before she signs"
    ),
    asked(6 * hour + 40, "Great. Can you get me ready for the kickoff?"),
    checked(6 * hour + 37, [
      { kind: "brain", says: "Brightwater call notes" },
      { kind: "calendar", says: "Who joins at 2:00 PM" },
    ]),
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

const inbox = ({ says, asked, passed, came, wrote, book }: Pens): Seed => ({
  id: "inbox-triage",
  name: "Inbox Triage",
  look: { shape: "squircle", hue: "cobalt" },
  role: "Every customer email",
  owner: you,
  handle: "inbox",
  line: "Inbox at zero",
  mode: "asks_first",
  policy: "confirm_each",
  approved: 2,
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
  grants: [
    brain,
    calendarOf("Ruben"),
    mailbox("Shared inbox"),
    connector("HubSpot", "Reads who a customer is. Changes nothing."),
  ],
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
    came(3 * hour, {
      from: "Joris van der Meer",
      address: "joris@vandermeer.example",
      subject: "Adding 12 seats",
      text: "Hi, can we add 12 seats this week? And how are they billed?",
    }),
    wrote(3 * hour - 2, {
      status: "unknown_outcome",
      by: "you",
      to: { name: "Joris van der Meer", address: "joris@vandermeer.example" },
      subject: "Adding 12 seats",
      text: "Hi Joris,\n\nYou can add seats any day, and you only pay for them from that day on.\n\nInbox Triage, for Ruben at Acme",
    }),
    passed(34, "from", "stephen", "Femke’s question before she signs"),
  ],
});

const outreach = ({ says, asked, wrote, book }: Pens): Seed => ({
  id: "partner-outreach",
  name: "Partner Outreach",
  look: { shape: "triangle", hue: "tangerine" },
  role: "First emails to new partners",
  owner: you,
  handle: "partners",
  line: "Four partners worth an email",
  mode: "asks_first",
  policy: "confirm_each",
  approved: 0,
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
    wrote(2 * hour, {
      status: "failed",
      by: "you",
      failure: "Their mail server refused it. Nothing arrived.",
      to: { name: "Nils Havn", address: "nils@havnsystems.example" },
      subject: "Selling Acme in Denmark",
      text: "Hi Nils,\n\nWe haven’t met yet, so I will keep this short. Your customers look a lot like ours.\n\nIs that worth a short call?\n\nPartner Outreach, for Ruben at Acme",
    }),
  ],
});

const meetings = ({ says, asked, passed, book }: Pens): Seed => ({
  id: "meeting-prep",
  name: "Meeting Prep",
  look: { shape: "cloud", hue: "amber" },
  role: "A brief before every meeting",
  owner: you,
  handle: "meetings",
  line: "Reading up for Thursday’s finance call",
  starts: "working",
  mode: "asks_first",
  policy: "never_external",
  approved: 3,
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
      "stephen",
      "Get ready for Thursday’s finance call"
    ),
    says(5 * hour - 2, "On it. You have the brief at five o’clock."),
  ],
});

const weekly = ({ says, asked, wrote, book }: Pens): Seed => ({
  id: "weekly-update",
  name: "Weekly Update",
  look: { shape: "pill", hue: "mint" },
  role: "One honest update every Friday",
  owner: you,
  handle: "weekly",
  line: "Collecting this week’s wins",
  mode: "does_it_then_tells_you",
  policy: "confirm_each",
  approved: 3,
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
  grants: [
    brain,
    connector("Slack", "Reads public channels. Posts in #weekly."),
  ],
  thread: [
    wrote(5 * day, {
      status: "sent",
      by: "itself",
      to: { name: "Everyone at Acme", address: `everyone@${mailDomain}` },
      subject: "This week at Acme",
      text: "Hi all,\n\nBrightwater is nearly in: the quote is with their board. Support answered within 3 hours on average, down from 5.\n\nWeekly Update, for Ruben at Acme",
    }),
    asked(5 * day - 20, "Nice. Put the new hires on top next week."),
    says(5 * day - 21, "Noted. Yara’s team starts with two."),
  ],
});

const nights = ({ says, asked, came, wrote, book }: Pens): Seed => ({
  id: "night-shift",
  name: "Night Shift",
  look: { shape: "oval", hue: "slate" },
  role: "Urgent mail after six",
  owner: you,
  handle: "night",
  line: "Watching for urgent mail",
  starts: "paused",
  mode: "asks_first",
  policy: "confirm_each",
  approved: 0,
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
  thread: [
    came(2 * day + 2, {
      from: "Lars Boe",
      address: "lars@boreal.example",
      subject: "Our orders are stuck",
      text: "Hello, it is 23:10 and our orders are stuck. How fast do you respond at night?",
    }),
    wrote(2 * day, {
      status: "invalidated",
      to: { name: "Lars Boe", address: "lars@boreal.example" },
      subject: "Our orders are stuck",
      mail: {
        from: "Lars Boe",
        address: "lars@boreal.example",
        subject: "Our orders are stuck",
        text: "Hello, it is 23:10 and our orders are stuck. How fast do you respond at night?",
      },
      text: "Hi Lars,\n\nThanks for your message. On the Enterprise plan you get a first answer within 4 hours, day and night.\n\nNight Shift, for Ruben at Acme",
    }),
    asked(2 * day - 30, "Take a few days off. We are closed."),
    says(2 * day - 31, "Good night. Wake me when you need me."),
  ],
});

const quotes = ({ book }: Pens): Seed => ({
  id: "quotes",
  name: "Quotes & Follow-up",
  look: { shape: "drop", hue: "coral" },
  role: "Quotes that went quiet",
  owner: "sophie",
  handle: "quotes",
  line: "Watching 6 open quotes",
  mode: "does_it_then_tells_you",
  policy: "known_thread_allowed",
  approved: 3,
  playbook: book("How we follow up a quote", "Sophie", [
    ruleOf("open", "Open with", "I wanted to see how our quote landed."),
    ruleOf("price", "Take prices from the price book, never from an email."),
    ruleOf("stop", "Stop as soon as the customer says no."),
  ]),
  routines: [
    { id: "quiet", name: "Quiet quotes", when: "After 4 days", on: true },
  ],
  grants: [brain, calendarOf("Sophie"), mailbox("Sales mailbox")],
  thread: [],
});

const radar = ({ book }: Pens): Seed => ({
  id: "account-radar",
  name: "Account Radar",
  look: { shape: "hex", hue: "leaf" },
  role: "Customers who go quiet",
  owner: "daan",
  handle: "radar",
  line: "Watching 38 accounts",
  mode: "asks_first",
  policy: "confirm_each",
  approved: 1,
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
  thread: [],
});

const collector = ({ says, passed, wrote, book }: Pens): Seed => ({
  id: "invoice-collector",
  name: "Invoice Collector",
  look: { shape: "pill", hue: "espresso" },
  role: "Unpaid invoices",
  owner: "ilse",
  // Ilse lets you read along, as you pass it work.
  readers: [you],
  handle: "invoices",
  line: "Watching 4 unpaid invoices",
  mode: "asks_first",
  policy: "confirm_each",
  approved: 1,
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
  thread: [
    passed(
      20 * hour + 49,
      "from",
      "inbox-triage",
      "Osprey asks for more time on invoice 2026-114"
    ),
    says(
      20 * hour + 40,
      "Osprey can have 14 more days, as our policy allows. The reply waits for Ilse."
    ),
    wrote(20 * hour + 39, {
      status: "pending",
      to: { name: "Hugo Maas", address: "hugo@osprey.example" },
      subject: "Invoice 2026-114",
      text: "Hi Hugo,\n\nWe can give you 14 extra days, so no reminder goes out before then.\n\nInvoice Collector, for Ilse at Acme",
    }),
  ],
});

const tickets = ({ book }: Pens): Seed => ({
  id: "ticket-sorter",
  name: "Ticket Sorter",
  look: { shape: "orb", hue: "rose" },
  role: "New support tickets",
  owner: "maya",
  handle: "tickets",
  line: "Sorting 3 new tickets",
  starts: "working",
  mode: "does_it_then_tells_you",
  policy: "never_external",
  approved: 3,
  playbook: book("How we sort a ticket", "Maya", [
    ruleOf("urgent", "A customer who can’t work goes first."),
    guess,
  ]),
  routines: [
    { id: "sort", name: "Ticket sort", when: "Every 10 minutes", on: true },
  ],
  grants: [brain, mailbox("Support mailbox")],
  thread: [],
});

/** Everyone's teammates: the Chief of Staff, then the person's own. */
export const teammatesAt = (now: Date): Seed[] => {
  const write = pens(now);
  return [
    stephen,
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
