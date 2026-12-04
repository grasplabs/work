// The three cards every variant on the Directions board shows (lab.tsx),
// with what each holds: the morning's drafted replies, the meeting, the
// deal; and where each fact came from. Like the sample day
// (sample-day.ts) these are the Brain's words, written in the person's
// language, so not the catalog's.

/** The apps a fact can come from. */
export type LabSourceKind =
  | "drive"
  | "gmail"
  | "attio"
  | "granola"
  | "calendar"
  | "meet";

/** Where a fact came from: the record itself, and what it holds, for its preview. */
export interface LabSource {
  kind: LabSourceKind;
  /** The pill's words: what it is in a few words ("Van Dijk renewal"). */
  label: string;
  href: string;
  /** Its preview: a mail's subject, a deal's name, a call's title. */
  title: string;
  /** A mail's first lines, a deal's stage and value, a note's gist. */
  snippet: string;
  /** When it was written or last changed ("28 Nov"). */
  when: string;
}

/** A reply Grasp drafted, as the chat's email draft holds one. */
export interface LabDraft {
  id: string;
  from: string;
  company: string;
  subject: string;
  /** The reply's first line, for the row. */
  preview: string;
  /** The whole reply, to read and change before it goes. */
  body: string;
  /** The mail it answers. */
  source: LabSource;
  /** The files the reply carries, by name. */
  attachments?: string[];
}

/** Someone in the meeting: who they are, what they care about, what they last wrote. */
export interface LabPerson {
  name: string;
  /** One line: "CFO · Van Dijk Logistics". */
  role: string;
  cares: string;
  lastMail: string;
  href: string;
  /** Their latest mail, the real thing to open from their row. */
  mailHref: string;
  /** How they answered the invitation. */
  rsvp: "accepted" | "maybe" | "none";
  /** The person looking. */
  you?: boolean;
}

/** A point to bring to the meeting, and where Grasp read it. */
export interface LabPrep {
  text: string;
  /** "From Attio, a note of 18 Nov" */
  from: string;
  source: LabSource;
}

/** An event of the day, for the calendar's column. */
export interface LabEvent {
  time: string;
  title: string;
  /** The meeting itself, among its neighbours. */
  current?: boolean;
}

/** A moment in the relationship, for its timeline. */
export interface LabMoment {
  label: string;
  when: string;
  source: LabSource;
}

/** The day's three cards, in one language. */
export interface LabDay {
  drafts: {
    /** The same in every language: what the session keeps it by. */
    id: string;
    title: string;
    why: string;
    count: string;
    /** The neutral chip at the card's head ("5 drafts"). */
    chip: string;
    items: LabDraft[];
  };
  meeting: {
    /** The same in every language: what the session keeps it by. */
    id: string;
    title: string;
    /** What it is, without its time ("Van Dijk renewal"). */
    name: string;
    why: string;
    /** The neutral chip at the card's head ("in 40 min"). */
    chip: string;
    time: string;
    /** "11:00 – 11:30 · 30 min" */
    span: string;
    calendarHref: string;
    joinHref: string;
    day: LabEvent[];
    people: LabPerson[];
    prep: LabPrep[];
    story: LabMoment[];
    sources: LabSource[];
  };
  /** A message Grasp drafted for a channel. */
  message: {
    /** The same in every language: what the session keeps it by. */
    id: string;
    title: string;
    why: string;
    chip: string;
    channel: string;
    text: string;
  };
  deal: {
    /** The same in every language: what the session keeps it by. */
    id: string;
    title: string;
    why: string;
    amount: string;
    amountLabel: string;
    amountSource: LabSource;
    stage: string;
    facts: { label: string; value: string }[];
    steps: string[];
    /** The step the onboarding is at, from 0. */
    at: number;
    ask: string;
    sources: LabSource[];
  };
}

const gmail = (
  label: string,
  title: string,
  snippet: string,
  when: string
): LabSource => ({
  kind: "gmail",
  label,
  href: "https://mail.google.com/",
  title,
  snippet,
  when,
});
const attio = (
  label: string,
  title: string,
  snippet: string,
  when: string
): LabSource => ({
  kind: "attio",
  label,
  href: "https://app.attio.com/",
  title,
  snippet,
  when,
});
const granola = (
  label: string,
  title: string,
  snippet: string,
  when: string
): LabSource => ({
  kind: "granola",
  label,
  href: "https://notes.granola.ai/",
  title,
  snippet,
  when,
});

/** The words that differ by language; the names, times and figures are the same in each. */
interface Words {
  drafts: {
    title: string;
    why: string;
    count: string;
    chip: string;
    subjects: string[];
    previews: string[];
    bodies: string[];
    asked: string[];
    /** The invoice the first reply carries, named in the language. */
    invoiceFile: string;
  };
  meeting: {
    title: string;
    name: string;
    why: string;
    chip: string;
    standup: string;
    lunch: string;
    roles: string[];
    cares: string[];
    lastMails: string[];
    prep: string[];
    from: string[];
    story: string[];
    dealSnippet: string;
    threadTitle: string;
    threadSnippet: string;
    callTitle: string;
    callSnippet: string;
    noteTitle: string;
    noteSnippet: string;
    proposalTitle: string;
    proposalSnippet: string;
  };
  message: {
    title: string;
    why: string;
    chip: string;
    text: string;
  };
  deal: {
    title: string;
    why: string;
    stage: string;
    facts: string[][];
    steps: string[];
    ask: string;
    dealSnippet: string;
    threadTitle: string;
    threadSnippet: string;
  };
  /** A date in the language's own short form. */
  date: (given: string) => string;
  labels: {
    renewal: string;
    deal: string;
    threadThomas: string;
    threadJoost: string;
    call: string;
    note: string;
    proposal: string;
    firstCall: string;
  };
}

