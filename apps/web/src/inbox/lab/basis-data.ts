// What the Basis board (basis.tsx) shows, shaped as the Brain will hand it
// over: a mail thread as Gmail's native sync keeps it, an event as the
// calendar's, a Granola note, an Attio record, and where each app's
// connection stands for the person. The words are the Brain's (the
// person's own data), so not the catalog's; the sample is English and
// Dutch, as the sample day (sample-day.ts).

/** Where an app's connection stands for the person, as the Inbox will read it. */
export type LinkState =
  /** Connected, and the item is in the Brain. */
  | "synced"
  /** Connected, but its sync hasn't reached this item yet (a first listing). */
  | "syncing"
  /** Not connected: the Brain can't see the app. */
  | "none";

export interface MailMessage {
  from: string;
  at: string;
  excerpt: string;
}

/** A mail thread as Gmail's sync keeps it. */
export interface MailThread {
  subject: string;
  from: { name: string; email: string };
  at: string;
  ago: string;
  excerpt: string;
  people: string[];
  attachments: string[];
  count: number;
  href: string;
  /** Grasp's one line on why it matters now. */
  why: string;
  messages: MailMessage[];
}

/** A Granola note of a meeting. */
export interface MeetingNote {
  title: string;
  at: string;
  points: string[];
  href: string;
}

/** An Attio record. */
export interface CrmRecord {
  name: string;
  stage: string;
  value: string;
  owner: string;
  last: string;
  href: string;
}

/** A person, as a hover shows them. */
export interface BasisPerson {
  name: string;
  role: string;
  company: string;
  last: string;
}

export interface BasisDay {
  thread: MailThread;
  note: MeetingNote;
  record: CrmRecord;
  people: BasisPerson[];
  /** Words the cards use. */
  words: {
    sources: (count: number) => string;
    draftsTitle: string;
    draftsLine: string;
    meetingTitle: string;
    meetingLine: string;
    dealTitle: string;
    dealLine: string;
    drafts: { from: string; subject: string }[];
    prep: string[];
  };
}

const people = (roles: string[], last: string[]): BasisPerson[] =>
  [
    ["Thomas Smit", "Van Dijk Logistics"],
    ["Sophie Bakker", "Van Dijk Logistics"],
    ["Joost Kramer", "Noord Freight"],
    ["Eva Jansen", "Noordkade Finance"],
    ["Daan Visser", "Noordkade Finance"],
    ["Femke de Vries", "Noordkade Finance"],
  ].map(([name = "", company = ""], index) => ({
    name,
    company,
    role: roles[index] ?? "",
    last: last[index] ?? "",
  }));

const english: BasisDay = {
  thread: {
    subject: "Re: Renewal terms",
    from: { name: "Thomas Smit", email: "thomas@vandijk.example" },
    at: "27 Nov, 16:42",
    ago: "4 days ago",
    excerpt:
      "Does the support we have now stay included at the same level if we sign for three years? Finance wants the 3-year price before Thursday.",
    people: ["Thomas Smit", "Sophie Bakker", "Sanne de Wit"],
    attachments: ["Renewal-2027.pdf", "Support-SLA.docx"],
    count: 6,
    href: "https://mail.google.com/",
    why: "Thomas asks the one question that decides today's 11:00.",
    messages: [
      {
        from: "Sanne de Wit",
        at: "20 Nov",
        excerpt: "Here are next year's terms, as discussed.",
      },
      {
        from: "Sophie Bakker",
        at: "24 Nov",
        excerpt: "The warehouse team is happy with support.",
      },
      {
        from: "Thomas Smit",
        at: "27 Nov",
        excerpt: "Does support stay included for three years?",
      },
    ],
  },
  note: {
    title: "Van Dijk check-in",
    at: "18 Nov, 10:00",
    points: [
      "Budget for next year is approved.",
      "Finance wants a 3-year price first.",
      "Support tickets down from 14 to 3.",
    ],
    href: "https://notes.granola.ai/",
  },
  record: {
    name: "Van Dijk renewal",
    stage: "Negotiation",
    value: "€48K a year",
    owner: "Sanne de Wit",
    last: "Note by Sanne, 28 Nov",
    href: "https://app.attio.com/",
  },
  people: people(
    [
      "CFO",
      "Operations lead",
      "Head of warehouse",
      "Finance",
      "Analyst",
      "People lead",
    ],
    [
      "Mail, 27 Nov",
      "Mail, today",
      "Call, 29 Nov",
      "Mail, today",
      "Mail, today",
      "Mail, 30 Nov",
    ]
  ),
  words: {
    sources: (count) => `${count} sources`,
    draftsTitle: "5 replies drafted",
    draftsLine: "Five emails this morning, each reply ready in your voice.",
    meetingTitle: "Van Dijk renewal at 11:00",
    meetingLine: "Thomas waits on the 3-year price; the quote is ready.",
    dealTitle: "Noord Freight signed",
    dealLine: "Joost expects the onboarding plan by Thursday.",
    drafts: [
      { from: "Marieke de Boer", subject: "Copy of invoice 2024-118" },
      { from: "Joost Kramer", subject: "When does the pilot start?" },
      { from: "Eva Jansen", subject: "Lunch on Thursday" },
    ],
    prep: [
      "Finance wants a 3-year price before they sign.",
      "Keep 8% for year one, then 5%.",
      "Thomas asks whether support stays included.",
    ],
  },
};

