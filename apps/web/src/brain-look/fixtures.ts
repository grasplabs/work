import type { AgentPalette } from "../agents/orb/palette.ts";

// The made-up Brain of `/brain-look`, a company called Acme that supplies
// building fittings: what it knows per topic, where each fact came from,
// and who works with it. Everything the page counts (facts, gaps, dates,
// the height of a hill) is read from here, never written beside it. In
// English alone.

/** The app, file or talk something came from: which mark it wears. */
export type AppId =
  | "gmail"
  | "outlook"
  | "notion"
  | "google-drive"
  | "slack"
  | "linear"
  | "hubspot"
  | "upload"
  | "interview";

export const appNames: Record<AppId, string> = {
  gmail: "Gmail",
  outlook: "Outlook",
  notion: "Notion",
  "google-drive": "Google Drive",
  slack: "Slack",
  linear: "Linear",
  hubspot: "HubSpot",
  upload: "PDF",
  interview: "Interview",
};

/** Who can read something: everyone, the person alone, or one team. */
export type Audience =
  | "company"
  | "you"
  | "Sales"
  | "Operations"
  | "Engineering";

export interface Source {
  id: string;
  app: AppId;
  name: string;
  /** What it is, in a word or two. */
  kind: string;
  /** How much is in it: "2,418 emails". */
  holds: string;
  /** When it was last read, in minutes before now. */
  syncedMinutesAgo: number;
  readers: Audience;
  /** A piece of it as it stands there. */
  preview: string;
  versions: readonly { daysAgo: number; what: string }[];
}

/** How sure a fact is: someone confirmed it, a source says it, or a teammate noticed it. */
export type Standing =
  | { is: "confirmed"; by: string }
  | { is: "source" }
  | { is: "observed"; by: string };

export interface Fact {
  id: string;
  topic: string;
  text: string;
  source: string;
  standing: Standing;
  daysAgo: number;
  /** The words it was learned from, and whose they are. */
  quote: string;
  said: string;
  /** Only the person sees it, on a topic others read too. */
  onlyYou?: true;
}

export interface Gap {
  id: string;
  topic: string;
  question: string;
  /** Who can answer, by first name, or "you". */
  who: string;
  /** Already on that person's Home. */
  asked: boolean;
  daysAgo: number;
  /** When it was answered: it is no gap any more, but it was one. */
  answeredDaysAgo?: number;
}

/** One of two sources that don't say the same. */
interface Side {
  text: string;
  source: string;
  said: string;
  daysAgo: number;
}

/** Something two sources don't agree on. */
export interface Conflict {
  id: string;
  topic: string;
  about: string;
  daysAgo: number;
  sides: readonly [Side, Side];
}

interface Goal {
  id: string;
  text: string;
  by: string;
  workflow: string;
}

/** Where a topic stands in the list. */
export type Shelf = "company" | "you" | "team" | "recent" | "more";

export interface Topic {
  id: string;
  name: string;
  kind: string;
  shelf: Shelf;
  readers: Audience;
  /** One line of what is known, for its row. */
  line: string;
  /** Where its hill stands in the landscape, and how far it reaches. */
  at: { x: number; z: number; reach: number };
}

/** Who works with the Brain on their own: a teammate or a workflow. */
export interface Worker {
  id: string;
  name: string;
  role: string;
  kind: "teammate" | "workflow";
  palette?: AgentPalette;
  /** The topics it draws from. */
  topics: readonly string[];
  at: { x: number; z: number };
}

export type Block =
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string }
  | { kind: "steps"; items: readonly string[] };

export type SkillShelf = "policy" | "team" | "you" | "playbook";

export interface Skill {
  id: string;
  name: string;
  shelf: SkillShelf;
  readers: Audience;
  /** What it does, in one short sentence. */
  line: string;
  daysAgo: number;
  doc: readonly Block[];
  /** The teammates and workflows that follow it. */
  followedBy: readonly string[];
  /** A change that waits for a yes on Home. */
  proposal?: string;
}