const people = ["Thomas Smit", "Sophie Bakker", "Sanne de Wit"];
const answers: LabPerson["rsvp"][] = ["accepted", "maybe", "accepted"];
const senders = [
  ["marieke", "Marieke de Boer", "Bakkerij Smit"],
  ["joost", "Joost Kramer", "Noord Freight"],
  ["eva", "Eva Jansen", "Noordkade Finance"],
  ["daan", "Daan Visser", "Noordkade Finance"],
  ["sophie", "Sophie Bakker", "Van Dijk Logistics"],
];

const at = <T>(list: readonly T[], index: number, fallback: T): T =>
  list[index] ?? fallback;

const dayOf = (w: Words): LabDay => {
  const m = w.meeting;
  const renewal = attio(
    w.labels.renewal,
    "Van Dijk renewal",
    m.dealSnippet,
    w.date("28 Nov")
  );
  const thread = gmail(
    w.labels.threadThomas,
    m.threadTitle,
    m.threadSnippet,
    w.date("27 Nov")
  );
  const call = granola(
    w.labels.call,
    m.callTitle,
    m.callSnippet,
    w.date("18 Nov")
  );
  const note = attio(
    w.labels.note,
    m.noteTitle,
    m.noteSnippet,
    w.date("18 Nov")
  );
  const proposal = gmail(
    w.labels.proposal,
    m.proposalTitle,
    m.proposalSnippet,
    w.date("3 Oct")
  );
  const firstCall = granola(
    w.labels.firstCall,
    m.callTitle,
    m.callSnippet,
    w.date("12 Sep")
  );
  const noord = attio(
    w.labels.deal,
    "Noord Freight",
    w.deal.dealSnippet,
    w.date("29 Nov")
  );
  return {
    drafts: {
      id: "drafts",
      title: w.drafts.title,
      why: w.drafts.why,
      count: w.drafts.count,
      chip: w.drafts.chip,
      items: senders.map(([id = "", from = "", company = ""], index) => ({
        id,
        from,
        company,
        subject: at(w.drafts.subjects, index, ""),
        preview: at(w.drafts.previews, index, ""),
        body: at(w.drafts.bodies, index, ""),
        source: gmail(
          from,
          at(w.drafts.subjects, index, ""),
          at(w.drafts.asked, index, ""),
          "08:12"
        ),
        ...(id === "marieke" ? { attachments: [w.drafts.invoiceFile] } : {}),
      })),
    },
    meeting: {
      id: "van-dijk-renewal",
      title: m.title,
      name: m.name,
      chip: m.chip,
      why: m.why,
      time: "11:00",
      span: "11:00 – 11:30 · 30 min",
      calendarHref: "https://calendar.google.com/",
      joinHref: "https://meet.google.com/",
      day: [
        { time: "09:30", title: m.standup },
        { time: "11:00", title: m.name, current: true },
        { time: "12:30", title: m.lunch },
      ],
      people: people.map((name, index) => ({
        name,
        role: at(m.roles, index, ""),
        cares: at(m.cares, index, ""),
        lastMail: at(m.lastMails, index, ""),
        href: "https://app.attio.com/",
        mailHref: "https://mail.google.com/",
        rsvp: at(answers, index, "none"),
        you: name === "Sanne de Wit",
      })),
      prep: [
        { text: at(m.prep, 0, ""), from: at(m.from, 0, ""), source: note },
        { text: at(m.prep, 1, ""), from: at(m.from, 1, ""), source: renewal },
        { text: at(m.prep, 2, ""), from: at(m.from, 2, ""), source: thread },
      ],
      story: [
        {
          label: at(m.story, 0, ""),
          when: w.date("12 Sep"),
          source: firstCall,
        },
        { label: at(m.story, 1, ""), when: w.date("3 Oct"), source: proposal },
        { label: at(m.story, 2, ""), when: w.date("18 Nov"), source: call },
        { label: at(m.story, 3, ""), when: "11:00", source: renewal },
      ],
      sources: [renewal, thread, call],
    },
    message: { ...w.message, id: "finance-note", channel: "#finance" },
    deal: {
      id: "noord-freight",
      title: w.deal.title,
      why: w.deal.why,
      amount: "€36K",
      amountLabel: "Deal",
      amountSource: noord,
      stage: w.deal.stage,
      facts: w.deal.facts.map(([label = "", value = ""]) => ({ label, value })),
      steps: w.deal.steps,
      at: 1,
      ask: w.deal.ask,
      sources: [
        noord,
        gmail(
          w.labels.threadJoost,
          w.deal.threadTitle,
          w.deal.threadSnippet,
          w.date("29 Nov")
        ),
      ],
    },
  };
};

