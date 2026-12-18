import type { Cite, Idea, Mail } from "./teammates.ts";

// What people write to the made-up company of `/agents-look`, and who its
// teammates can write to. Every name and address is invented.

/** A draft that is ready as the page opens: an answer to `mail`, or a first email. */
export interface Ready {
  teammate: string;
  /** How long ago it was written. */
  minutes: number;
  mail?: Mail;
  opens?: { name: string; address: string; subject: string; says: string };
}

export const ready: readonly Ready[] = [
  {
    teammate: "inbox-triage",
    minutes: 32,
    mail: {
      from: "Femke Aalbers",
      address: "femke@brightwater.example",
      subject: "Question before we sign",
      text: "Hi Ruben,\n\nWe are nearly there. Before I take the quote to our board: what is your response time if something breaks at night? And could we have a short call next week?\n\nFemke",
    },
  },
  {
    teammate: "partner-outreach",
    minutes: 95,
    opens: {
      name: "Ada Lindqvist",
      address: "ada@lindqvist.example",
      subject: "Selling Acme in Sweden",
      says: "Companies in Sweden keep asking us for a partner nearby, and your customers look a lot like ours.",
    },
  },
];

/** Something worth asking one of the person's own, beside a test. */
export const starters: readonly string[] = ["Send Brightwater a follow-up"];

/** A job to start from, with the recent email that shows it at work. */
export interface IdeaSeed extends Idea {
  /** The words of a plain sentence that mean this job. */
  meant: readonly string[];
  opens: string;
  closes: string;
  shadow: { mail: Mail; sent: string; sentAfter: string; gain: string };
}

export const ideas: readonly IdeaSeed[] = [
  {
    id: "inbox",
    name: "Inbox Triage",
    look: { shape: "squircle", hue: "cobalt" },
    owns: "Answer customer email",
    line: "Answers what your Brain already knows",
    meant: ["email", "mail", "inbox", "customer", "question", "support"],
    opens: "Thanks for your message, here is your answer right away.",
    closes: "Reply here if anything is still unclear.",
    shadow: {
      mail: {
        from: "Grace Marlow",
        address: "grace@marlow.example",
        subject: "Demo for our support team",
        text: "Hi, we would like a demo for our support team. Also, what response time do you offer on the Enterprise plan?",
      },
      sent: "Hi Grace,\n\nSure! When would suit you? I will look up the response time for you.\n\nRuben",
      sentAfter: "19 hours later",
      gain: "Answers the question at once, and saves a round of emails",
    },
  },
  {
    id: "meetings",
    name: "Meeting Prep",
    look: { shape: "cloud", hue: "amber" },
    owns: "Get me ready for meetings",
    line: "Briefs you before every single meeting",
    meant: ["meeting", "prepare", "brief", "agenda", "calendar"],
    opens: "Good that we talk soon.",
    closes: "Tell me what else you want on the agenda.",
    shadow: {
      mail: {
        from: "Pieter Smit",
        address: "pieter@juno.example",
        subject: "Our call next week",
        text: "Good morning, could you walk us through it next week? Our privacy officer joins, and will ask where our data is hosted.",
      },
      sent: "Hi Pieter,\n\nYes, let’s do Tuesday.\n\nRuben",
      sentAfter: "2 days later",
      gain: "Has the privacy answer ready before the meeting",
    },
  },
  {
    id: "invoices",
    name: "Invoice Chaser",
    look: { shape: "hex", hue: "leaf" },
    owns: "Chase late invoices",
    line: "Chases late invoices, always kindly",
    meant: ["invoice", "pay", "paid", "unpaid", "overdue", "money"],
    opens: "Thanks for letting us know about the invoice.",
    closes: "You don’t need to do anything else for now.",
    shadow: {
      mail: {
        from: "Hugo Maas",
        address: "hugo@osprey.example",
        subject: "Invoice 2026-114",
        text: "Hi Ruben, our finance lead is ill, so invoice 2026-114 will be late. Can we get an extension?",
      },
      sent: "Hi Hugo,\n\nNo problem, take your time. Get well soon to your colleague!\n\nRuben",
      sentAfter: "2 days later",
      gain: "Says how much time they have, which yours left open",
    },
  },
  {
    id: "quotes",
    name: "Quote Follow-up",
    look: { shape: "drop", hue: "coral" },
    owns: "Follow up on open quotes",
    line: "Follows up quotes that went quiet",
    meant: ["quote", "offer", "proposal", "sales", "deal"],
    opens: "Good to hear that our quote is on the table.",
    closes: "Let me know what you think.",
    shadow: {
      mail: {
        from: "Ines Calder",
        address: "ines@calder.example",
        subject: "Your quote",
        text: "Hi Ruben, the quote looks good. Is there a better price if we sign for longer? Happy to have a call about it.",
      },
      sent: "Hi Ines,\n\nGreat news! Let me check what I can do on price.\n\nRuben",
      sentAfter: "3 days later",
      gain: "Names the price right away, with two times to talk",
    },
  },
  {
    id: "nights",
    name: "Night Shift",
    look: { shape: "oval", hue: "slate" },
    owns: "Watch urgent mail at night",
    line: "Watches urgent mail while you sleep",
    meant: ["night", "evening", "weekend", "urgent", "after hours"],
    opens: "Thanks for writing, also at this hour.",
    closes: "Ruben reads this first thing in the morning.",
    shadow: {
      mail: {
        from: "Lars Boe",
        address: "lars@boreal.example",
        subject: "Our orders are stuck",
        text: "Hello, it is 23:10 and our orders are stuck. How fast do you respond at night?",
      },
      sent: "Hi Lars,\n\nSorry, I only see this now. Is it solved?\n\nRuben",
      sentAfter: "10 hours later",
      gain: "Answers the same minute, while you are asleep",
    },
  },
];