export const topics: readonly Topic[] = [
  {
    id: "company",
    name: "Company",
    kind: "Organization",
    shelf: "company",
    readers: "company",
    line: "Supplies fittings to 140 builders in the Netherlands",
    at: { x: -0.06, z: 0.02, reach: 0.5 },
  },
  {
    id: "you",
    name: "You",
    kind: "Personal",
    shelf: "you",
    readers: "you",
    line: "You keep Friday mornings free for writing",
    at: { x: 0.2, z: 0.66, reach: 0.31 },
  },
  {
    id: "sales",
    name: "Sales",
    kind: "Team",
    shelf: "team",
    readers: "Sales",
    line: "Every quote goes out within one working day",
    at: { x: -0.74, z: -0.1, reach: 0.38 },
  },
  {
    id: "operations",
    name: "Operations",
    kind: "Team",
    shelf: "team",
    readers: "Operations",
    line: "Orders before 15:00 leave the same day",
    at: { x: 0.66, z: -0.12, reach: 0.39 },
  },
  {
    id: "engineering",
    name: "Engineering",
    kind: "Team",
    shelf: "team",
    readers: "Engineering",
    line: "The customer portal is released every Tuesday",
    at: { x: 0.16, z: -0.64, reach: 0.34 },
  },
  {
    id: "pricing",
    name: "Pricing & Contracts",
    kind: "Topic",
    shelf: "recent",
    readers: "company",
    line: "Prices go up 4% on 1 January",
    at: { x: -0.4, z: 0.5, reach: 0.37 },
  },
  {
    id: "noordkade",
    name: "Noordkade Customs",
    kind: "Topic",
    shelf: "recent",
    readers: "company",
    line: "Filing before arrival is open since this week",
    at: { x: 1.08, z: 0.26, reach: 0.33 },
  },
  {
    id: "onboarding",
    name: "Onboarding",
    kind: "Topic",
    shelf: "recent",
    readers: "company",
    line: "A first order follows after nine days",
    at: { x: -0.44, z: -0.6, reach: 0.32 },
  },
  {
    id: "brightwater",
    name: "Femke / Brightwater",
    kind: "Customer",
    shelf: "recent",
    readers: "Sales",
    line: "Femke signs renewals up to €50,000 herself",
    at: { x: -1.16, z: 0.28, reach: 0.31 },
  },
  {
    id: "returns",
    name: "Returns & Claims",
    kind: "Topic",
    shelf: "more",
    readers: "company",
    line: "Half of all returns are hinges in the wrong size",
    at: { x: 0.68, z: 0.5, reach: 0.27 },
  },
  {
    id: "roadmap",
    name: "Portal Roadmap",
    kind: "Topic",
    shelf: "more",
    readers: "company",
    line: "Repeat orders come first, in January",
    at: { x: 0.74, z: -0.66, reach: 0.27 },
  },
  {
    id: "hiring",
    name: "Hiring",
    kind: "Topic",
    shelf: "more",
    readers: "company",
    line: "A driver and a planner, both in Operations",
    at: { x: -1.06, z: -0.46, reach: 0.25 },
  },
];

const day = 24 * 60;