const english: Words = {
  date: (given) => given,
  drafts: {
    title: "5 replies drafted",
    why: "Five emails this morning, each reply ready in your voice.",
    count: "5",
    chip: "5 drafts",
    subjects: [
      "Copy of invoice 2024-118",
      "When does the pilot start?",
      "Lunch on Thursday",
      "Access to the dashboard",
      "Agenda for 11:00",
    ],
    previews: [
      "Of course, here is the invoice again.",
      "We start on 1 January with your warehouse team.",
      "Thursday at 12:30 works for me.",
      "I have asked Femke to give you access today.",
      "Here is what I would like to cover at 11.",
    ],
    bodies: [
      "Hi Marieke,\n\nOf course, here is invoice 2024-118 again, attached as a PDF. It is the same as the one from 4 November.\n\nKind regards,\nSanne",
      "Hi Joost,\n\nWe start on 1 January with your warehouse team. You will have the onboarding plan by Thursday.\n\nBest,\nSanne",
      "Hi Eva,\n\nThursday at 12:30 works for me. Shall we meet at the café downstairs?\n\nSanne",
      "Hi Daan,\n\nI have asked Femke to give you access to the dashboard today. You will get an email once it is set up.\n\nSanne",
      "Hi Sophie,\n\nHere is what I would like to cover at 11: the 3-year price, the support numbers since September, and the start date.\n\nSee you then,\nSanne",
    ],
    asked: [
      "Could you send me invoice 2024-118 again? I can't find it.",
      "When do we start with the pilot? The team is asking.",
      "Lunch on Thursday, are you free?",
      "I can't open the dashboard yet. Who can give me access?",
      "What would you like to cover at 11?",
    ],
    invoiceFile: "invoice-2024-118.pdf",
  },
  meeting: {
    title: "Van Dijk renewal at 11:00",
    name: "Van Dijk renewal",
    why: "Thomas waits on the 3-year price; the quote is ready.",
    chip: "in 40 min",
    standup: "Team stand-up",
    lunch: "Lunch with Eva",
    roles: [
      "CFO · Van Dijk Logistics",
      "Operations lead · Van Dijk Logistics",
      "Finance lead · Noordkade",
    ],
    cares: [
      "A fixed price for three years before he signs.",
      "Fewer support tickets for her warehouse team.",
      "Renewing at last year's margin.",
    ],
    lastMails: [
      "Re: Renewal terms, 27 Nov",
      "Agenda for 11:00, this morning",
      "",
    ],
    prep: [
      "Finance wants a 3-year price before they sign.",
      "Keep last year's 8% for year one, then 5%: the deal stays at €48K a year.",
      "Thomas asked whether support stays included at the same level.",
    ],
    from: [
      "From Attio, a note of 18 Nov",
      "From Attio, the deal, 28 Nov",
      "From Gmail, Thomas, 27 Nov",
    ],
    story: [
      "First call",
      "Proposal sent",
      "Renewal call",
      "Today, the 3-year price",
    ],
    dealSnippet: "Negotiation · €48K a year · renews 4 Dec",
    threadTitle: "Re: Renewal terms",
    threadSnippet:
      "Does the support we have now stay included at the same level if we sign for three years?",
    callTitle: "Van Dijk check-in",
    callSnippet:
      "Budget for next year is approved; finance wants a 3-year price first.",
    noteTitle: "Note on Van Dijk",
    noteSnippet:
      "Thomas needs a fixed 3-year price for finance before signing.",
    proposalTitle: "Proposal for Van Dijk Logistics",
    proposalSnippet:
      "The proposal for the warehouse team, as discussed on 12 September.",
  },
  message: {
    title: "Tell #finance",
    why: "Kestrel moves payment to 14 days; finance pays them on Friday.",
    chip: "Slack",
    text: "Heads up: Kestrel Cleaning moves payment to 14 days from 1 December. I've asked whether our contract can keep 30 days and will share their answer here.",
  },
  deal: {
    title: "Noord Freight signed",
    why: "Joost expects the onboarding plan by Thursday.",
    stage: "Won",
    facts: [
      ["Sales cycle", "41 days"],
      ["Seats", "12"],
    ],
    steps: ["Signed", "Kick-off", "Warehouse live", "Exact linked"],
    ask: "Help me draft the onboarding plan for Noord Freight.",
    dealSnippet: "Won · €36K a year · 12 seats",
    threadTitle: "Signed contract",
    threadSnippet:
      "Here is the signed contract. When can we expect the onboarding plan?",
  },
  labels: {
    renewal: "Van Dijk renewal",
    deal: "Noord Freight",
    threadThomas: "Thomas's mail",
    threadJoost: "Joost's mail",
    call: "Call, 18 Nov",
    note: "Note",
    proposal: "Proposal",
    firstCall: "First call",
  },
};

const dutchMonths: Record<string, string> = {
  Sep: "sep",
  Oct: "okt",
  Nov: "nov",
};

