import type {
  Cite,
  CustomerMail,
  Grant,
  Job,
  Playbook,
  ReceiptEntry,
  Teammate,
} from "./teammates.ts";
import { closing } from "./writing.ts";
import type { Template } from "./writing.ts";

// The made-up company of `/agents-look`: what its Brain knows, when its
// person is free, its two teammates, and what its customers wrote. Every
// name and address is invented. Times are minutes before now, so the page
// reads the same on any day.

/** A fact of the Brain, and the sentence it gives a reply. */
interface Fact extends Omit<Cite, "kind"> {
  /** The words in an email that ask for it. */
  askedBy: readonly string[];
  about: string;
  reply: string;
}

const company = "Brain · Company";

export const facts: readonly Fact[] = [
  {
    id: "sla",
    says: "Enterprise SLA: 4h response",
    where: company,
    from: "Service agreement 2026, section 3",
    askedBy: [
      "sla",
      "response time",
      "how fast",
      "how quickly",
      "respond",
      "support",
    ],
    about: "the response time",
    reply:
      "On the Enterprise plan you get a first answer within 4 hours, day and night.",
    words: "a first answer within 4 hours",
  },
  {
    id: "discount",
    says: "Two-year term: 8% off",
    where: "Brain · Pricing",
    from: "Price book 2026, confirmed by Ruben",
    askedBy: ["discount", "price", "cheaper", "budget", "cost"],
    about: "the price",
    reply: "If you sign for two years, the price goes down by 8%.",
    words: "the price goes down by 8%",
  },
  {
    id: "rollout",
    says: "Rollout takes 3 weeks for up to 200 people",
    where: "Brain · Delivery",
    from: "Project plans of the last six rollouts",
    askedBy: [
      "rollout",
      "roll out",
      "go live",
      "onboarding",
      "implementation",
      "how long",
    ],
    about: "the rollout",
    reply: "For a team of your size the rollout takes three weeks.",
    words: "the rollout takes three weeks",
  },
  {
    id: "residency",
    says: "All customer data stays in the EU",
    where: company,
    from: "Data processing agreement, annex 2",
    askedBy: ["gdpr", "data", "privacy", "europe", " eu ", "hosted"],
    about: "where data is kept",
    reply: "All your data stays in the EU, and that is in the contract.",
    words: "All your data stays in the EU",
  },
  {
    id: "terms",
    says: "Payment term: 30 days, 14 more on request",
    where: "Brain · Finance",
    from: "Finance policy, confirmed by Ilse",
    askedBy: ["invoice", "payment", "pay", "paid", "overdue", "extension"],
    about: "the payment term",
    reply:
      "We can give you 14 extra days, so no reminder goes out before then.",
    words: "14 extra days",
  },
  {
    id: "seats",
    says: "Seats can be added any day, billed from that day",
    where: "Brain · Pricing",
    from: "Price book 2026, confirmed by Ruben",
    askedBy: ["seat", "licence", "license", "add people", "more users"],
    about: "extra seats",
    reply:
      "You can add seats any day, and you only pay for them from that day on.",
    words: "only pay for them from that day on",
  },
];

/** When the person is free, from their calendar. */
export const times = "Tuesday 10:00 or Wednesday 14:30";

export const slots: readonly Cite[] = [
  {
    id: "slot-tue",
    kind: "calendar",
    says: "Tuesday 10:00",
    where: "Free on Calendar",
    from: "Ruben’s calendar, free or busy only",
    words: "Tuesday 10:00",
  },
  {
    id: "slot-wed",
    kind: "calendar",
    says: "Wednesday 14:30",
    where: "Free on Calendar",
    from: "Ruben’s calendar, free or busy only",
    words: "Wednesday 14:30",
  },
];

/** The words in an email that ask for a talk. */
export const asksForTime: readonly string[] = [
  "call",
  "meet",
  "demo",
  "talk",
  "this week",
  "next week",
  "walk us through",
];