export const sources: readonly Source[] = [
  {
    id: "sales-mail",
    app: "gmail",
    name: "Sales mailbox",
    kind: "Shared mailbox",
    holds: "2,418 emails",
    syncedMinutesAgo: 4,
    readers: "Sales",
    preview:
      "From: Femke de Wit\nSubject: Renewal for next year\n\nHi Sanne,\n\nI can sign renewals up to €50,000 myself, so this one doesn't have to wait for our board. If the delivery terms stay as they are, send me the order form and you'll have it back the same day.\n\nFemke",
    versions: [
      { daysAgo: 0, what: "12 new emails" },
      { daysAgo: 1, what: "31 new emails" },
      { daysAgo: 2, what: "26 new emails" },
    ],
  },
  {
    id: "your-mail",
    app: "outlook",
    name: "Your Outlook",
    kind: "Your mailbox and calendar",
    holds: "1,106 emails",
    syncedMinutesAgo: 11,
    readers: "you",
    preview:
      "Friday, every week\n09:00 to 12:00\nWriting, no meetings please\n\nOrganiser: you\nRepeats weekly, no end date",
    versions: [
      { daysAgo: 0, what: "7 new emails, 2 events" },
      { daysAgo: 1, what: "15 new emails" },
    ],
  },
  {
    id: "handbook",
    app: "notion",
    name: "Company handbook",
    kind: "Workspace",
    holds: "86 pages",
    syncedMinutesAgo: 38,
    readers: "company",
    preview:
      "How we work with builders\n\nWe supply fittings to around 140 building companies. Most of them order every week, so being on time matters more to them than being the cheapest.\n\nOrders placed before 15:00 leave the warehouse the same day.",
    versions: [
      { daysAgo: 0, what: "Joris changed Warehouse hours" },
      { daysAgo: 6, what: "Sanne changed Quotes" },
      { daysAgo: 24, what: "Priya added Release days" },
    ],
  },
  {
    id: "contracts",
    app: "google-drive",
    name: "Contracts",
    kind: "Shared folder",
    holds: "312 files",
    syncedMinutesAgo: 52,
    readers: "company",
    preview:
      "Framework agreement 2027, draft 3\n\n4.1 Prices are fixed for twelve months from the start date.\n4.2 The supplier may raise prices once a year, on 1 January, by no more than 5%.\n4.3 Discounts over 10% need the written approval of the commercial director.",
    versions: [
      { daysAgo: 1, what: "Framework agreement 2027, draft 3" },
      { daysAgo: 9, what: "Price list 2027" },
      { daysAgo: 41, what: "Framework agreement 2027, draft 1" },
    ],
  },
  {
    id: "ops-channel",
    app: "slack",
    name: "#operations",
    kind: "Channel",
    holds: "9,240 messages",
    syncedMinutesAgo: 2,
    readers: "company",
    preview:
      "Joris, 08:52\nNoordkade confirmed: with the new pre-filing they release in two days.\n\nDaan, 08:54\nNice. That used to be four.\n\nJoris, 08:55\nOnly if the papers are in before noon though.",
    versions: [
      { daysAgo: 0, what: "44 new messages" },
      { daysAgo: 1, what: "128 new messages" },
    ],
  },
  {
    id: "portal",
    app: "linear",
    name: "Portal team",
    kind: "Team",
    holds: "204 issues",
    syncedMinutesAgo: 19,
    readers: "Engineering",
    preview:
      "POR-188: One press to repeat last week's order\n\nBuilders order the same list almost every week. Let them repeat it from the first screen, and change amounts before it goes.\n\nPriority: Urgent\nCycle: January",
    versions: [
      { daysAgo: 0, what: "POR-188 moved to January" },
      { daysAgo: 3, what: "6 issues closed" },
    ],
  },
  {
    id: "deals",
    app: "hubspot",
    name: "Deals",
    kind: "Pipeline",
    holds: "73 open deals",
    syncedMinutesAgo: 27,
    readers: "Sales",
    preview:
      "Brightwater, renewal 2027\nAmount: €46,200\nStage: Contract sent\nOwner: Sanne Vos\nNext step: order form back from Femke",
    versions: [
      { daysAgo: 0, what: "3 deals changed stage" },
      { daysAgo: 4, what: "9 deals added" },
    ],
  },
  {
    id: "customs-manual",
    app: "upload",
    name: "Customs manual 2026.pdf",
    kind: "Uploaded file",
    holds: "48 pages",
    syncedMinutesAgo: 12 * day,
    readers: "company",
    preview:
      "Noordkade Terminal\nManual for importers, 2026\n\n3.2 Filing before arrival\nDocuments filed before 12:00 are handled the same working day. Documents filed later are handled the next working day.\n\n3.4 Release\nAllow four working days for release.",
    versions: [{ daysAgo: 12, what: "Uploaded by you" }],
  },
  {
    id: "joris-talk",
    app: "interview",
    name: "Stephen with Joris",
    kind: "Interview",
    holds: "34 minutes",
    syncedMinutesAgo: 17 * day,
    readers: "company",
    preview:
      "Stephen\nWhat goes wrong most often between an order and the door?\n\nJoris\nHinges. Someone picks the wrong size in the portal, it arrives, and it comes straight back. Half of our returns are that, honestly.",
    versions: [{ daysAgo: 17, what: "Interview held" }],
  },
];

const confirmed = (by: string): Standing => ({ is: "confirmed", by });
const observed = (by: string): Standing => ({ is: "observed", by });
const stated: Standing = { is: "source" };