const dutch: Words = {
  date: (given) => {
    const [day = "", month = ""] = given.split(" ");
    return `${day} ${dutchMonths[month] ?? month}`;
  },
  drafts: {
    title: "5 antwoorden klaargezet",
    why: "Vijf mails vanochtend, elk antwoord klaar in jouw toon.",
    count: "5",
    chip: "5 concepten",
    subjects: [
      "Kopie van factuur 2024-118",
      "Wanneer begint de pilot?",
      "Lunch donderdag",
      "Toegang tot het dashboard",
      "Agenda voor 11:00",
    ],
    previews: [
      "Natuurlijk, hier is de factuur nog een keer.",
      "We beginnen op 1 januari met jullie magazijnteam.",
      "Donderdag om 12:30 komt mij goed uit.",
      "Ik heb Femke gevraagd je vandaag toegang te geven.",
      "Dit wil ik om 11 uur graag bespreken.",
    ],
    bodies: [
      "Hoi Marieke,\n\nNatuurlijk, hier is factuur 2024-118 nog een keer, als pdf in de bijlage. Hij is gelijk aan die van 4 november.\n\nGroet,\nSanne",
      "Hoi Joost,\n\nWe beginnen op 1 januari met jullie magazijnteam. Het onboardingplan heb je donderdag.\n\nGroet,\nSanne",
      "Hoi Eva,\n\nDonderdag om 12:30 komt mij goed uit. Zullen we afspreken in het café beneden?\n\nSanne",
      "Hoi Daan,\n\nIk heb Femke gevraagd je vandaag toegang tot het dashboard te geven. Je krijgt een mail zodra het klaar is.\n\nSanne",
      "Hoi Sophie,\n\nDit wil ik om 11 uur graag bespreken: de prijs voor 3 jaar, de supportcijfers sinds september en de startdatum.\n\nTot straks,\nSanne",
    ],
    asked: [
      "Kun je factuur 2024-118 nog eens sturen? Ik kan hem niet vinden.",
      "Wanneer beginnen we met de pilot? Het team vraagt ernaar.",
      "Lunch donderdag, kun je?",
      "Ik kan het dashboard nog niet openen. Wie kan me toegang geven?",
      "Wat wil je om 11 uur bespreken?",
    ],
    invoiceFile: "factuur-2024-118.pdf",
  },
  meeting: {
    title: "Verlenging Van Dijk om 11:00",
    name: "Verlenging Van Dijk",
    why: "Thomas wacht op de prijs voor 3 jaar; de offerte staat klaar.",
    chip: "over 40 min",
    standup: "Teamoverleg",
    lunch: "Lunch met Eva",
    roles: [
      "CFO · Van Dijk Logistics",
      "Operations · Van Dijk Logistics",
      "Hoofd financiën · Noordkade",
    ],
    cares: [
      "Een vaste prijs voor drie jaar voordat hij tekent.",
      "Minder supporttickets voor haar magazijnteam.",
      "Verlengen tegen de marge van vorig jaar.",
    ],
    lastMails: [
      "Re: Voorwaarden verlenging, 27 nov",
      "Agenda voor 11:00, vanochtend",
      "",
    ],
    prep: [
      "Finance wil een prijs voor 3 jaar voordat ze tekenen.",
      "Houd het eerste jaar de 8% van vorig jaar aan, daarna 5%: de deal blijft €48K per jaar.",
      "Thomas vroeg of support op hetzelfde niveau inbegrepen blijft.",
    ],
    from: [
      "Uit Attio, een notitie van 18 nov",
      "Uit Attio, de deal, 28 nov",
      "Uit Gmail, Thomas, 27 nov",
    ],
    story: [
      "Eerste gesprek",
      "Voorstel gestuurd",
      "Gesprek over verlenging",
      "Vandaag, de prijs voor 3 jaar",
    ],
    dealSnippet: "Onderhandeling · €48K per jaar · verloopt 4 dec",
    threadTitle: "Re: Voorwaarden verlenging",
    threadSnippet:
      "Blijft de support die we nu hebben op hetzelfde niveau inbegrepen als we voor drie jaar tekenen?",
    callTitle: "Overleg Van Dijk",
    callSnippet:
      "Het budget voor volgend jaar is rond; finance wil eerst een prijs voor 3 jaar.",
    noteTitle: "Notitie over Van Dijk",
    noteSnippet:
      "Thomas heeft voor finance een vaste prijs voor 3 jaar nodig voordat hij tekent.",
    proposalTitle: "Voorstel voor Van Dijk Logistics",
    proposalSnippet:
      "Het voorstel voor het magazijnteam, zoals besproken op 12 september.",
  },
  message: {
    title: "Laat #finance weten",
    why: "Kestrel gaat naar 14 dagen betalen; finance betaalt ze vrijdag.",
    chip: "Slack",
    text: "Even ter info: Kestrel Cleaning gaat vanaf 1 december naar 14 dagen betalen. Ik heb gevraagd of ons contract op 30 dagen kan blijven en deel hun antwoord hier.",
  },
  deal: {
    title: "Noord Freight heeft getekend",
    why: "Joost verwacht het onboardingplan voor donderdag.",
    stage: "Gewonnen",
    facts: [
      ["Doorlooptijd", "41 dagen"],
      ["Licenties", "12"],
    ],
    steps: ["Getekend", "Kick-off", "Magazijn live", "Exact gekoppeld"],
    ask: "Help me het onboardingplan voor Noord Freight op te stellen.",
    dealSnippet: "Gewonnen · €36K per jaar · 12 licenties",
    threadTitle: "Getekend contract",
    threadSnippet:
      "Hierbij het getekende contract. Wanneer kunnen we het onboardingplan verwachten?",
  },
  labels: {
    renewal: "Verlenging Van Dijk",
    deal: "Noord Freight",
    threadThomas: "Mail van Thomas",
    threadJoost: "Mail van Joost",
    call: "Gesprek, 18 nov",
    note: "Notitie",
    proposal: "Voorstel",
    firstCall: "Eerste gesprek",
  },
};

