import {
  AttioLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
  GranolaLogo,
} from "../connections/brand-logos.ts";
import type { Day, DayCard, DaySource } from "./day.ts";

// A day as the Brain would write it for a person with their email,
// calendar, Granola and Attio, their CRM, connected: the Inbox shows it beside what
// waits on them until the Brain writes their own (day.ts). Its words are
// the Brain's, as the person's own data would be, so they are not the
// catalog's: the Brain writes in the person's language, here English or
// Dutch (`sampleDayFor`), so a Dutch page never mixes in English cards.

const granola = (detail: string): DaySource => ({
  name: "Granola",
  detail,
  logo: GranolaLogo,
  href: "https://notes.granola.ai/",
});
const gmail = (detail: string): DaySource => ({
  name: "Gmail",
  detail,
  logo: GmailLogo,
  href: "https://mail.google.com/",
});
const calendar = (detail: string): DaySource => ({
  name: "Google Calendar",
  detail,
  logo: GoogleCalendarLogo,
  href: "https://calendar.google.com/",
});
const drive = (detail: string): DaySource => ({
  name: "Google Drive",
  detail,
  logo: GoogleDriveLogo,
  href: "https://drive.google.com/",
});
const attio = (detail: string): DaySource => ({
  name: "Attio",
  detail,
  logo: AttioLogo,
  href: "https://app.attio.com/",
});

/** A card's words in one language: everything the Brain writes on it. */
type CardWords = Pick<
  DayCard,
  "title" | "why" | "action" | "ask" | "tags" | "choices"
> & {
  short: string;
  facts: string[][];
  points: string[];
  /** Each source's detail, in the card's order: its own, then the brief's. */
  details: string[];
};

/** The day's words in one language. */
interface DayWords {
  note: string;
  cards: Record<
    "vanDijk" | "femke" | "lisa" | "drafts" | "noord" | "contracts",
    CardWords
  >;
}

const english: DayWords = {
  note: "The Van Dijk renewal at 11:00 matters most today. Five replies are drafted and wait for you.",
  cards: {
    vanDijk: {
      short: "Van Dijk renewal",
      tags: ["11:00", "Renewal"],
      title: "Van Dijk renewal at 11:00",
      why: "Thomas still waits on the 3-year price. Grasp drafted the quote from last year's terms.",
      facts: [
        ["Contract", "€48K"],
        ["Renews in", "3 days"],
        ["Win chance", "70%"],
      ],
      choices: [],
      action: "Prepare",
      ask: "Prepare me for the Van Dijk renewal check-in at 11:00.",
      points: [
        "On 18 November Thomas said next year's budget is approved, but finance wants a 3-year price before they sign.",
        "Last year's discount was 8%. The draft keeps it for the first year and steps down to 5%.",
        "Support tickets are down from 14 to 3 since September: a good opening.",
      ],
      details: [
        "Call, 18 Nov",
        "Call, 18 Nov",
        "Thread with Thomas",
        "Van Dijk renewal",
      ],
    },
    femke: {
      short: "Femke's hiring plan",
      tags: ["Before Thursday", "Hiring"],
      title: "Femke waits on the hiring plan",
      why: "It goes to the board on Thursday and needs your sign-off first.",
      facts: [],
      choices: [],
      action: "Review the plan",
      ask: "Summarise the Q1 hiring plan Femke sent and what she needs from me.",
      points: [
        "The plan adds two account managers in Q1.",
        "The budget fits the plan you approved in October.",
      ],
      details: ["Hiring plan", "Hiring plan, 30 Nov", "Q1 hiring plan"],
    },
    lisa: {
      short: "Lisa Martens",
      tags: ["14:00", "Interview"],
      title: "Interview with Lisa Martens at 14:00",
      why: "Her CV and the round-1 scorecard are ready, with three questions on her pipeline story.",
      facts: [],
      choices: [],
      action: "Open the brief",
      ask: "Prepare me for the interview with Lisa Martens at 14:00.",
      points: [
        "Round 1 scored her strong on discovery and weaker on forecasting.",
        "She grew a territory from €1.2M to €2M in two years.",
        "Ask about the six months between her last two roles.",
      ],
      details: [
        "CV and scorecard",
        "CV, Lisa Martens",
        "Round 1, 21 Nov",
        "Today, 14:00",
      ],
    },
    drafts: {
      short: "5 drafts",
      tags: ["5 drafts", "Email"],
      title: "5 replies drafted",
      why: "In your voice, from this morning's email. Nothing is sent until you say so.",
      facts: [],
      choices: [],
      action: "Go through drafts",
      ask: "Go through this morning's drafted replies with me.",
      points: [
        "Marieke at Bakkerij Smit asked for a copy of invoice 2024-118.",
        "Joost at Noord Freight asked when the pilot starts.",
        "Eva and Daan asked about lunch on Thursday and dashboard access.",
        "Sophie at Van Dijk asked for the agenda for 11:00.",
      ],
      details: ["5 threads", "5 threads, this morning"],
    },
    noord: {
      short: "Noord Freight onboarding",
      tags: ["Won", "€36K"],
      title: "Noord Freight signed",
      why: "Joost expects the onboarding plan by Thursday.",
      facts: [
        ["Deal", "€36K"],
        ["Sales cycle", "41 days"],
        ["Seats", "12"],
      ],
      choices: [],
      action: "Draft the plan",
      ask: "Help me draft the onboarding plan for Noord Freight.",
      points: [
        "They start on 1 January with the warehouse team.",
        "They asked twice about the Exact integration.",
      ],
      details: ["Deal won", "Noord Freight", "Thread with Joost"],
    },
    contracts: {
      short: "Supplier contracts",
      tags: ["Question"],
      title: "Who owns supplier contracts now?",
      why: "Pieter moved to finance, and three contracts still name him.",
      facts: [],
      choices: ["Pieter", "Femke", "Someone else"],
      action: "Answer",
      ask: "Who should own the supplier contracts Pieter had?",
      points: [
        "The contracts renew in February, March and June.",
        "Grasp asks the owner before each renewal.",
      ],
      details: ["3 contracts", "Supplier contracts"],
    },
  },
};

