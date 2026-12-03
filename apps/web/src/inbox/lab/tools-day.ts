// The sample day's cards from other tools (clean-day.tsx): a document to
// approve in SharePoint, a mention in Notion, an issue in Linear, a
// comment in Google Docs, a lead in HubSpot, a task in Asana, a call in
// Zoom, a comment in Figma, a question in Teams, and one from a tool
// Grasp has no card of its own for. Like lab-day.ts these are the Brain's
// words, written in the person's language, so not the catalog's.

/** Who wrote something a card shows. */
export interface ToolPerson {
  name: string;
  role: string;
}

/** A card from another tool, in one language. */
export interface ToolCard {
  id: string;
  title: string;
  why: string;
  /** The small state's key detail. */
  detail: string;
  /** The account or workspace, for the logo's hover card. */
  account: string;
  href: string;
  /** What was written, and by whom: a comment, a mention, a message. */
  quote?: { from: ToolPerson; text: string; when: string };
  /** A document, an issue, a file: its name and one line about it. */
  thing?: { name: string; meta: string };
  /** The reply Grasp drafted, when the card answers. */
  reply?: string;
}

/** The tool cards' words, by card. */
export interface ToolDay {
  sharepoint: ToolCard;
  notion: ToolCard;
  linear: ToolCard;
  docs: ToolCard;
  hubspot: ToolCard;
  asana: ToolCard;
  zoom: ToolCard;
  figma: ToolCard;
  teams: ToolCard;
  other: ToolCard & { tool: string };
}

const lisa = (role: string): ToolPerson => ({ name: "Lisa Martens", role });
const daan = (role: string): ToolPerson => ({ name: "Daan Visser", role });
const femke = (role: string): ToolPerson => ({ name: "Femke de Groot", role });

const english: ToolDay = {
  sharepoint: {
    id: "sharepoint",
    title: "Approve the Kestrel contract",
    why: "Lisa changed the payment terms; legal needs your yes by Friday.",
    detail: "Version 3 · 12 pages",
    account: "Noordkade · Contracts",
    href: "https://www.microsoft.com/microsoft-365/sharepoint",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contracts · 12 pages · changed 30 Nov",
    },
    quote: {
      from: lisa("Legal, Noordkade"),
      text: "Payment moves to 14 days in clause 4.2. The rest is as before.",
      when: "30 Nov",
    },
  },
  notion: {
    id: "notion",
    title: "Daan asked you in Launch plan",
    why: "He needs the go-live date to finish the page.",
    detail: "A mention in Launch plan",
    account: "Noordkade workspace",
    href: "https://www.notion.so/",
    quote: {
      from: daan("Operations, Noordkade Finance"),
      text: "@Sanne when do we go live with Noord Freight? I'll put it in the timeline.",
      when: "09:40",
    },
    reply:
      "We go live on 1 January with the warehouse team; I'll confirm on Thursday.",
  },
  linear: {
    id: "linear",
    title: "GRA-214 is yours",
    why: "Invoices from Kestrel fail to import; Femke assigned it to you.",
    detail: "GRA-214 · High",
    account: "Noordkade · Finance team",
    href: "https://linear.app/",
    thing: {
      name: "GRA-214 · Kestrel invoices fail to import",
      meta: "High priority · Cycle 48",
    },
  },
  docs: {
    id: "docs",
    title: "A comment on the Q4 summary",
    why: "Femke asks for the survey numbers before Friday.",
    detail: "1 open comment",
    account: "sanne@noordkade.nl",
    href: "https://docs.google.com/",
    quote: {
      from: femke("Finance lead"),
      text: "Can you add the survey results here? The board reads this on Monday.",
      when: "Yesterday",
    },
    reply: "Added them under section 3, with the response rate.",
  },
  hubspot: {
    id: "hubspot",
    title: "A new lead from the website",
    why: "Bakkerij Smit asked for a demo; nobody owns them yet.",
    detail: "Bakkerij Smit · demo",
    account: "Noordkade portal",
    href: "https://app.hubspot.com/",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Asked for a demo · 40 employees",
    },
  },
  asana: {
    id: "asana",
    title: "Send the Q4 forecast",
    why: "Due today in Finance close.",
    detail: "Due today",
    account: "Noordkade · Finance close",
    href: "https://app.asana.com/",
    thing: {
      name: "Send the Q4 forecast to the board",
      meta: "Due today · Finance close",
    },
  },
  zoom: {
    id: "zoom",
    title: "Supplier review at 14:00",
    why: "Lisa set up the call; the agenda is in the invite.",
    detail: "14:00 · 45 min",
    account: "sanne@noordkade.nl",
    href: "https://zoom.us/",
    thing: {
      name: "Supplier review",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    id: "figma",
    title: "Daan commented on the invoice screen",
    why: "He wants your eye on the new totals row.",
    detail: "1 comment · Invoice v2",
    account: "Noordkade team",
    href: "https://www.figma.com/",
    quote: {
      from: daan("Design, Noordkade"),
      text: "Is the VAT line clear enough now, or should it sit under the total?",
      when: "11:05",
    },
    reply: "Under the total reads better; keep the label as it is.",
  },
  teams: {
    id: "teams",
    title: "Lisa asks in #operations",
    why: "Whether Friday's payment run can wait a day.",
    detail: "A question in #operations",
    account: "Noordkade",
    href: "https://teams.microsoft.com/",
    quote: {
      from: lisa("Operations"),
      text: "Can the Friday payment run move to Monday? Kestrel's new terms start then.",
      when: "10:12",
    },
    reply: "Yes, Monday works. I'll tell the bank.",
  },
  other: {
    id: "other",
    tool: "Personio",
    title: "Approve Femke's leave",
    why: "23 to 27 December; nobody else is away then.",
    detail: "23–27 Dec · 5 days",
    account: "Noordkade",
    href: "https://www.personio.com/",
    thing: {
      name: "Femke de Groot · 5 days",
      meta: "23 to 27 December · holiday",
    },
  },
};