const germanMonths: Record<string, string> = {
  Sep: "Sept.",
  Oct: "Okt.",
  Nov: "Nov.",
};

const german: Words = {
  date: (given) => {
    const [day = "", month = ""] = given.split(" ");
    return `${day}. ${germanMonths[month] ?? month}`;
  },
  drafts: {
    title: "5 Antworten entworfen",
    why: "Fünf E-Mails heute Morgen, jede Antwort fertig in deinem Ton.",
    count: "5",
    chip: "5 Entwürfe",
    subjects: [
      "Kopie der Rechnung 2024-118",
      "Wann startet das Pilotprojekt?",
      "Mittagessen am Donnerstag",
      "Zugang zum Dashboard",
      "Agenda für 11:00",
    ],
    previews: [
      "Natürlich, hier ist die Rechnung noch einmal.",
      "Wir starten am 1. Januar mit eurem Lagerteam.",
      "Donnerstag um 12:30 passt mir gut.",
      "Ich habe Femke gebeten, dir heute Zugang zu geben.",
      "Das möchte ich um 11 Uhr besprechen.",
    ],
    bodies: [
      "Hallo Marieke,\n\nnatürlich, hier ist die Rechnung 2024-118 noch einmal, als PDF im Anhang. Sie ist dieselbe wie die vom 4. November.\n\nViele Grüße\nSanne",
      "Hallo Joost,\n\nwir starten am 1. Januar mit eurem Lagerteam. Den Onboarding-Plan hast du bis Donnerstag.\n\nViele Grüße\nSanne",
      "Hallo Eva,\n\nDonnerstag um 12:30 passt mir gut. Treffen wir uns im Café unten?\n\nSanne",
      "Hallo Daan,\n\nich habe Femke gebeten, dir heute Zugang zum Dashboard zu geben. Du bekommst eine E-Mail, sobald alles eingerichtet ist.\n\nSanne",
      "Hallo Sophie,\n\ndas möchte ich um 11 Uhr besprechen: den Preis für 3 Jahre, die Support-Zahlen seit September und das Startdatum.\n\nBis gleich\nSanne",
    ],
    asked: [
      "Kannst du mir die Rechnung 2024-118 noch einmal schicken? Ich finde sie nicht.",
      "Wann starten wir mit dem Pilotprojekt? Das Team fragt schon.",
      "Mittagessen am Donnerstag, hast du Zeit?",
      "Ich kann das Dashboard noch nicht öffnen. Wer kann mir Zugang geben?",
      "Was möchtest du um 11 Uhr besprechen?",
    ],
    invoiceFile: "rechnung-2024-118.pdf",
  },
  meeting: {
    title: "Verlängerung Van Dijk um 11:00",
    name: "Verlängerung Van Dijk",
    why: "Thomas wartet auf den Preis für 3 Jahre; das Angebot ist fertig.",
    chip: "in 40 Min.",
    standup: "Team-Stand-up",
    lunch: "Mittagessen mit Eva",
    roles: [
      "CFO · Van Dijk Logistics",
      "Leitung Operations · Van Dijk Logistics",
      "Leitung Finanzen · Noordkade",
    ],
    cares: [
      "Ein fester Preis für drei Jahre, bevor er unterschreibt.",
      "Weniger Support-Tickets für ihr Lagerteam.",
      "Verlängern zur Marge des Vorjahres.",
    ],
    lastMails: [
      "Re: Konditionen der Verlängerung, 27. Nov.",
      "Agenda für 11:00, heute Morgen",
      "",
    ],
    prep: [
      "Die Finanzabteilung will einen Preis für 3 Jahre, bevor sie unterschreibt.",
      "Im ersten Jahr die 8% vom Vorjahr halten, danach 5%: Der Deal bleibt bei €48K pro Jahr.",
      "Thomas hat gefragt, ob der Support im gleichen Umfang inklusive bleibt.",
    ],
    from: [
      "Aus Attio, eine Notiz vom 18. Nov.",
      "Aus Attio, der Deal, 28. Nov.",
      "Aus Gmail, Thomas, 27. Nov.",
    ],
    story: [
      "Erstes Gespräch",
      "Angebot verschickt",
      "Gespräch zur Verlängerung",
      "Heute: der Preis für 3 Jahre",
    ],
    dealSnippet: "Verhandlung · €48K pro Jahr · Verlängerung am 4. Dez.",
    threadTitle: "Re: Konditionen der Verlängerung",
    threadSnippet:
      "Bleibt der Support, den wir jetzt haben, im gleichen Umfang inklusive, wenn wir für drei Jahre unterschreiben?",
    callTitle: "Abstimmung Van Dijk",
    callSnippet:
      "Das Budget fürs nächste Jahr ist freigegeben; die Finanzabteilung will zuerst einen Preis für 3 Jahre.",
    noteTitle: "Notiz zu Van Dijk",
    noteSnippet:
      "Thomas braucht für die Finanzabteilung einen festen Preis für 3 Jahre, bevor er unterschreibt.",
    proposalTitle: "Angebot für Van Dijk Logistics",
    proposalSnippet:
      "Das Angebot für das Lagerteam, wie am 12. September besprochen.",
  },
  message: {
    title: "Sag #finance Bescheid",
    why: "Kestrel stellt auf 14 Tage Zahlungsziel um; die Finanzabteilung zahlt am Freitag.",
    chip: "Slack",
    text: "Kurz zur Info: Kestrel Cleaning stellt ab 1. Dezember auf 14 Tage Zahlungsziel um. Ich habe gefragt, ob unser Vertrag bei 30 Tagen bleiben kann, und teile ihre Antwort hier.",
  },
  deal: {
    title: "Noord Freight hat unterschrieben",
    why: "Joost erwartet den Onboarding-Plan bis Donnerstag.",
    stage: "Gewonnen",
    facts: [
      ["Verkaufszyklus", "41 Tage"],
      ["Lizenzen", "12"],
    ],
    steps: ["Unterschrieben", "Kick-off", "Lager live", "Exact verbunden"],
    ask: "Hilf mir, den Onboarding-Plan für Noord Freight zu entwerfen.",
    dealSnippet: "Gewonnen · €36K pro Jahr · 12 Lizenzen",
    threadTitle: "Unterschriebener Vertrag",
    threadSnippet:
      "Anbei der unterschriebene Vertrag. Wann können wir mit dem Onboarding-Plan rechnen?",
  },
  labels: {
    renewal: "Verlängerung Van Dijk",
    deal: "Noord Freight",
    threadThomas: "Mail von Thomas",
    threadJoost: "Mail von Joost",
    call: "Gespräch, 18. Nov.",
    note: "Notiz",
    proposal: "Angebot",
    firstCall: "Erstes Gespräch",
  },
};