/** The fixed sentences of a teammate's replies, each with its line in the playbook. */
export interface Voice {
  open: Template;
  /** When it offers times. */
  offer: Template;
  close: Template;
  signature: Template;
}

const signed = (name: string): Template => ({
  key: "signature",
  about: "the signature",
  words: `${name}, for Ruben at Acme`,
});

const offer: Template = {
  key: "offer",
  about: "the times to talk",
  words: "Shall we take 20 minutes for it? I have {times} free.",
};

export const voices: Readonly<Record<string, Voice>> = {
  sales: {
    open: {
      key: "open",
      about: "the opening",
      words:
        "Thanks for your message, and for taking the time to look at our quote.",
    },
    offer: {
      ...offer,
      words: "Would {times} suit you for a short call?",
    },
    close: {
      key: closing,
      about: "the last line",
      words: "Let me know what you think.",
    },
    signature: signed("Sales Follow-Up"),
  },
  inbox: {
    open: {
      key: "open",
      about: "the opening",
      words: "Thanks for your message, here is your answer right away.",
    },
    offer: {
      ...offer,
      words: "If you would rather talk, {times} are both free.",
    },
    close: {
      key: closing,
      about: "the last line",
      words: "Reply here if anything is still unclear.",
    },
    signature: signed("Inbox Triage"),
  },
  invoices: {
    open: {
      key: "open",
      about: "the opening",
      words: "Thanks for letting us know about the invoice.",
    },
    offer: { ...offer, words: "If it helps to talk, {times} are both free." },
    close: {
      key: closing,
      about: "the last line",
      words: "You don’t need to do anything else for now.",
    },
    signature: signed("Invoice Care"),
  },
  demos: {
    open: {
      key: "open",
      about: "the opening",
      words: "Great that you want to see it for yourselves.",
    },
    offer: { ...offer, words: "Would {times} suit you for a demo?" },
    close: {
      key: closing,
      about: "the last line",
      words: "Tell me who will join, and we make it about your own work.",
    },
    signature: signed("Demo Desk"),
  },
  renewals: {
    open: {
      key: "open",
      about: "the opening",
      words: "Good to hear that the team keeps growing with us.",
    },
    offer: { ...offer, words: "Would {times} suit you to go through it?" },
    close: {
      key: closing,
      about: "the last line",
      words: "I can have the new agreement ready the same day.",
    },
    signature: signed("Renewal Keeper"),
  },
};

/** What is said where the Brain has no answer: never a guess. */
export const unknown: Template = {
  key: "unknown",
  about: "what it doesn’t know",
  words:
    "Thanks for asking. I am checking this with Ruben, and you hear from us today.",
};

const brainGrant: Grant = {
  id: "brain",
  kind: "brain",
  name: "Company Brain",
  reach: "Reads what everyone at Acme may read",
};

const calendarGrant: Grant = {
  id: "calendar",
  kind: "calendar",
  name: "Ruben’s free times",
  reach: "Sees free or busy, never what a meeting is about",
};

const mailGrant = (name: string): Grant => ({
  id: "mail",
  kind: "mail",
  name,
  reach: "Reads and answers mail sent to this address",
});

export const grantsFor = (mailbox: string): readonly Grant[] => [
  brainGrant,
  calendarGrant,
  mailGrant(mailbox),
];

/** The lines every playbook starts with, around a job's own. */
export const playbookFor = (
  voice: Voice,
  name: string,
  own: readonly string[],
  at: string
): Playbook => ({
  name,
  version: 1,
  rules: [
    { id: "open", text: "Open with", phrase: voice.open.words, since: 1 },
    ...own.map((text, index) => ({ id: `own-${index}`, text, since: 1 })),
    {
      id: "guess",
      text: "Never guess. If the Brain doesn’t know, ask Ruben.",
      since: 1,
    },
    { id: closing, text: "End with", phrase: voice.close.words, since: 1 },
  ],
  history: [{ number: 1, at, by: "Ruben", what: "Written when it started" }],
});