export const samples: readonly Mail[] = [
  {
    from: "Noor Elbers",
    address: "noor@elbers.example",
    subject: "Is there any room in the price?",
    text: "Hi, your quote looks good, but it is above our budget. Is there any room in the price? Happy to talk it through next week.",
  },
  {
    from: "Jonas Reiter",
    address: "jonas@reiter.example",
    subject: "How long does a rollout take?",
    text: "Hello, we are 120 people. How long does the rollout take, and is all our data hosted in Europe?",
  },
  {
    from: "Wren Okada",
    address: "wren@okada.example",
    subject: "Do you work with resellers?",
    text: "Hi there, we sell software in Japan. Do you work with resellers, and what would that look like?",
  },
];

/** A customer a person can ask a teammate to write to. */
export interface Customer {
  /** The words that name them. */
  names: readonly string[];
  name: string;
  address: string;
  subject: string;
  /** What there is to say, and the fact it rests on. */
  says: string;
  cite: Cite;
}

export const customers: readonly Customer[] = [
  {
    names: ["brightwater", "femke"],
    name: "Femke Aalbers",
    address: "femke@brightwater.example",
    subject: "How our quote landed",
    says: "The quote we sent you on Monday is still open, and I would love to hear how it landed.",
    cite: {
      id: "brightwater",
      kind: "brain",
      says: "Brightwater: quote sent Monday",
      where: "Brain · Customers",
      from: "the sales mailbox",
      words: "The quote we sent you on Monday",
    },
  },
  {
    names: ["kestrel", "milan"],
    name: "Milan Kovač",
    address: "milan@kestrel.example",
    subject: "Your six new colleagues",
    says: "You told us six people join in spring, so I can set up their seats whenever you like.",
    cite: {
      id: "kestrel",
      kind: "brain",
      says: "Kestrel hires six people in spring",
      where: "Brain · Customers",
      from: "Milan’s email of last week",
      words: "six people join in spring",
    },
  },
  {
    names: ["noordkade", "thijs"],
    name: "Thijs Vonk",
    address: "thijs@noordkade.example",
    subject: "How our quote landed",
    says: "It has been four days since our quote, so I wanted to see if anything is unclear.",
    cite: {
      id: "noordkade",
      kind: "brain",
      says: "Noordkade: quote is 4 days old",
      where: "Brain · Customers",
      from: "the sales mailbox",
      words: "four days since our quote",
    },
  },
];