const dutch: DayWords = {
  note: "De verlenging met Van Dijk om 11:00 is vandaag het belangrijkst. Vijf antwoorden staan klaar en wachten op je.",
  cards: {
    vanDijk: {
      short: "Verlenging Van Dijk",
      tags: ["11:00", "Verlenging"],
      title: "Verlenging Van Dijk om 11:00",
      why: "Thomas wacht nog op de prijs voor 3 jaar. Grasp zette de offerte klaar op basis van vorig jaar.",
      facts: [
        ["Contract", "€48K"],
        ["Verloopt over", "3 dagen"],
        ["Kans", "70%"],
      ],
      choices: [],
      action: "Voorbereiden",
      ask: "Bereid me voor op het gesprek over de verlenging met Van Dijk om 11:00.",
      points: [
        "Op 18 november zei Thomas dat het budget voor volgend jaar rond is, maar finance wil eerst een prijs voor 3 jaar.",
        "Vorig jaar was de korting 8%. Het concept houdt die het eerste jaar aan en gaat daarna naar 5%.",
        "Sinds september zijn de supporttickets gedaald van 14 naar 3: een goed begin van het gesprek.",
      ],
      details: [
        "Gesprek, 18 nov",
        "Gesprek, 18 nov",
        "Mail met Thomas",
        "Verlenging Van Dijk",
      ],
    },
    femke: {
      short: "Wervingsplan Femke",
      tags: ["Voor donderdag", "Werving"],
      title: "Femke wacht op het wervingsplan",
      why: "Het gaat donderdag naar het bestuur en heeft eerst jouw akkoord nodig.",
      facts: [],
      choices: [],
      action: "Plan bekijken",
      ask: "Vat het wervingsplan voor Q1 van Femke samen en zeg wat ze van me nodig heeft.",
      points: [
        "Het plan voegt in Q1 twee accountmanagers toe.",
        "Het budget past binnen het plan dat je in oktober goedkeurde.",
      ],
      details: ["Wervingsplan", "Wervingsplan, 30 nov", "Wervingsplan Q1"],
    },
    lisa: {
      short: "Lisa Martens",
      tags: ["14:00", "Sollicitatie"],
      title: "Gesprek met Lisa Martens om 14:00",
      why: "Haar cv en de scorekaart van ronde 1 staan klaar, met drie vragen over haar pipeline.",
      facts: [],
      choices: [],
      action: "Briefing openen",
      ask: "Bereid me voor op het gesprek met Lisa Martens om 14:00.",
      points: [
        "In ronde 1 scoorde ze sterk op discovery en zwakker op forecasting.",
        "Ze liet een regio in twee jaar groeien van €1,2M naar €2M.",
        "Vraag naar de zes maanden tussen haar laatste twee banen.",
      ],
      details: [
        "Cv en scorekaart",
        "Cv, Lisa Martens",
        "Ronde 1, 21 nov",
        "Vandaag, 14:00",
      ],
    },
    drafts: {
      short: "5 concepten",
      tags: ["5 concepten", "E-mail"],
      title: "5 antwoorden klaargezet",
      why: "In jouw toon, op de mail van vanochtend. Er gaat niets weg tot jij het zegt.",
      facts: [],
      choices: [],
      action: "Concepten doorlopen",
      ask: "Loop de antwoorden van vanochtend met me door.",
      points: [
        "Marieke van Bakkerij Smit vroeg om een kopie van factuur 2024-118.",
        "Joost van Noord Freight vroeg wanneer de pilot begint.",
        "Eva en Daan vroegen naar de lunch van donderdag en toegang tot het dashboard.",
        "Sophie van Van Dijk vroeg om de agenda voor 11:00.",
      ],
      details: ["5 gesprekken", "5 gesprekken, vanochtend"],
    },
    noord: {
      short: "Onboarding Noord Freight",
      tags: ["Gewonnen", "€36K"],
      title: "Noord Freight heeft getekend",
      why: "Joost verwacht het onboardingplan voor donderdag.",
      facts: [
        ["Deal", "€36K"],
        ["Doorlooptijd", "41 dagen"],
        ["Licenties", "12"],
      ],
      choices: [],
      action: "Plan opstellen",
      ask: "Help me het onboardingplan voor Noord Freight op te stellen.",
      points: [
        "Ze beginnen op 1 januari met het magazijnteam.",
        "Ze vroegen twee keer naar de koppeling met Exact.",
      ],
      details: ["Deal gewonnen", "Noord Freight", "Mail met Joost"],
    },
    contracts: {
      short: "Leverancierscontracten",
      tags: ["Vraag"],
      title: "Wie beheert nu de leverancierscontracten?",
      why: "Pieter is naar finance gegaan, en drie contracten noemen hem nog.",
      facts: [],
      choices: ["Pieter", "Femke", "Iemand anders"],
      action: "Antwoorden",
      ask: "Wie moet de leverancierscontracten van Pieter overnemen?",
      points: [
        "De contracten worden verlengd in februari, maart en juni.",
        "Grasp vraagt het de eigenaar voor elke verlenging.",
      ],
      details: ["3 contracten", "Leverancierscontracten"],
    },
  },
};

