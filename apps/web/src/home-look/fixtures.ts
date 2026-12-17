import type { AgentPalette } from "@grasp-os/shared/agents";

// What `/home-look` shows: two emails and one teammate's work, made up,
// in English alone. A preview of the design, never real data: nothing
// here is sent, saved or translated.

/** The mailboxes the person may send from, and what each one is. */
export const mailboxes = [
  { address: "ruben@acme.nl", kind: "Gmail" },
  { address: "ruben@acme.test", kind: "Microsoft 365" },
  { address: "sales@acme.nl", kind: "Shared" },
] as const;

/** Who a mail goes out from, and everyone it goes to. */
export interface Envelope {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
}

/** One way to answer a mail, and the reply written for it. */
export interface Angle {
  label: string;
  draft: string;
}

/** A mail that needs the person. */
export interface Mail {
  kind: "mail";
  id: string;
  from: string;
  company: string;
  address: string;
  time: string;
  subject: string;
  /** Why it is on Home: one line, the only one. */
  why: string;
  /** By when, where that matters. */
  due?: string;
  original: string;
  /** Who the reply goes to as it was made ready. */
  envelope: Envelope;
  angles: readonly Angle[];
}

/** One thing a teammate made ready and may not do alone. */
export interface Action {
  id: string;
  app: { id: string; name: string };
  title: string;
  /** What it rests on, in the words that were said. */
  quote: string;
  said: string;
  /** What goes out: words, a field's new value, or a file with its note. */
  change:
    | { kind: "words"; envelope: Envelope; text: string }
    | {
        kind: "stage";
        from: string;
        stage: string;
        stages: readonly string[];
      }
    | {
        kind: "file";
        envelope: Envelope;
        file: string;
        size: string;
        text: string;
      };
}

/** A teammate's work that waits for the person, always as one row. */
export interface Teammate {
  kind: "teammate";
  id: string;
  name: string;
  role: string;
  palette: AgentPalette;
  about: string;
  contact: string;
  time: string;
  actions: readonly Action[];
}

export type LookItem = Mail | Teammate;

const sophie: Mail = {
  kind: "mail",
  id: "sophie",
  from: "Sophie Laurent",
  company: "Brightwater",
  address: "sophie@brightwater.example",
  time: "08:12",
  subject: "Can we keep the 2026 price?",
  why: "The board signs the renewal on Friday and needs your price first.",
  due: "Friday",
  original:
    "Hi,\n\nOur board meets on Friday and the renewal is on the agenda. The new quote is 8% up on this year. Could you keep the 2026 price if we renew for the same number of seats?\n\nIf I have your answer by Thursday evening, I can get it signed the next day. Marc from finance is on copy.\n\nThanks,\nSophie",
  envelope: {
    from: "ruben@acme.nl",
    to: ["sophie@brightwater.example"],
    cc: ["marc@brightwater.example"],
    bcc: [],
  },
  angles: [
    {
      label: "Keep the price",
      draft:
        "Hi Sophie,\n\nYes, we'll keep your 2026 price for the full renewal year, for the same number of seats. The updated order form follows this afternoon, so your board has it before Friday.",
    },
    {
      label: "Offer two years",
      draft:
        "Hi Sophie,\n\nWe can keep your 2026 price if you renew for two years instead of one. That fixes your cost through 2028. Shall I send the order form for two years, so your board has it before Friday?",
    },
    {
      label: "Ask for a day",
      draft:
        "Hi Sophie,\n\nThanks for the clear deadline. I'm checking the price on our side today and you'll have a firm answer from me by tomorrow noon, in time for your board.",
    },
  ],
};

const daan: Mail = {
  kind: "mail",
  id: "daan",
  from: "Daan Visser",
  company: "Kade Studio",
  address: "daan@kadestudio.example",
  time: "Yesterday",
  subject: "Workshop at 10:00 or 14:00?",
  why: "Daan books the room today. You're free at both times.",
  original:
    "Hey,\n\nFor Tuesday's workshop I can get the big room at 10:00 or at 14:00. Both work for my team. Which one suits you? I need to confirm the room today.\n\nDaan",
  envelope: {
    from: "ruben@acme.nl",
    to: ["daan@kadestudio.example"],
    cc: [],
    bcc: [],
  },
  angles: [
    {
      label: "10:00",
      draft:
        "Hi Daan,\n\n10:00 works well, please book the big room. I'll bring the printed agenda and we'll be there from 9:45 to set up.",
    },
    {
      label: "14:00",
      draft:
        "Hi Daan,\n\nLet's take 14:00, please book the big room. That leaves the morning to finish the agenda, which I'll send you before lunch.",
    },
    {
      label: "Another day",
      draft:
        "Hi Daan,\n\nTuesday turns out to be tight on our side. Would Wednesday or Thursday work for your team, at any time? Sorry for the extra round.",
    },
  ],
};

/** Nova writes to Femke from the mailbox the sales team shares. */
const toFemke: Envelope = {
  from: "sales@acme.nl",
  to: ["femke@hofstra.example"],
  cc: [],
  bcc: [],
};

const nova: Teammate = {
  kind: "teammate",
  id: "nova",
  name: "Nova",
  role: "SDR",
  palette: "dusk",
  about: "Hofstra",
  contact: "Femke",
  time: "07:40",
  actions: [
    {
      id: "reply",
      app: { id: "gmail", name: "Gmail" },
      title: "Reply to Femke at Hofstra",
      quote: "Can you send the proposal before the holidays?",
      said: "Femke, yesterday's mail",
      change: {
        kind: "words",
        envelope: toFemke,
        text: "Hi Femke,\n\nThe proposal is attached. Pricing is on page 3, with the phased start you asked for. Shall we go through it on Monday at 10:00?",
      },
    },
    {
      id: "stage",
      app: { id: "hubspot", name: "HubSpot" },
      title: "Move Hofstra to Proposal",
      quote: "Send us the numbers and we'll decide in January.",
      said: "Femke, Tuesday's call at 18:42",
      change: {
        kind: "stage",
        from: "Demo",
        stage: "Proposal",
        stages: ["Demo", "Proposal", "Negotiation"],
      },
    },
    {
      id: "rates",
      app: { id: "gmail", name: "Gmail" },
      title: "Send the rate sheet you promised",
      quote: "I'll get you the 2027 rate sheet this week.",
      said: "You, Tuesday's call at 24:10",
      change: {
        kind: "file",
        envelope: toFemke,
        file: "Rate sheet 2027.pdf",
        size: "240 KB",
        text: "Here is the 2027 rate sheet I promised on Tuesday.",
      },
    },
  ],
};

/** What waits, in Home's order. */
export const items: readonly LookItem[] = [sophie, nova, daan];