export const facts: readonly Fact[] = [
  {
    id: "c-hours",
    topic: "company",
    text: "The warehouse opens at 06:30 from January, half an hour earlier.",
    source: "handbook",
    standing: confirmed("Joris"),
    daysAgo: 0,
    quote: "From 4 January we open at 06:30 instead of 07:00.",
    said: "Company handbook, Warehouse hours",
  },
  {
    id: "c-board",
    topic: "company",
    text: "You want to open a second warehouse in 2027.",
    source: "your-mail",
    standing: confirmed("you"),
    daysAgo: 8,
    quote:
      "Let's keep the second warehouse between us until the numbers are in.",
    said: "Your mail to Marit",
    onlyYou: true,
  },
  {
    id: "c-week",
    topic: "company",
    text: "Two in three customers place the same order almost every week.",
    source: "portal",
    standing: observed("Vera"),
    daysAgo: 21,
    quote: "Builders order the same list almost every week.",
    said: "POR-188, written by Priya",
  },
  {
    id: "c-people",
    topic: "company",
    text: "Acme has 46 people: 14 in Sales, 23 in Operations and 9 in Engineering.",
    source: "handbook",
    standing: stated,
    daysAgo: 40,
    quote: "Sales 14, Operations 23, Engineering 9.",
    said: "Company handbook, Who works here",
  },
  {
    id: "c-ontime",
    topic: "company",
    text: "Being on time matters more to customers than the lowest price.",
    source: "handbook",
    standing: confirmed("Sanne"),
    daysAgo: 66,
    quote: "Being on time matters more to them than being the cheapest.",
    said: "Company handbook, How we work with builders",
  },
  {
    id: "c-builders",
    topic: "company",
    text: "Acme supplies fittings to about 140 building companies in the Netherlands.",
    source: "handbook",
    standing: confirmed("you"),
    daysAgo: 74,
    quote: "We supply fittings to around 140 building companies.",
    said: "Company handbook, How we work with builders",
  },
  {
    id: "y-numbers",
    topic: "you",
    text: "You read the weekly numbers on Sunday evening.",
    source: "your-mail",
    standing: observed("Vera"),
    daysAgo: 4,
    quote: "Went through the numbers last night, two questions.",
    said: "Your mail to Marit, sent on a Monday",
    onlyYou: true,
  },
  {
    id: "y-train",
    topic: "you",
    text: "You take the 17:42 train on Tuesdays and Thursdays.",
    source: "your-mail",
    standing: stated,
    daysAgo: 13,
    quote: "Have to run for the 17:42, let's pick this up tomorrow.",
    said: "Your mail to Joris",
    onlyYou: true,
  },
  {
    id: "y-short",
    topic: "you",
    text: "You like replies short, with the answer in the first line.",
    source: "your-mail",
    standing: observed("Nova"),
    daysAgo: 19,
    quote: "Just the answer first please, then the why if you need it.",
    said: "Your mail to Sanne",
    onlyYou: true,
  },
  {
    id: "y-friday",
    topic: "you",
    text: "You keep Friday mornings free for writing.",
    source: "your-mail",
    standing: confirmed("you"),
    daysAgo: 52,
    quote: "Writing, no meetings please. Every Friday, 09:00 to 12:00.",
    said: "Your calendar",
    onlyYou: true,
  },
  {
    id: "s-pipeline",
    topic: "sales",
    text: "73 deals are open, worth €1.2 million together.",
    source: "deals",
    standing: stated,
    daysAgo: 1,
    quote: "Open deals: 73. Total amount: €1,204,300.",
    said: "Deals, all open",
  },
  {
    id: "s-lead",
    topic: "sales",
    text: "You would like Sanne to lead two teams from next summer.",
    source: "your-mail",
    standing: confirmed("you"),
    daysAgo: 6,
    quote: "I can see Sanne running both teams by the summer. Not yet though.",
    said: "Your mail to Marit",
    onlyYou: true,
  },
  {
    id: "s-second",
    topic: "sales",
    text: "A second reminder after five days wins back one quote in four.",
    source: "deals",
    standing: observed("Nova"),
    daysAgo: 15,
    quote: "24 of 97 quotes closed after the second reminder.",
    said: "Deals, last quarter",
  },
  {
    id: "s-monday",
    topic: "sales",
    text: "The team goes through open quotes on Monday at 09:30.",
    source: "sales-mail",
    standing: stated,
    daysAgo: 26,
    quote: "Monday 09:30, open quotes, bring your top three.",
    said: "Invitation by Sanne",
  },
  {
    id: "s-sanne",
    topic: "sales",
    text: "Sanne decides on every discount up to 10%.",
    source: "sales-mail",
    standing: confirmed("Sanne"),
    daysAgo: 33,
    quote: "Up to ten percent I can just say yes.",
    said: "Sanne to the sales team",
  },
  {
    id: "s-day",
    topic: "sales",
    text: "Every quote goes out within one working day.",
    source: "handbook",
    standing: confirmed("Sanne"),
    daysAgo: 58,
    quote:
      "A quote leaves within one working day, also when it isn't complete.",
    said: "Company handbook, Quotes",
  },
  {
    id: "o-forklift",
    topic: "operations",
    text: "The second forklift is back from repair since this morning.",
    source: "ops-channel",
    standing: stated,
    daysAgo: 0,
    quote: "Forklift 2 is back, brakes feel like new.",
    said: "Daan in #operations, 07:40",
  },
  {
    id: "o-daan",
    topic: "operations",
    text: "Daan plans the routes every evening before six.",
    source: "ops-channel",
    standing: observed("Milo"),
    daysAgo: 11,
    quote: "Routes for tomorrow are in, shout before six if something moves.",
    said: "Daan in #operations, most evenings",
  },
  {
    id: "o-ontime",
    topic: "operations",
    text: "96% of orders arrived on the promised day last month.",
    source: "ops-channel",
    standing: stated,
    daysAgo: 14,
    quote: "On time last month: 96%. Best month this year.",
    said: "Joris in #operations",
  },
  {
    id: "o-trucks",
    topic: "operations",
    text: "Three trucks drive fixed routes, and a courier takes the rest.",
    source: "joris-talk",
    standing: confirmed("Joris"),
    daysAgo: 17,
    quote:
      "We have three trucks on fixed routes. Whatever doesn't fit goes by courier.",
    said: "Joris, in the interview",
  },
  {
    id: "o-count",
    topic: "operations",
    text: "Stock is counted on the first Saturday of the month.",
    source: "handbook",
    standing: stated,
    daysAgo: 45,
    quote: "We count on the first Saturday. Lunch is on us.",
    said: "Company handbook, Stock",
  },
  {
    id: "o-cutoff",
    topic: "operations",
    text: "Orders placed before 15:00 leave the same day.",
    source: "handbook",
    standing: confirmed("Joris"),
    daysAgo: 62,
    quote: "Orders placed before 15:00 leave the warehouse the same day.",
    said: "Company handbook, How we work with builders",
  },
  {
    id: "e-closed",
    topic: "engineering",
    text: "The team closes about six issues a week.",
    source: "portal",
    standing: stated,
    daysAgo: 3,
    quote: "Closed this week: 6.",
    said: "Portal team, weekly cycle",
  },
  {
    id: "e-images",
    topic: "engineering",
    text: "Product photos load slowly on building sites with a weak signal.",
    source: "portal",
    standing: observed("Milo"),
    daysAgo: 10,
    quote: "Photos take 9 seconds on 3G. Builders give up after 4.",
    said: "POR-171",
  },
  {
    id: "e-tuesday",
    topic: "engineering",
    text: "The customer portal is released every Tuesday.",
    source: "handbook",
    standing: confirmed("Priya"),
    daysAgo: 24,
    quote: "We release on Tuesday. Never on Friday.",
    said: "Company handbook, Release days",
  },
  {
    id: "e-priya",
    topic: "engineering",
    text: "Priya decides what goes into a release.",
    source: "portal",
    standing: confirmed("Priya"),
    daysAgo: 48,
    quote: "Release owner: Priya Nair.",
    said: "Portal team, settings",
  },
  {
    id: "p-ask",
    topic: "pricing",
    text: "Four customers asked to keep their 2026 price this week.",
    source: "sales-mail",
    standing: observed("Nova"),
    daysAgo: 0,
    quote: "Could you keep the 2026 price if we renew for the same amount?",
    said: "One of four emails to the sales mailbox",
  },
  {
    id: "p-draft",
    topic: "pricing",
    text: "The 2027 framework agreement is in its third draft.",
    source: "contracts",
    standing: stated,
    daysAgo: 1,
    quote: "Framework agreement 2027, draft 3.",
    said: "Contracts, changed by Marit",
  },
  {
    id: "p-floor",
    topic: "pricing",
    text: "You will go to 12% for Brightwater if they sign for two years.",
    source: "your-mail",
    standing: confirmed("you"),
    daysAgo: 2,
    quote: "For two years I'd do twelve. Keep that to yourself for now.",
    said: "Your mail to Marit",
    onlyYou: true,
  },
  {
    id: "p-rise",
    topic: "pricing",
    text: "Prices go up 4% on 1 January for every customer.",
    source: "contracts",
    standing: confirmed("Marit"),
    daysAgo: 9,
    quote: "General price increase per 1 January: 4%.",
    said: "Contracts, Price list 2027",
  },
  {
    id: "p-ten",
    topic: "pricing",
    text: "Discounts over 10% need your approval.",
    source: "contracts",
    standing: confirmed("you"),
    daysAgo: 37,
    quote:
      "Discounts over 10% need the written approval of the commercial director.",
    said: "Framework agreement, article 4.3",
  },
  {
    id: "p-cap",
    topic: "pricing",
    text: "A contract price may rise once a year, by 5% at most.",
    source: "contracts",
    standing: stated,
    daysAgo: 41,
    quote:
      "The supplier may raise prices once a year, on 1 January, by no more than 5%.",
    said: "Framework agreement, article 4.2",
  },
  {
    id: "n-prefile",
    topic: "noordkade",
    text: "Filing papers before a ship arrives is open to Acme since this week.",
    source: "ops-channel",
    standing: stated,
    daysAgo: 0,
    quote:
      "Noordkade confirmed: with the new pre-filing they release in two days.",
    said: "Joris in #operations, 08:52",
  },
  {
    id: "n-tuesday",
    topic: "noordkade",
    text: "The weekly container from Porto arrives on Tuesday.",
    source: "ops-channel",
    standing: observed("Milo"),
    daysAgo: 7,
    quote: "Porto container is in, same time as every Tuesday.",
    said: "Daan in #operations",
  },
  {
    id: "n-noon",
    topic: "noordkade",
    text: "Customs papers filed before noon are handled the same working day.",
    source: "customs-manual",
    standing: confirmed("Joris"),
    daysAgo: 12,
    quote: "Documents filed before 12:00 are handled the same working day.",
    said: "Customs manual 2026, 3.2",
  },
  {
    id: "n-agent",
    topic: "noordkade",
    text: "Joris files the customs papers himself, and Daan when he is away.",
    source: "joris-talk",
    standing: confirmed("Joris"),
    daysAgo: 17,
    quote: "I do customs myself. When I'm off it's Daan.",
    said: "Joris, in the interview",
  },
  {
    id: "b-list",
    topic: "onboarding",
    text: "Customers who get a ready-made order list start twice as fast.",
    source: "deals",
    standing: observed("Nova"),
    daysAgo: 5,
    quote: "With list: 5 days. Without: 11.",
    said: "Deals, won since September",
  },
  {
    id: "b-nine",
    topic: "onboarding",
    text: "A new customer places a first order after nine days on average.",
    source: "deals",
    standing: observed("Vera"),
    daysAgo: 18,
    quote: "Days from signed to first order, average: 9.1.",
    said: "Deals, won this year",
  },
  {
    id: "b-visit",
    topic: "onboarding",
    text: "Sales visits every new customer in the first month.",
    source: "handbook",
    standing: confirmed("Sanne"),
    daysAgo: 55,
    quote: "Within the first month we go and have coffee on site.",
    said: "Company handbook, New customers",
  },
  {
    id: "f-sites",
    topic: "brightwater",
    text: "Brightwater builds on six sites, and opens a seventh in March.",
    source: "sales-mail",
    standing: stated,
    daysAgo: 0,
    quote: "We start on the seventh site in March, so expect bigger orders.",
    said: "Femke de Wit to Sanne, 08:12",
  },
  {
    id: "f-sign",
    topic: "brightwater",
    text: "Femke signs renewals up to €50,000 herself.",
    source: "sales-mail",
    standing: confirmed("Sanne"),
    daysAgo: 3,
    quote: "I can sign renewals up to €50,000 myself.",
    said: "Femke de Wit to Sanne",
  },
  {
    id: "f-amount",
    topic: "brightwater",
    text: "Their renewal for 2027 is worth €46,200.",
    source: "deals",
    standing: stated,
    daysAgo: 5,
    quote: "Brightwater, renewal 2027. Amount: €46,200.",
    said: "Deals",
  },
  {
    id: "f-call",
    topic: "brightwater",
    text: "Femke prefers a call in the morning over an email.",
    source: "sales-mail",
    standing: observed("Nova"),
    daysAgo: 16,
    quote: "Just call me before ten, that works best.",
    said: "Femke de Wit to the sales mailbox",
  },
  {
    id: "f-coffee",
    topic: "brightwater",
    text: "You promised Femke a visit to the warehouse before the summer.",
    source: "your-mail",
    standing: confirmed("you"),
    daysAgo: 22,
    quote:
      "Come and see the warehouse some time in spring, I'll show you round.",
    said: "Your mail to Femke",
    onlyYou: true,
  },
  {
    id: "r-hinges",
    topic: "returns",
    text: "Half of all returns are hinges ordered in the wrong size.",
    source: "joris-talk",
    standing: confirmed("Joris"),
    daysAgo: 17,
    quote: "Half of our returns are that, honestly.",
    said: "Joris, in the interview",
  },
  {
    id: "r-window",
    topic: "returns",
    text: "Customers can return unopened boxes for 30 days.",
    source: "handbook",
    standing: stated,
    daysAgo: 50,
    quote: "Unopened boxes: 30 days, no questions.",
    said: "Company handbook, Returns",
  },
  {
    id: "m-repeat",
    topic: "roadmap",
    text: "Repeating last week's order in one press comes first, in January.",
    source: "portal",
    standing: confirmed("Priya"),
    daysAgo: 0,
    quote: "POR-188 moved to January.",
    said: "Portal team",
  },
  {
    id: "m-size",
    topic: "roadmap",
    text: "A size check for hinges follows in February.",
    source: "portal",
    standing: stated,
    daysAgo: 8,
    quote: "POR-193: Warn when a hinge doesn't fit the door.",
    said: "Portal team, February",
  },
  {
    id: "h-two",
    topic: "hiring",
    text: "Two roles are open in Operations: a driver and a planner.",
    source: "handbook",
    standing: stated,
    daysAgo: 20,
    quote: "We're looking for a driver and a route planner.",
    said: "Company handbook, Open roles",
  },
];