const dutch: BasisDay = {
  thread: {
    subject: "Re: Voorwaarden verlenging",
    from: { name: "Thomas Smit", email: "thomas@vandijk.example" },
    at: "27 nov, 16:42",
    ago: "4 dagen geleden",
    excerpt:
      "Blijft de support die we nu hebben op hetzelfde niveau inbegrepen als we voor drie jaar tekenen? Finance wil de prijs voor 3 jaar voor donderdag.",
    people: ["Thomas Smit", "Sophie Bakker", "Sanne de Wit"],
    attachments: ["Verlenging-2027.pdf", "Support-SLA.docx"],
    count: 6,
    href: "https://mail.google.com/",
    why: "Thomas stelt de ene vraag die de afspraak van 11:00 beslist.",
    messages: [
      {
        from: "Sanne de Wit",
        at: "20 nov",
        excerpt: "Hierbij de voorwaarden voor volgend jaar, zoals besproken.",
      },
      {
        from: "Sophie Bakker",
        at: "24 nov",
        excerpt: "Het magazijnteam is tevreden over de support.",
      },
      {
        from: "Thomas Smit",
        at: "27 nov",
        excerpt: "Blijft support voor drie jaar inbegrepen?",
      },
    ],
  },
  note: {
    title: "Overleg Van Dijk",
    at: "18 nov, 10:00",
    points: [
      "Het budget voor volgend jaar is rond.",
      "Finance wil eerst een prijs voor 3 jaar.",
      "Supporttickets van 14 naar 3.",
    ],
    href: "https://notes.granola.ai/",
  },
  record: {
    name: "Verlenging Van Dijk",
    stage: "Onderhandeling",
    value: "€48K per jaar",
    owner: "Sanne de Wit",
    last: "Notitie van Sanne, 28 nov",
    href: "https://app.attio.com/",
  },
  people: people(
    [
      "CFO",
      "Hoofd operations",
      "Hoofd magazijn",
      "Finance",
      "Analist",
      "Hoofd HR",
    ],
    [
      "Mail, 27 nov",
      "Mail, vandaag",
      "Gesprek, 29 nov",
      "Mail, vandaag",
      "Mail, vandaag",
      "Mail, 30 nov",
    ]
  ),
  words: {
    sources: (count) => `${count} bronnen`,
    draftsTitle: "5 antwoorden klaargezet",
    draftsLine: "Vijf mails vanochtend, elk antwoord klaar in jouw toon.",
    meetingTitle: "Verlenging Van Dijk om 11:00",
    meetingLine:
      "Thomas wacht op de prijs voor 3 jaar; de offerte staat klaar.",
    dealTitle: "Noord Freight heeft getekend",
    dealLine: "Joost verwacht het onboardingplan voor donderdag.",
    drafts: [
      { from: "Marieke de Boer", subject: "Kopie van factuur 2024-118" },
      { from: "Joost Kramer", subject: "Wanneer begint de pilot?" },
      { from: "Eva Jansen", subject: "Lunch donderdag" },
    ],
    prep: [
      "Finance wil een prijs voor 3 jaar voordat ze tekenen.",
      "Houd het eerste jaar 8% aan, daarna 5%.",
      "Thomas vraagt of support inbegrepen blijft.",
    ],
  },
};

/** The board's data in the page's language: Dutch on a Dutch page, English otherwise. */
export const basisDayFor = (locale: string): BasisDay =>
  locale.startsWith("nl") ? dutch : english;
