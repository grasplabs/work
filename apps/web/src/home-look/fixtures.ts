import type { AgentPalette } from "@grasp-os/shared/agents";

// What `/home-look` shows: four drafts made this morning, one email that
// needs a decision and one teammate's work, made up, in English alone. A
// preview of the design, never real data: nothing here is sent, saved or
// translated.

/** The mailboxes the person may send from, what each one is, and how it signs. */
export const mailboxes = [
  {
    address: "ruben@acme.nl",
    kind: "Gmail",
    signature: { name: "Ruben Altena", line: "Founder, Acme" },
  },
  {
    address: "ruben@acme.test",
    kind: "Microsoft 365",
    signature: { name: "Ruben Altena", line: "Acme B.V." },
  },
  {
    address: "sales@acme.nl",
    kind: "Shared",
    signature: { name: "Acme Sales Team", line: "acme.nl" },
  },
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

/** A mail that needs the person, with a reply made ready. */
export interface Mail {
  kind: "mail";
  id: string;
  from: string;
  company: string;
  address: string;
  /** When it came, as its row says it, and in full. */
  time: string;
  date: string;
  subject: string;
  /** Why it is on Home: one line, the only one. */
  why: string;
  /** By when, where that matters. */
  due?: string;
  /** Who it was sent to, as it came. */
  sentTo: string;
  original: string;
  /** Who the reply goes to as it was made ready. */
  envelope: Envelope;
  angles: readonly Angle[];
}

/** What goes out: a mail with the file it may carry, or a field's new value. */
export type Change =
  | {
      kind: "mail";
      envelope: Envelope;
      /** What it is, before the name of who gets it: to approve, and once it went. */
      asks: string;
      done: string;
      text: string;
      file?: { name: string; size: string };
    }
  | {
      kind: "stage";
      from: string;
      stage: string;
      stages: readonly string[];
    };

/** One thing a teammate made ready and may not do alone; its title follows what the person makes of it (`actionOf`). */
export interface Action {
  id: string;
  app: { id: string; name: string };
  /** What it rests on, in the words that were said. */
  quote: string;
  said: string;
  change: Change;
}

/** A teammate's work that waits for the person, always as one row. */
export interface Teammate {
  kind: "teammate";
  id: string;
  name: string;
  role: string;
  palette: AgentPalette;
  /** The company it works on, and the person it writes to there. */
  about: string;
  contact: { name: string; address: string };
  time: string;
  actions: readonly Action[];
}

/** Several mails Grasp answered at once: one row, and one card that holds them all. */
export interface Bundle {
  kind: "bundle";
  id: string;
  title: string;
  drafts: readonly Mail[];
}

export type LookItem = Bundle | Mail | Teammate;

const sophie: Mail = {
  kind: "mail",
  id: "sophie",
  from: "Sophie Laurent",
  company: "Brightwater",
  address: "sophie@brightwater.example",
  time: "08:12",
  date: "Thursday 17 December 2026, 08:12",
  subject: "Can we keep the 2026 price?",
  why: "The board signs the renewal on Friday and needs your price first.",
  sentTo: "ruben@acme.nl, marc@brightwater.example",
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
  time: "07:55",
  date: "Thursday 17 December 2026, 07:55",
  subject: "Workshop at 10:00 or 14:00?",
  why: "Daan books the room today. You're free at both times.",
  sentTo: "ruben@acme.nl",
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

const willem: Mail = {
  kind: "mail",
  id: "willem",
  from: "Willem Bakker",
  company: "Bakker Logistics",
  address: "willem@bakkerlogistics.example",
  time: "07:31",
  date: "Thursday 17 December 2026, 07:31",
  subject: "Invoice 2026-118 shows the old address",
  why: "His accountant can't book the invoice until the address is right.",
  sentTo: "ruben@acme.nl",
  original:
    "Hello Ruben,\n\nInvoice 2026-118 still has our old address in Breda. We moved to Tilburg in October. Our accountant can't book it like this. Could you send a corrected one this week?\n\nRegards,\nWillem Bakker",
  envelope: {
    from: "ruben@acme.nl",
    to: ["willem@bakkerlogistics.example"],
    cc: [],
    bcc: [],
  },
  angles: [
    {
      label: "Send a new one",
      draft:
        "Hi Willem,\n\nThanks for spotting this. I'll send you a corrected invoice with the Tilburg address today, under the same number. You can throw the old one away.",
    },
    {
      label: "Check the address",
      draft:
        "Hi Willem,\n\nSorry about that, we missed your move. Could you send me the full Tilburg address, so I can get you a corrected invoice today?",
    },
  ],
};

const clara: Mail = {
  kind: "mail",
  id: "clara",
  from: "Clara Vermeer",
  company: "Studio Noord",
  address: "clara@studionoord.example",
  time: "Yesterday",
  date: "Wednesday 16 December 2026, 17:46",
  subject: "Your quote for our case study",
  why: "The case study goes to print on Monday and only misses your quote.",
  sentTo: "ruben@acme.nl",
  original:
    "Hi Ruben,\n\nThe case study about our project together is nearly done. We'd love to open with a line from you: what changed for your team since the launch? Two sentences is plenty. It goes to print on Monday.\n\nWarmly,\nClara",
  envelope: {
    from: "ruben@acme.nl",
    to: ["clara@studionoord.example"],
    cc: [],
    bcc: [],
  },
  angles: [
    {
      label: "Give the quote",
      draft:
        "Hi Clara,\n\nHappy to help. You can use this: “Our team used to spend Mondays catching up. Now we start the week knowing what matters.” Could you send me the final page before it goes to print?",
    },
    {
      label: "Ask for a draft",
      draft:
        "Hi Clara,\n\nGreat to see this come together. Could you send me the page as it is now, so the quote fits the story? You'll have it from me by Friday.",
    },
    {
      label: "Pass this time",
      draft:
        "Hi Clara,\n\nThanks for thinking of me. I can't do this one justice before Monday, so please go ahead without my quote. I'd be glad to join the next one.",
    },
  ],
};

/** The four replies Grasp wrote overnight, in one card. */
const morning: Bundle = {
  kind: "bundle",
  id: "morning",
  title: "Created 4 drafts for you this morning",
  drafts: [sophie, daan, willem, clara],
};

const pieter: Mail = {
  kind: "mail",
  id: "pieter",
  from: "Pieter Jansen",
  company: "Havenbouw",
  address: "pieter@havenbouw.example",
  time: "08:40",
  date: "Thursday 17 December 2026, 08:40",
  subject: "Approve €4,800 for tonight?",
  why: "The crew goes home at 16:00. Without a yes, the opening moves a week.",
  due: "Today",
  sentTo: "ruben@acme.nl",
  original:
    "Ruben,\n\nThe floor needs one more night to be ready for Monday's opening. A night shift costs €4,800 on top of the budget. The crew goes home at 16:00, so I need your yes or no before then. Without it we open a week later.\n\nPieter",
  envelope: {
    from: "ruben@acme.nl",
    to: ["pieter@havenbouw.example"],
    cc: [],
    bcc: [],
  },
  angles: [
    {
      label: "Approve",
      draft:
        "Hi Pieter,\n\nYes, go ahead with the night shift for €4,800. Please put it on a separate line of the next invoice, so we can book it on the opening.",
    },
    {
      label: "Set a limit",
      draft:
        "Hi Pieter,\n\nWe can go up to €4,000 for the night shift. If the crew can do it for that, please start tonight and send me a short confirmation.",
    },
    {
      label: "Open a week later",
      draft:
        "Hi Pieter,\n\nLet's not do the night shift. We'll open a week later and I'll tell the guests today. Could you send me the new planning tomorrow?",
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
  contact: { name: "Femke", address: "femke@hofstra.example" },
  time: "07:40",
  actions: [
    {
      id: "reply",
      app: { id: "gmail", name: "Gmail" },
      quote: "Can you send the proposal before the holidays?",
      said: "Femke, yesterday's mail",
      change: {
        kind: "mail",
        envelope: toFemke,
        asks: "Reply to",
        done: "Reply sent to",
        text: "Hi Femke,\n\nThe proposal is attached. Pricing is on page 3, with the phased start you asked for. Shall we go through it on Monday at 10:00?",
        file: { name: "Proposal Hofstra.pdf", size: "1.2 MB" },
      },
    },
    {
      id: "stage",
      app: { id: "hubspot", name: "HubSpot" },
      quote: "Send us the numbers and we'll decide in January.",
      said: "Femke, Tuesday's call",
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
      quote: "I'll get you the 2027 rate sheet this week.",
      said: "You, Tuesday's call",
      change: {
        kind: "mail",
        envelope: toFemke,
        asks: "Send the rate sheet to",
        done: "Rate sheet sent to",
        text: "Here is the 2027 rate sheet I promised on Tuesday.",
        file: { name: "Rate sheet 2027.pdf", size: "240 KB" },
      },
    },
  ],
};

/** What waits, in Home's order. */
export const items: readonly LookItem[] = [morning, pieter, nova];