export const gaps: readonly Gap[] = [
  {
    id: "g-down",
    topic: "company",
    question: "How do customers order when the portal is down?",
    who: "Priya",
    asked: true,
    daysAgo: 12,
  },
  {
    id: "g-you",
    topic: "you",
    question: "Who may plan meetings in your calendar?",
    who: "you",
    asked: true,
    daysAgo: 5,
  },
  {
    id: "g-exempt",
    topic: "pricing",
    question: "Which customers are exempt from the increase in January?",
    who: "Sanne",
    asked: false,
    daysAgo: 8,
  },
  {
    id: "g-late",
    topic: "pricing",
    question: "What do we charge when an invoice is paid late?",
    who: "Marit",
    asked: true,
    daysAgo: 23,
  },
  {
    id: "g-strike",
    topic: "noordkade",
    question: "Where do containers go when the terminal is on strike?",
    who: "Joris",
    asked: false,
    daysAgo: 14,
  },
  {
    id: "g-filing",
    topic: "noordkade",
    question: "Can papers be filed before a ship arrives?",
    who: "Joris",
    asked: true,
    daysAgo: 28,
    answeredDaysAgo: 1,
  },
  {
    id: "g-credit",
    topic: "onboarding",
    question: "Who checks a new customer's credit before the first order?",
    who: "Marit",
    asked: false,
    daysAgo: 19,
  },
  {
    id: "g-drivers",
    topic: "operations",
    question: "Who plans the routes before six?",
    who: "Daan",
    asked: true,
    daysAgo: 26,
    answeredDaysAgo: 11,
  },
  {
    id: "g-release",
    topic: "engineering",
    question: "Who releases the portal when Priya is away?",
    who: "Priya",
    asked: false,
    daysAgo: 16,
  },
  {
    id: "g-damage",
    topic: "returns",
    question: "Who pays for fittings damaged on the way?",
    who: "Joris",
    asked: true,
    daysAgo: 6,
  },
];