const spanishMonths: Record<string, string> = {
  Sep: "sept",
  Oct: "oct",
  Nov: "nov",
};

const spanish: Words = {
  date: (given) => {
    const [day = "", month = ""] = given.split(" ");
    return `${day} ${spanishMonths[month] ?? month}`;
  },
  drafts: {
    title: "5 respuestas preparadas",
    why: "Cinco correos esta mañana, cada respuesta lista con tu tono.",
    count: "5",
    chip: "5 borradores",
    subjects: [
      "Copia de la factura 2024-118",
      "¿Cuándo empieza el piloto?",
      "Comida el jueves",
      "Acceso al panel",
      "Agenda para las 11:00",
    ],
    previews: [
      "Claro, aquí tienes otra vez la factura.",
      "Empezamos el 1 de enero con vuestro equipo de almacén.",
      "El jueves a las 12:30 me va bien.",
      "Le he pedido a Femke que te dé acceso hoy.",
      "Esto es lo que me gustaría tratar a las 11.",
    ],
    bodies: [
      "Hola, Marieke:\n\nClaro, aquí tienes otra vez la factura 2024-118, adjunta en PDF. Es la misma que la del 4 de noviembre.\n\nUn saludo,\nSanne",
      "Hola, Joost:\n\nEmpezamos el 1 de enero con vuestro equipo de almacén. Tendrás el plan de onboarding el jueves.\n\nUn saludo,\nSanne",
      "Hola, Eva:\n\nEl jueves a las 12:30 me va bien. ¿Quedamos en la cafetería de abajo?\n\nSanne",
      "Hola, Daan:\n\nLe he pedido a Femke que te dé acceso al panel hoy. Te llegará un correo en cuanto esté listo.\n\nSanne",
      "Hola, Sophie:\n\nEsto es lo que me gustaría tratar a las 11: el precio a 3 años, las cifras de soporte desde septiembre y la fecha de inicio.\n\nHasta luego,\nSanne",
    ],
    asked: [
      "¿Me puedes enviar otra vez la factura 2024-118? No la encuentro.",
      "¿Cuándo empezamos con el piloto? El equipo lo está preguntando.",
      "¿Comemos el jueves? ¿Tienes hueco?",
      "Todavía no puedo abrir el panel. ¿Quién me puede dar acceso?",
      "¿Qué te gustaría tratar a las 11?",
    ],
    invoiceFile: "factura-2024-118.pdf",
  },
  meeting: {
    title: "Renovación de Van Dijk a las 11:00",
    name: "Renovación de Van Dijk",
    why: "Thomas espera el precio a 3 años; el presupuesto está listo.",
    chip: "en 40 min",
    standup: "Reunión de equipo",
    lunch: "Comida con Eva",
    roles: [
      "CFO · Van Dijk Logistics",
      "Responsable de operaciones · Van Dijk Logistics",
      "Responsable de finanzas · Noordkade",
    ],
    cares: [
      "Un precio fijo a tres años antes de firmar.",
      "Menos tickets de soporte para su equipo de almacén.",
      "Renovar con el margen del año pasado.",
    ],
    lastMails: [
      "Re: Condiciones de la renovación, 27 nov",
      "Agenda para las 11:00, esta mañana",
      "",
    ],
    prep: [
      "Finanzas quiere un precio a 3 años antes de firmar.",
      "Mantén el 8% del año pasado el primer año y luego un 5%: el acuerdo se queda en €48K al año.",
      "Thomas preguntó si el soporte sigue incluido al mismo nivel.",
    ],
    from: [
      "De Attio, una nota del 18 nov",
      "De Attio, la oportunidad, 28 nov",
      "De Gmail, Thomas, 27 nov",
    ],
    story: [
      "Primera llamada",
      "Propuesta enviada",
      "Llamada de renovación",
      "Hoy, el precio a 3 años",
    ],
    dealSnippet: "Negociación · €48K al año · se renueva el 4 dic",
    threadTitle: "Re: Condiciones de la renovación",
    threadSnippet:
      "¿El soporte que tenemos ahora sigue incluido al mismo nivel si firmamos por tres años?",
    callTitle: "Seguimiento con Van Dijk",
    callSnippet:
      "El presupuesto del año que viene está aprobado; finanzas quiere primero un precio a 3 años.",
    noteTitle: "Nota sobre Van Dijk",
    noteSnippet:
      "Thomas necesita un precio fijo a 3 años para finanzas antes de firmar.",
    proposalTitle: "Propuesta para Van Dijk Logistics",
    proposalSnippet:
      "La propuesta para el equipo de almacén, como hablamos el 12 de septiembre.",
  },
  message: {
    title: "Avisa a #finance",
    why: "Kestrel pasa el pago a 14 días; finanzas les paga el viernes.",
    chip: "Slack",
    text: "Un aviso: Kestrel Cleaning pasa el pago a 14 días a partir del 1 de diciembre. He preguntado si nuestro contrato puede mantener los 30 días y compartiré su respuesta aquí.",
  },
  deal: {
    title: "Noord Freight ha firmado",
    why: "Joost espera el plan de onboarding para el jueves.",
    stage: "Ganada",
    facts: [
      ["Ciclo de venta", "41 días"],
      ["Licencias", "12"],
    ],
    steps: ["Firmado", "Arranque", "Almacén en marcha", "Exact conectado"],
    ask: "Ayúdame a redactar el plan de onboarding de Noord Freight.",
    dealSnippet: "Ganada · €36K al año · 12 licencias",
    threadTitle: "Contrato firmado",
    threadSnippet:
      "Te adjunto el contrato firmado. ¿Cuándo podemos esperar el plan de onboarding?",
  },
  labels: {
    renewal: "Renovación de Van Dijk",
    deal: "Noord Freight",
    threadThomas: "Correo de Thomas",
    threadJoost: "Correo de Joost",
    call: "Llamada, 18 nov",
    note: "Nota",
    proposal: "Propuesta",
    firstCall: "Primera llamada",
  },
};