/** A card's facts from its words: each a label and a figure. */
const factsOf = (words: CardWords) =>
  words.facts.map(([label = "", value = ""]) => ({ label, value }));

/** The detail at `index` of a card's sources, or none. */
const detailOf = (words: CardWords, index: number): string =>
  words.details[index] ?? "";

/** The day in one language's words. */
const dayIn = ({ note, cards }: DayWords): Day => {
  const { vanDijk, femke, lisa, drafts, noord, contracts } = cards;
  const card = (
    words: CardWords,
    rest: Pick<DayCard, "id" | "horizon"> &
      Partial<Pick<DayCard, "at" | "hue" | "about">>,
    source: DaySource,
    sources: DaySource[]
  ): DayCard => ({
    ...rest,
    short: words.short,
    tags: words.tags,
    title: words.title,
    why: words.why,
    facts: factsOf(words),
    choices: words.choices,
    action: words.action,
    ask: words.ask,
    source,
    brief: { points: words.points, sources },
  });
  return {
    note,
    cards: [
      card(
        vanDijk,
        {
          id: "day:van-dijk",
          horizon: "now",
          at: "11:00",
          hue: "olive",
          about: "Van Dijk Logistics",
        },
        granola(detailOf(vanDijk, 0)),
        [
          granola(detailOf(vanDijk, 1)),
          gmail(detailOf(vanDijk, 2)),
          attio(detailOf(vanDijk, 3)),
        ]
      ),
      card(
        femke,
        { id: "day:femke", horizon: "now", about: "Femke de Vries" },
        gmail(detailOf(femke, 0)),
        [gmail(detailOf(femke, 1)), drive(detailOf(femke, 2))]
      ),
      card(
        lisa,
        {
          id: "day:lisa",
          horizon: "today",
          at: "14:00",
          hue: "teal",
          about: "Lisa Martens",
        },
        drive(detailOf(lisa, 0)),
        [
          drive(detailOf(lisa, 1)),
          granola(detailOf(lisa, 2)),
          calendar(detailOf(lisa, 3)),
        ]
      ),
      card(
        drafts,
        { id: "day:drafts", horizon: "today" },
        gmail(detailOf(drafts, 0)),
        [gmail(detailOf(drafts, 1))]
      ),
      card(
        noord,
        {
          id: "day:noord",
          horizon: "week",
          hue: "olive",
          about: "Noord Freight",
        },
        attio(detailOf(noord, 0)),
        [attio(detailOf(noord, 1)), gmail(detailOf(noord, 2))]
      ),
      card(
        contracts,
        { id: "day:supplier-contracts", horizon: "week" },
        drive(detailOf(contracts, 0)),
        [drive(detailOf(contracts, 1))]
      ),
    ],
  };
};

const days = { en: dayIn(english), nl: dayIn(dutch) };

/** The sample day in the page's language: Dutch on a Dutch page, English otherwise. */
export const sampleDayFor = (locale: string): Day =>
  locale.startsWith("nl") ? days.nl : days.en;