export const conflicts: readonly Conflict[] = [
  {
    id: "x-payment",
    topic: "pricing",
    about: "How long customers have to pay",
    daysAgo: 4,
    sides: [
      {
        text: "Customers pay within 30 days.",
        source: "contracts",
        said: "Framework agreement 2027",
        daysAgo: 4,
      },
      {
        text: "Customers pay within 14 days.",
        source: "handbook",
        said: "Company handbook, Invoices",
        daysAgo: 41,
      },
    ],
  },
  {
    id: "x-release",
    topic: "noordkade",
    about: "How long a container waits for release",
    daysAgo: 0,
    sides: [
      {
        text: "Two working days.",
        source: "ops-channel",
        said: "Joris in #operations",
        daysAgo: 0,
      },
      {
        text: "Four working days.",
        source: "customs-manual",
        said: "Customs manual 2026, 3.4",
        daysAgo: 12,
      },
    ],
  },
  {
    id: "x-welcome",
    topic: "onboarding",
    about: "Who welcomes a new customer",
    daysAgo: 10,
    sides: [
      {
        text: "Whoever closed the deal.",
        source: "handbook",
        said: "Company handbook, New customers",
        daysAgo: 55,
      },
      {
        text: "Always Sanne.",
        source: "sales-mail",
        said: "Sanne to the sales team",
        daysAgo: 10,
      },
    ],
  },
];