const dutch: ToolDay = {
  sharepoint: {
    ...english.sharepoint,
    title: "Keur het Kestrel-contract goed",
    why: "Lisa paste de betaaltermijn aan; juridisch wil vrijdag je akkoord.",
    detail: "Versie 3 · 12 pagina's",
    account: "Noordkade · Contracten",
    thing: {
      name: "Kestrel Cleaning – contract v3.docx",
      meta: "Noordkade › Contracten · 12 pagina's · gewijzigd 30 nov",
    },
    quote: {
      from: lisa("Juridisch, Noordkade"),
      text: "De betaaltermijn gaat in artikel 4.2 naar 14 dagen. De rest blijft gelijk.",
      when: "30 nov",
    },
  },
  notion: {
    ...english.notion,
    title: "Daan vroeg je iets in Lanceringsplan",
    why: "Hij heeft de livedatum nodig om de pagina af te maken.",
    detail: "Een vermelding in Lanceringsplan",
    quote: {
      from: daan("Operations, Noordkade Finance"),
      text: "@Sanne wanneer gaan we live met Noord Freight? Dan zet ik het in de tijdlijn.",
      when: "09:40",
    },
    reply:
      "We gaan op 1 januari live met het magazijnteam; donderdag bevestig ik het.",
  },
  linear: {
    ...english.linear,
    title: "GRA-214 is van jou",
    why: "Facturen van Kestrel komen niet binnen; Femke wees het aan jou toe.",
    detail: "GRA-214 · Hoog",
    account: "Noordkade · Financeteam",
    thing: {
      name: "GRA-214 · Facturen van Kestrel komen niet binnen",
      meta: "Hoge prioriteit · Cyclus 48",
    },
  },
  docs: {
    ...english.docs,
    title: "Een opmerking in de Q4-samenvatting",
    why: "Femke wil vóór vrijdag de enquêtecijfers.",
    detail: "1 open opmerking",
    quote: {
      from: femke("Hoofd finance"),
      text: "Kun je hier de enquêteresultaten toevoegen? Het bestuur leest dit maandag.",
      when: "Gisteren",
    },
    reply: "Toegevoegd onder paragraaf 3, met het responspercentage.",
  },
  hubspot: {
    ...english.hubspot,
    title: "Een nieuwe lead via de website",
    why: "Bakkerij Smit vroeg om een demo; nog niemand is eigenaar.",
    detail: "Bakkerij Smit · demo",
    thing: {
      name: "Marieke de Boer · Bakkerij Smit",
      meta: "Vroeg om een demo · 40 medewerkers",
    },
  },
  asana: {
    ...english.asana,
    title: "Stuur de Q4-prognose",
    why: "Vandaag af in Financiële afsluiting.",
    detail: "Vandaag af",
    account: "Noordkade · Financiële afsluiting",
    thing: {
      name: "Stuur de Q4-prognose naar het bestuur",
      meta: "Vandaag af · Financiële afsluiting",
    },
  },
  zoom: {
    ...english.zoom,
    title: "Leveranciersoverleg om 14:00",
    why: "Lisa plande het gesprek; de agenda staat in de uitnodiging.",
    detail: "14:00 · 45 min",
    thing: {
      name: "Leveranciersoverleg",
      meta: "14:00 – 14:45 · Lisa Martens, Daan Visser",
    },
  },
  figma: {
    ...english.figma,
    title: "Daan reageerde op het factuurscherm",
    why: "Hij wil dat je naar de nieuwe totaalregel kijkt.",
    detail: "1 opmerking · Factuur v2",
    quote: {
      from: daan("Ontwerp, Noordkade"),
      text: "Is de btw-regel nu duidelijk genoeg, of moet hij onder het totaal?",
      when: "11:05",
    },
    reply: "Onder het totaal leest beter; laat het label zoals het is.",
  },
  teams: {
    ...english.teams,
    title: "Lisa vraagt iets in #operations",
    why: "Of de betaalrun van vrijdag een dag kan wachten.",
    detail: "Een vraag in #operations",
    quote: {
      from: lisa("Operations"),
      text: "Kan de betaalrun van vrijdag naar maandag? Dan gaan de nieuwe termijnen van Kestrel in.",
      when: "10:12",
    },
    reply: "Ja, maandag kan. Ik laat het de bank weten.",
  },
  other: {
    ...english.other,
    title: "Keur het verlof van Femke goed",
    why: "23 tot en met 27 december; er is dan verder niemand weg.",
    detail: "23–27 dec · 5 dagen",
    thing: {
      name: "Femke de Groot · 5 dagen",
      meta: "23 tot en met 27 december · vakantie",
    },
  },
};

/** The tool cards in the person's language: Dutch, else English. */
export const toolDayFor = (locale: string): ToolDay =>
  locale.startsWith("nl") ? dutch : english;