/** `minutes` before `now`, as the page is given times. */
export const ago = (now: Date, minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

const hour = 60;
const day = 24 * hour;

const cited = (id: string): Cite[] =>
  facts
    .filter((fact) => fact.id === id)
    .map(({ says, where, from, words }) => ({
      id,
      kind: "brain",
      says,
      where,
      from,
      words,
    }));

const receiptsOf = (
  now: Date,
  entries: readonly (Omit<ReceiptEntry, "at" | "how"> & { minutes: number })[]
): ReceiptEntry[] =>
  entries.map(({ minutes, ...entry }) => ({
    ...entry,
    at: ago(now, minutes),
    how: entry.reply === "" ? "Nothing was sent" : "Approved by Ruben",
  }));

/** The two teammates Acme has. */
export const teammatesAt = (now: Date): Teammate[] => [
  {
    id: "tm_sales-follow-up",
    name: "Sales Follow-Up",
    palette: "ember",
    job: "Picks up quotes that went quiet, and answers until there is a yes or a no.",
    address: "sales.acme-4821@graspmail.com",
    sponsor: "Ruben",
    status: "active",
    trust: "ask_first",
    generation: 3,
    record: { clean: 14, edited: 2 },
    watches: "6 open quotes",
    playbook: {
      name: "How we follow up a quote",
      version: 4,
      rules: [
        {
          id: "open",
          text: "Open with",
          phrase:
            "Thanks for your message, and for taking the time to look at our quote.",
          since: 2,
        },
        {
          id: "price",
          text: "Take prices from the price book, never from an old email.",
          since: 1,
        },
        {
          id: "offer-two",
          text: "Offer two times that are really free.",
          since: 3,
        },
        {
          id: "stop",
          text: "Stop as soon as the customer replies or says no.",
          since: 1,
        },
        {
          id: "guess",
          text: "Never guess. If the Brain doesn’t know, ask Ruben.",
          since: 1,
        },
        {
          id: closing,
          text: "End with",
          phrase: "Let me know what you think.",
          since: 4,
        },
      ],
      history: [
        {
          number: 4,
          at: ago(now, 3 * day),
          by: "Ruben",
          what: "End with: “Let me know what you think.”",
        },
        {
          number: 3,
          at: ago(now, 9 * day),
          by: "Ruben",
          what: "Offer two times that are really free.",
        },
        {
          number: 2,
          at: ago(now, 16 * day),
          by: "Ruben",
          what: "A warmer opening line",
        },
        {
          number: 1,
          at: ago(now, 24 * day),
          by: "Ruben",
          what: "Written when it started",
        },
      ],
    },
    grants: grantsFor("Sales mailbox"),
    runs: [
      {
        id: "quote",
        name: "4-day quote follow-up",
        line: "Pauses by itself as soon as the customer replies",
        steps: [
          { text: "A quote is 4 days old", own: false },
          { text: "Writes the follow-up", own: true },
          { text: "You say yes", own: false },
        ],
      },
      {
        id: "recap",
        name: "Friday quote recap",
        line: "Every Friday at 16:00, on your Home",
        steps: [
          { text: "Friday 16:00", own: false },
          { text: "Sums up open quotes", own: true },
        ],
      },
    ],
    calledBy: [
      {
        id: "lead",
        name: "Inbound Enterprise Lead",
        line: "Step 2 is Sales Follow-Up",
        steps: [
          { text: "A lead comes in", own: false },
          { text: "Drafts a tailored reply", own: true },
          { text: "You say yes", own: false },
          { text: "Added to the CRM", own: false },
        ],
      },
    ],
    receipts: receiptsOf(now, [
      {
        id: "noordkade",
        minutes: 2 * hour + 12,
        what: "Followed up with Noordkade Customs",
        outcome: "They answered in 40 minutes and booked Thursday",
        to: "Thijs Vonk",
        reply:
          "Hi Thijs,\n\nThanks for your message, and for taking the time to look at our quote. If you sign for two years, the price goes down by 8%.\n\nLet me know what you think.\n\nSales Follow-Up, for Ruben at Acme",
        cites: cited("discount"),
      },
      {
        id: "brightwater",
        minutes: day + 3 * hour,
        what: "Answered Brightwater’s question on support",
        outcome: "Delivered within a minute",
        to: "Femke Aalbers",
        reply:
          "Hi Femke,\n\nThanks for your message, and for taking the time to look at our quote. On the Enterprise plan you get a first answer within 4 hours, day and night.\n\nLet me know what you think.\n\nSales Follow-Up, for Ruben at Acme",
        cites: cited("sla"),
      },
      {
        id: "halden",
        minutes: 2 * day + hour,
        what: "Stopped following up Halden Optics",
        outcome: "They replied themselves, so it wrote nothing",
        to: "Nobody",
        reply: "",
        cites: [],
      },
    ]),
  },
  {
    id: "tm_inbox-triage",
    name: "Inbox Triage",
    palette: "ocean",
    job: "Reads what comes in, answers what the Brain knows, and passes on the rest.",
    address: "hello.acme-4821@graspmail.com",
    sponsor: "Ruben",
    status: "active",
    trust: "ask_first",
    generation: 1,
    record: { clean: 6, edited: 3 },
    watches: "the shared inbox",
    playbook: {
      name: "How we sort the inbox",
      version: 2,
      rules: [
        {
          id: "open",
          text: "Open with",
          phrase: "Thanks for your message, here is your answer right away.",
          since: 1,
        },
        {
          id: "sort",
          text: "Pass on anything about a contract or a complaint.",
          since: 2,
        },
        {
          id: "short",
          text: "Keep it under six sentences.",
          since: 1,
        },
        {
          id: "guess",
          text: "Never guess. If the Brain doesn’t know, ask Ruben.",
          since: 1,
        },
        {
          id: closing,
          text: "End with",
          phrase: "Reply here if anything is still unclear.",
          since: 1,
        },
      ],
      history: [
        {
          number: 2,
          at: ago(now, 5 * day),
          by: "Ruben",
          what: "Pass on anything about a contract or a complaint.",
        },
        {
          number: 1,
          at: ago(now, 11 * day),
          by: "Ruben",
          what: "Written when it started",
        },
      ],
    },
    grants: grantsFor("Shared inbox"),
    runs: [
      {
        id: "morning",
        name: "Morning inbox sort",
        line: "Every weekday at 08:00, done before you start",
        steps: [
          { text: "08:00", own: false },
          { text: "Sorts and drafts", own: true },
          { text: "You say yes", own: false },
        ],
      },
    ],
    calledBy: [
      {
        id: "contact",
        name: "Website contact form",
        line: "Step 1 is Inbox Triage",
        steps: [
          { text: "Reads the form", own: true },
          { text: "Sent to the right team", own: false },
        ],
      },
    ],
    receipts: receiptsOf(now, [
      {
        id: "vandermeer",
        minutes: 3 * hour + 25,
        what: "Told Van der Meer how to add seats",
        outcome: "They added 12 seats an hour later",
        to: "Joris van der Meer",
        reply:
          "Hi Joris,\n\nThanks for your message, here is your answer right away. You can add seats any day, and you only pay for them from that day on.\n\nReply here if anything is still unclear.\n\nInbox Triage, for Ruben at Acme",
        cites: cited("seats"),
      },
      {
        id: "passed-on",
        minutes: day + 5 * hour,
        what: "Passed a contract question on to you",
        outcome: "You answered it the same morning",
        to: "Ruben",
        reply: "",
        cites: [],
      },
    ]),
  },
];

/** A customer's email, `minutes` before now. */
interface MailSeed extends Omit<CustomerMail, "at"> {
  minutes: number;
}

export const mailAt = (
  now: Date,
  { minutes, ...mail }: MailSeed
): CustomerMail => ({
  ...mail,
  at: ago(now, minutes),
});

/** What waits for a yes as the page opens. */
export const waiting: readonly {
  teammate: string;
  voice: string;
  why: string;
  mail: MailSeed;
}[] = [
  {
    teammate: "tm_sales-follow-up",
    voice: "sales",
    why: "Sophie wants to know how fast we answer, and asks for a call.",
    mail: {
      id: "laurent",
      from: "Sophie Laurent",
      address: "sophie@laurent.example",
      subject: "Question before we sign",
      minutes: 34,
      text: "Hi,\n\nWe are nearly there. Before I take the quote to our board: what is your response time if something breaks at night? And could we have a short call next week?\n\nSophie",
    },
  },
  {
    teammate: "tm_inbox-triage",
    voice: "inbox",
    why: "Milan asks whether they can add licences halfway through the year.",
    mail: {
      id: "kestrel",
      from: "Milan Kovač",
      address: "milan@kestrel.example",
      subject: "Extra licences",
      minutes: 71,
      text: "Hello,\n\nWe are hiring six people in spring. Can we add licences halfway through the year, or do we have to wait for the renewal?\n\nBest,\nMilan",
    },
  },
];

const samples: readonly MailSeed[] = [
  {
    id: "sample-discount",
    from: "Noor Elbers",
    address: "noor@elbers.example",
    subject: "Is there any room in the price?",
    minutes: 0,
    text: "Hi, your quote looks good, but it is above our budget. Is there any room in the price? Happy to talk it through next week.",
  },
  {
    id: "sample-rollout",
    from: "Jonas Reiter",
    address: "jonas@reiter.example",
    subject: "How long does a rollout take?",
    minutes: 0,
    text: "Hello, we are 120 people. How long does the rollout take, and is all our data hosted in Europe?",
  },
  {
    id: "sample-unknown",
    from: "Ada Lindqvist",
    address: "ada@lindqvist.example",
    subject: "Do you work with resellers?",
    minutes: 0,
    text: "Hi there, we sell software in Sweden. Do you work with resellers, and what would that look like?",
  },
];

export const samplesAt = (now: Date): CustomerMail[] =>
  samples.map((sample) => mailAt(now, sample));

/** A job to take over, with the recent threads that show it at work. */
export interface JobSeed extends Job {
  voice: string;
  /** Its first line as a teammate. */
  does: string;
  /** What it keeps an eye on. */
  watches: string;
  handle: string;
  mailbox: string;
  playbook: string;
  rules: readonly string[];
  /** The words of a plain sentence that mean this job. */
  meant: readonly string[];
  threads: readonly {
    mail: MailSeed;
    sent: string;
    sentAfter: string;
    gain: string;
  }[];
}

export const jobs: readonly JobSeed[] = [
  {
    id: "invoices",
    name: "Invoice Care",
    ask: "Chase late invoices",
    palette: "amber",
    voice: "invoices",
    does: "Follows up unpaid invoices kindly, and gives extra time by the rules.",
    watches: "4 unpaid invoices",
    handle: "invoices.acme-4821@graspmail.com",
    mailbox: "Finance mailbox",
    playbook: "How we chase an invoice",
    rules: [
      "Stay friendly. Most late payers forgot.",
      "Give 14 extra days at most, and only once.",
    ],
    meant: ["invoice", "pay", "paid", "unpaid", "overdue", "owe", "money"],
    threads: [
      {
        mail: {
          id: "t-osprey",
          from: "Hugo Maas",
          address: "hugo@osprey.example",
          subject: "Invoice 2026-114",
          minutes: 6 * day,
          text: "Hi Ruben, our finance lead is ill, so invoice 2026-114 will be late. Can we get an extension?",
        },
        sent: "Hi Hugo,\n\nNo problem, take your time. Get well soon to your colleague!\n\nRuben",
        sentAfter: "2 days later",
        gain: "Says how much time they have, which yours left open",
      },
      {
        mail: {
          id: "t-tern",
          from: "Elif Demir",
          address: "elif@tern.example",
          subject: "Payment reminder received",
          minutes: 10 * day,
          text: "Hello, we got a payment reminder, but we are waiting for a purchase order number on our side. Could we have a quick call?",
        },
        sent: "Hi Elif,\n\nThanks, I will ask finance and come back to you.\n\nRuben",
        sentAfter: "26 hours later",
        gain: "Answers at once, with times to talk",
      },
    ],
  },
  {
    id: "demos",
    name: "Demo Desk",
    ask: "Answer demo requests",
    palette: "dusk",
    voice: "demos",
    does: "Answers every demo request with two free times and the right facts.",
    watches: "new demo requests",
    handle: "demo.acme-4821@graspmail.com",
    mailbox: "Demo requests",
    playbook: "How we plan a demo",
    rules: [
      "Offer two times that are really free.",
      "Answer the question they asked before anything else.",
    ],
    meant: ["demo", "trial", "show", "request", "prospect", "lead"],
    threads: [
      {
        mail: {
          id: "t-marlow",
          from: "Grace Marlow",
          address: "grace@marlow.example",
          subject: "Demo for our support team",
          minutes: 4 * day,
          text: "Hi, we would like a demo for our support team. Also, what SLA do you offer on the Enterprise plan?",
        },
        sent: "Hi Grace,\n\nSure! When would suit you? I will look up the SLA for you.\n\nRuben",
        sentAfter: "19 hours later",
        gain: "Answers the SLA question, and saves a round of emails",
      },
      {
        mail: {
          id: "t-juno",
          from: "Pieter Smit",
          address: "pieter@juno.example",
          subject: "Seeing it live",
          minutes: 8 * day,
          text: "Good morning, could you walk us through it next week? Our privacy officer will ask where data is hosted.",
        },
        sent: "Hi Pieter,\n\nYes, let’s do Tuesday. Ruben",
        sentAfter: "2 days later",
        gain: "Has the privacy answer ready before the meeting",
      },
    ],
  },
  {
    id: "renewals",
    name: "Renewal Keeper",
    ask: "Keep renewals on time",
    palette: "sage",
    voice: "renewals",
    does: "Starts the renewal talk in time, and answers until it is signed.",
    watches: "5 renewals this quarter",
    handle: "renewals.acme-4821@graspmail.com",
    mailbox: "Renewals mailbox",
    playbook: "How we renew a contract",
    rules: [
      "Start 60 days before the contract ends.",
      "Take prices from the price book, never from an old email.",
    ],
    meant: ["renew", "contract", "expire", "extend", "churn"],
    threads: [
      {
        mail: {
          id: "t-calder",
          from: "Ines Calder",
          address: "ines@calder.example",
          subject: "Our contract ends in March",
          minutes: 5 * day,
          text: "Hi Ruben, our contract ends in March. We want to go on, but is there a better price? We may also need extra licences.",
        },
        sent: "Hi Ines,\n\nGreat news! Let me check what I can do on price.\n\nRuben",
        sentAfter: "3 days later",
        gain: "Names the price and the licences right away",
      },
      {
        mail: {
          id: "t-boreal",
          from: "Lars Boe",
          address: "lars@boreal.example",
          subject: "Renewal call",
          minutes: 12 * day,
          text: "Hello, shall we have a call about the renewal? I would like to understand what a longer term does to the cost.",
        },
        sent: "Hi Lars,\n\nYes, happy to. I will send you an invite.\n\nRuben",
        sentAfter: "31 hours later",
        gain: "Answers the question before the call",
      },
    ],
  },
];