export const goals: readonly Goal[] = [
  {
    id: "goal-quotes",
    text: "Win one in three quotes",
    by: "By June",
    workflow: "quote-follow-up",
  },
  {
    id: "goal-customs",
    text: "Every container through customs in two days",
    by: "By March",
    workflow: "customs-check",
  },
  {
    id: "goal-start",
    text: "New customers order within five days",
    by: "This year",
    workflow: "first-order",
  },
];

export const workers: readonly Worker[] = [
  {
    id: "nova",
    name: "Nova",
    role: "SDR",
    kind: "teammate",
    palette: "dusk",
    topics: ["sales", "brightwater", "pricing"],
    at: { x: -1.42, z: -0.18 },
  },
  {
    id: "milo",
    name: "Milo",
    role: "Operations",
    kind: "teammate",
    palette: "ocean",
    topics: ["operations", "noordkade", "returns"],
    at: { x: 1.4, z: -0.2 },
  },
  {
    id: "vera",
    name: "Vera",
    role: "Finance",
    kind: "teammate",
    palette: "amber",
    topics: ["pricing", "company"],
    at: { x: -0.82, z: 0.9 },
  },
  {
    id: "quote-follow-up",
    name: "Quote follow-up",
    role: "Workflow",
    kind: "workflow",
    topics: ["sales", "pricing"],
    at: { x: -0.98, z: -0.86 },
  },
  {
    id: "customs-check",
    name: "Customs check",
    role: "Workflow",
    kind: "workflow",
    topics: ["noordkade", "operations"],
    at: { x: 1.1, z: 0.82 },
  },
  {
    id: "first-order",
    name: "First order",
    role: "Workflow",
    kind: "workflow",
    topics: ["onboarding", "company"],
    at: { x: -0.1, z: -1 },
  },
];