const frenchMonths: Record<string, string> = {
  Sep: "sept.",
  Oct: "oct.",
  Nov: "nov.",
};

const french: Words = {
  date: (given) => {
    const [day = "", month = ""] = given.split(" ");
    return `${day} ${frenchMonths[month] ?? month}`;
  },
  drafts: {
    title: "5 réponses préparées",
    why: "Cinq e-mails ce matin, chaque réponse prête dans votre style.",
    count: "5",
    chip: "5 brouillons",
    subjects: [
      "Copie de la facture 2024-118",
      "Quand commence le pilote ?",
      "Déjeuner jeudi",
      "Accès au tableau de bord",
      "Ordre du jour de 11:00",
    ],
    previews: [
      "Bien sûr, voici de nouveau la facture.",
      "Nous commençons le 1er janvier avec votre équipe d’entrepôt.",
      "Jeudi à 12:30, ça me convient.",
      "J’ai demandé à Femke de vous donner accès aujourd’hui.",
      "Voici ce que j’aimerais aborder à 11 h.",
    ],
    bodies: [
      "Bonjour Marieke,\n\nBien sûr, voici de nouveau la facture 2024-118, en pièce jointe au format PDF. C’est la même que celle du 4 novembre.\n\nCordialement,\nSanne",
      "Bonjour Joost,\n\nNous commençons le 1er janvier avec votre équipe d’entrepôt. Vous aurez le plan d’onboarding d’ici jeudi.\n\nBien à vous,\nSanne",
      "Bonjour Eva,\n\nJeudi à 12:30, ça me convient. On se retrouve au café en bas ?\n\nSanne",
      "Bonjour Daan,\n\nJ’ai demandé à Femke de vous donner accès au tableau de bord aujourd’hui. Vous recevrez un e-mail dès que ce sera fait.\n\nSanne",
      "Bonjour Sophie,\n\nVoici ce que j’aimerais aborder à 11 h : le prix sur 3 ans, les chiffres du support depuis septembre et la date de démarrage.\n\nÀ tout à l’heure,\nSanne",
    ],
    asked: [
      "Pourriez-vous me renvoyer la facture 2024-118 ? Je ne la trouve plus.",
      "Quand commençons-nous le pilote ? L’équipe pose la question.",
      "Déjeuner jeudi, vous êtes disponible ?",
      "Je n’arrive pas encore à ouvrir le tableau de bord. Qui peut me donner accès ?",
      "Que souhaitez-vous aborder à 11 h ?",
    ],
    invoiceFile: "facture-2024-118.pdf",
  },
  meeting: {
    title: "Renouvellement Van Dijk à 11:00",
    name: "Renouvellement Van Dijk",
    why: "Thomas attend le prix sur 3 ans ; le devis est prêt.",
    chip: "dans 40 min",
    standup: "Point d’équipe",
    lunch: "Déjeuner avec Eva",
    roles: [
      "CFO · Van Dijk Logistics",
      "Responsable des opérations · Van Dijk Logistics",
      "Responsable financière · Noordkade",
    ],
    cares: [
      "Un prix fixe sur trois ans avant de signer.",
      "Moins de tickets de support pour son équipe d’entrepôt.",
      "Renouveler avec la marge de l’an dernier.",
    ],
    lastMails: [
      "Re: Conditions du renouvellement, 27 nov.",
      "Ordre du jour de 11:00, ce matin",
      "",
    ],
    prep: [
      "La direction financière veut un prix sur 3 ans avant de signer.",
      "Gardez les 8% de l’an dernier la première année, puis 5% : le contrat reste à €48K par an.",
      "Thomas a demandé si le support reste inclus au même niveau.",
    ],
    from: [
      "Dans Attio, une note du 18 nov.",
      "Dans Attio, l’affaire, 28 nov.",
      "Dans Gmail, Thomas, 27 nov.",
    ],
    story: [
      "Premier appel",
      "Proposition envoyée",
      "Appel de renouvellement",
      "Aujourd’hui, le prix sur 3 ans",
    ],
    dealSnippet: "Négociation · €48K par an · renouvellement le 4 déc.",
    threadTitle: "Re: Conditions du renouvellement",
    threadSnippet:
      "Le support dont nous disposons aujourd’hui reste-t-il inclus au même niveau si nous signons pour trois ans ?",
    callTitle: "Point Van Dijk",
    callSnippet:
      "Le budget de l’an prochain est validé ; la direction financière veut d’abord un prix sur 3 ans.",
    noteTitle: "Note sur Van Dijk",
    noteSnippet:
      "Thomas a besoin d’un prix fixe sur 3 ans pour la direction financière avant de signer.",
    proposalTitle: "Proposition pour Van Dijk Logistics",
    proposalSnippet:
      "La proposition pour l’équipe d’entrepôt, comme convenu le 12 septembre.",
  },
  message: {
    title: "Prévenir #finance",
    why: "Kestrel passe à un paiement à 14 jours ; la finance les règle vendredi.",
    chip: "Slack",
    text: "Pour info : Kestrel Cleaning passe à un paiement à 14 jours à partir du 1er décembre. J’ai demandé si notre contrat peut rester à 30 jours et je partagerai leur réponse ici.",
  },
  deal: {
    title: "Noord Freight a signé",
    why: "Joost attend le plan d’onboarding d’ici jeudi.",
    stage: "Gagnée",
    facts: [
      ["Cycle de vente", "41 jours"],
      ["Licences", "12"],
    ],
    steps: ["Signé", "Lancement", "Entrepôt en service", "Exact connecté"],
    ask: "Aide-moi à rédiger le plan d’onboarding de Noord Freight.",
    dealSnippet: "Gagnée · €36K par an · 12 licences",
    threadTitle: "Contrat signé",
    threadSnippet:
      "Voici le contrat signé. Quand pouvons-nous attendre le plan d’onboarding ?",
  },
  labels: {
    renewal: "Renouvellement Van Dijk",
    deal: "Noord Freight",
    threadThomas: "E-mail de Thomas",
    threadJoost: "E-mail de Joost",
    call: "Appel, 18 nov.",
    note: "Note",
    proposal: "Proposition",
    firstCall: "Premier appel",
  },
};

const days = {
  en: dayOf(english),
  nl: dayOf(dutch),
  de: dayOf(german),
  es: dayOf(spanish),
  fr: dayOf(french),
};

/**
 * The board's cards in the page's language: Dutch, German, Spanish or
 * French by the locale's prefix, English otherwise.
 */
export const labDayFor = (locale: string): LabDay => {
  if (locale.startsWith("nl")) {
    return days.nl;
  }
  if (locale.startsWith("de")) {
    return days.de;
  }
  if (locale.startsWith("es")) {
    return days.es;
  }
  if (locale.startsWith("fr")) {
    return days.fr;
  }
  return days.en;
};