export const skills: readonly Skill[] = [
  {
    id: "discounts",
    name: "Discount approval",
    shelf: "policy",
    readers: "company",
    line: "Who may say yes to which discount",
    daysAgo: 37,
    doc: [
      {
        kind: "text",
        text: "A discount is a promise for a year. This is who may make it, and what has to be written down.",
      },
      { kind: "heading", text: "Who decides" },
      {
        kind: "steps",
        items: [
          "Up to 5%: whoever made the quote.",
          "From 5% to 10%: Sanne.",
          "Over 10%: the commercial director, in writing.",
        ],
      },
      { kind: "heading", text: "Always write down" },
      {
        kind: "text",
        text: "The reason, the end date, and what the customer does in return. A discount without an end date isn't given.",
      },
    ],
    followedBy: ["nova", "vera", "quote-follow-up"],
    proposal: "Nova suggests that Sanne may decide up to 12% for two years.",
  },
  {
    id: "tone",
    name: "How we write to customers",
    shelf: "policy",
    readers: "company",
    line: "Short, friendly and never in jargon",
    daysAgo: 66,
    doc: [
      {
        kind: "text",
        text: "Builders read our mail on a phone, standing up. Write for that.",
      },
      { kind: "heading", text: "In every message" },
      {
        kind: "steps",
        items: [
          "The answer in the first line.",
          "One question at most.",
          "First names, no titles.",
          "A date, never “as soon as possible”.",
        ],
      },
    ],
    followedBy: ["nova", "milo", "first-order"],
  },
  {
    id: "customs-release",
    name: "Customs release",
    shelf: "team",
    readers: "Operations",
    line: "Gets a container released at Noordkade",
    daysAgo: 12,
    doc: [
      {
        kind: "text",
        text: "For every container that comes in through Noordkade, from the ship's notice to the gate.",
      },
      { kind: "heading", text: "Steps" },
      {
        kind: "steps",
        items: [
          "Check the packing list against the order.",
          "File the papers before noon, so they are handled the same day.",
          "Tell #operations the expected release day.",
          "Nothing by 16:00 the next day? Call the terminal.",
        ],
      },
    ],
    followedBy: ["milo", "customs-check"],
  },
  {
    id: "portal-down",
    name: "When the portal is down",
    shelf: "team",
    readers: "Engineering",
    line: "Who does what in the first hour",
    daysAgo: 48,
    doc: [
      { kind: "heading", text: "The first ten minutes" },
      {
        kind: "steps",
        items: [
          "Priya, or whoever is on duty, says so in #operations.",
          "Sales answers the phone.",
          "Undo the last release before looking for the cause.",
        ],
      },
      { kind: "heading", text: "Afterwards" },
      {
        kind: "text",
        text: "Write down what happened the same day, in five lines at most.",
      },
    ],
    followedBy: [],
  },
  {
    id: "weekly",
    name: "My weekly update",
    shelf: "you",
    readers: "you",
    line: "Turns your week into five lines",
    daysAgo: 19,
    doc: [
      {
        kind: "text",
        text: "Every Friday after writing, five lines for the whole company.",
      },
      {
        kind: "steps",
        items: [
          "One thing that went well, with a name.",
          "One number, and what it means.",
          "One thing that worries me.",
          "What I'm doing next week.",
          "Who I want to thank.",
        ],
      },
    ],
    followedBy: [],
  },
  {
    id: "quote-playbook",
    name: "Quote follow-up playbook",
    shelf: "playbook",
    readers: "Sales",
    line: "Used by Nova · SDR",
    daysAgo: 15,
    doc: [
      {
        kind: "text",
        text: "For every quote that has been quiet for two working days.",
      },
      { kind: "heading", text: "Rhythm" },
      {
        kind: "steps",
        items: [
          "Day 2: a short question, nothing attached.",
          "Day 5: a second reminder with one reason to decide now.",
          "Day 10: ask if the timing is wrong, and offer to come back later.",
        ],
      },
      { kind: "heading", text: "Hand over to Sanne when" },
      {
        kind: "steps",
        items: [
          "The customer asks for a discount.",
          "The quote is over €25,000.",
          "Someone sounds unhappy.",
        ],
      },
    ],
    followedBy: ["nova", "quote-follow-up"],
  },
  {
    id: "customs-playbook",
    name: "Customs watch playbook",
    shelf: "playbook",
    readers: "Operations",
    line: "Used by Milo · Operations",
    daysAgo: 7,
    doc: [
      {
        kind: "text",
        text: "Milo looks at every open container at 08:00, 12:00 and 16:00.",
      },
      {
        kind: "steps",
        items: [
          "Papers missing at 11:00: ask Joris, then Daan.",
          "Not released on the promised day: tell the customers who wait for it.",
          "Held for inspection: plan the order on the next route.",
        ],
      },
    ],
    followedBy: ["milo", "customs-check"],
  },
];
