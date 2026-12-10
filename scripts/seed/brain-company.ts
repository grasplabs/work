/**
 * The company `vp run seed:brain` fills the Brain with: Kestrelbrook
 * Logistics, a made-up freight forwarder with ten teams in four groups,
 * large enough that every region of the Brain's map has something in it.
 * Everyone is at acme.test, the domain the local stack signs people in
 * from (apps/core/test/sign-in-config.ts), and every name is made up.
 *
 * Here is who works where, what the kickoff read, and what the
 * interviews left behind that only the onboarding makes: who talked, the
 * teams' claims, the drawings of their work and the company's opinions.
 * What an admin adds to the Brain is in brain-records.ts.
 */
import type { StatementKind } from "@grasp-os/shared/brain";
import { brainRecordSchema } from "@grasp-os/shared/brain-records";
import type { WorkflowVersionRecord } from "@grasp-os/shared/brain-records";
import type { InterviewFact } from "@grasp-os/shared/interview-links";
import type { KickoffReading } from "@grasp-os/shared/kickoff";
import type { RosterInput } from "@grasp-os/shared/onboarding";

import { localAdmin } from "../../apps/core/test/sign-in-config.ts";

/** The company's name, as its brain and settings show it. */
export const companyName = "Kestrelbrook Logistics";

/** The stack's configured admin, as the company's operations director. */
export const admin = { email: localAdmin, name: "Ilse Brandt" };

/** Who spoke for the company in the kickoff: its managing director. */
export const sponsor = "Rolf Adema";

export const teamKeys = [
  "sales",
  "service",
  "pricing",
  "planning",
  "warehouse",
  "customs",
  "invoicing",
  "purchasing",
  "people",
  "it",
] as const;

export type TeamKey = (typeof teamKeys)[number];

interface TeamSeed {
  key: TeamKey;
  name: string;
  /** What it does, in the admin's words on the staff list. */
  does: string;
  /** Its jobs and how many hold each; the first is its lead's. */
  jobs: { title: string; count: number }[];
  /**
   * How long ago its lead finished their interview, in days; none for a
   * lead who hasn't talked. The Brain shows a lead's interview from the
   * Monday after the week it finished in, so these are weeks back.
   */
  leadTalkedDaysAgo?: number;
  /** How many of the others finished theirs: the first of them tells the team's work. */
  othersTalked: number;
}

/**
 * The staff list. Most teams have a job five or more hold: the Brain names
 * the role behind a source only then (core's `witnessed`). IT was invited
 * and nobody talked yet; Purchasing's people talked and its lead didn't;
 * so both still wait on the map.
 */
export const teams: TeamSeed[] = [
  {
    key: "sales",
    name: "Sales",
    does: "Wins and keeps the shippers we move freight for",
    jobs: [
      { title: "Head of sales", count: 1 },
      { title: "Account manager", count: 6 },
      { title: "Sales support", count: 2 },
    ],
    leadTalkedDaysAgo: 30,
    othersTalked: 6,
  },
  {
    key: "service",
    name: "Customer service",
    does: "Answers shippers and consignees about their shipments",
    jobs: [
      { title: "Head of customer service", count: 1 },
      { title: "Service agent", count: 8 },
    ],
    leadTalkedDaysAgo: 29,
    othersTalked: 7,
  },
  {
    key: "pricing",
    name: "Pricing and tenders",
    does: "Sets rates and answers tenders",
    jobs: [
      { title: "Pricing lead", count: 1 },
      { title: "Pricing analyst", count: 5 },
    ],
    leadTalkedDaysAgo: 28,
    othersTalked: 4,
  },
  {
    key: "planning",
    name: "Transport planning",
    does: "Plans every load onto a truck, a train or a vessel",
    jobs: [
      { title: "Head of planning", count: 1 },
      { title: "Planner", count: 8 },
    ],
    leadTalkedDaysAgo: 31,
    othersTalked: 7,
  },
  {
    key: "warehouse",
    name: "Warehouse",
    does: "Receives, stores and ships goods at the two cross-docks",
    jobs: [
      { title: "Warehouse manager", count: 1 },
      { title: "Shift lead", count: 2 },
      { title: "Warehouse operator", count: 9 },
    ],
    leadTalkedDaysAgo: 27,
    othersTalked: 8,
  },
  {
    key: "customs",
    name: "Customs",
    does: "Files import and export declarations",
    jobs: [
      { title: "Head of customs", count: 1 },
      { title: "Customs declarant", count: 6 },
    ],
    leadTalkedDaysAgo: 30,
    othersTalked: 5,
  },
  {
    key: "invoicing",
    name: "Invoicing",
    does: "Invoices shipments and collects what is owed",
    jobs: [
      { title: "Finance manager", count: 1 },
      { title: "Billing clerk", count: 5 },
      { title: "Credit controller", count: 1 },
    ],
    leadTalkedDaysAgo: 26,
    othersTalked: 5,
  },
  {
    key: "purchasing",
    name: "Purchasing",
    does: "Buys transport capacity and pays carriers",
    jobs: [
      { title: "Purchasing lead", count: 1 },
      { title: "Buyer", count: 5 },
    ],
    othersTalked: 3,
  },
  {
    key: "people",
    name: "People and culture",
    does: "Hires, onboards and looks after everyone",
    jobs: [
      { title: "Head of people", count: 1 },
      { title: "HR advisor", count: 3 },
    ],
    leadTalkedDaysAgo: 25,
    othersTalked: 2,
  },
  {
    key: "it",
    name: "IT",
    does: "Keeps the systems and the service desk running",
    jobs: [
      { title: "IT manager", count: 1 },
      { title: "Systems administrator", count: 2 },
      { title: "Service desk", count: 2 },
    ],
    othersTalked: 0,
  },
];

/**
 * The company's own groups of teams, the four lobes of the Brain's map,
 * as Grasp would arrange them. "Night shift" is a team the Brain heard of
 * in a conversation and no staff list names (brain-records.ts).
 */
export const groups: {
  id: string;
  name: string;
  teams: (TeamKey | "night")[];
}[] = [
  {
    id: "group-commercial",
    name: "Commercial",
    teams: ["sales", "service", "pricing"],
  },
  {
    id: "group-operations",
    name: "Operations",
    teams: ["planning", "warehouse", "customs", "night"],
  },
  {
    id: "group-finance",
    name: "Finance",
    teams: ["invoicing", "purchasing"],
  },
  {
    id: "group-people-and-it",
    name: "People and IT",
    teams: ["people", "it"],
  },
];

const firstNames = [
  "Annika",
  "Bastian",
  "Carys",
  "Dorian",
  "Elske",
  "Florin",
  "Greta",
  "Henrik",
  "Isolde",
  "Jorim",
  "Katja",
  "Leander",
  "Mirte",
  "Niels",
  "Odette",
  "Pascal",
  "Quirine",
  "Ruben",
  "Sanna",
  "Tobias",
  "Ulla",
  "Viktor",
  "Wende",
] as const;

const lastNames = [
  "Aldersen",
  "Brinkhof",
  "Calloway",
  "Dreesman",
  "Eikenaar",
  "Falkner",
  "Groenveld",
  "Hollis",
  "Ingram",
  "Jorritsma",
  "Kestner",
  "Lindqvist",
  "Marlowe",
  "Nyberg",
  "Oosting",
  "Pellikaan",
  "Quist",
  "Rasmussen",
  "Sterk",
] as const;

/** Letters, digits and dashes: a roster ID, or an email's local part. */
const slugOf = (name: string): string =>
  name.trim().toLowerCase().replaceAll(/ +/gu, "-");

/** Someone on the staff list, with the team they are in. */
export interface Member {
  id: string;
  name: string;
  email: string;
  team: TeamKey;
  title: string;
  /** Leads their team: the first of its first job. */
  lead: boolean;
}

/**
 * Everyone who works there, team by team in the list's order, each team's
 * lead first. Names pair the two lists so none repeats: 23 first names and
 * 19 last names, coprime, make 437 pairs before one comes back.
 */
export const members = (): Member[] => {
  const all: Member[] = [];
  for (const team of teams) {
    for (const [job, { title, count }] of team.jobs.entries()) {
      for (let index = 0; index < count; index += 1) {
        const at = all.length;
        const name = `${firstNames[at % firstNames.length] ?? ""} ${lastNames[at % lastNames.length] ?? ""}`;
        all.push({
          id: slugOf(name),
          name,
          email: `${slugOf(name).replaceAll("-", ".")}@acme.test`,
          team: team.key,
          title,
          lead: job === 0 && index === 0,
        });
      }
    }
  }
  return all;
};

/** Who works where, as the admin confirms it: every team with its lead and what it does. */
export const roster = (): RosterInput => {
  const everyone = members();
  return {
    teams: teams.map(({ key, name, does }) => ({
      id: `team-${key}`,
      name,
      does,
      lead: everyone.find((each) => each.team === key && each.lead)?.id ?? null,
    })),
    people: everyone.map(({ id, name, email, team, title }) => ({
      id,
      name,
      email,
      team: `team-${team}`,
      title,
    })),
  };
};

/**
 * The kickoff with the sponsor as Stephen reads it: each of the ten things
 * he needs said, with the words it rests on, and the teams the sponsor
 * named with the sizes he gave, which differ a little from the staff list.
 */
export const reading: KickoffReading = {
  sponsor: "Rolf",
  fields: {
    business: {
      text: "A freight forwarder in north-west Europe: road, rail and short-sea transport, customs and two cross-dock warehouses.",
      quote:
        "We move freight by road, rail and short sea, we clear it through customs, and we run two cross-docks of our own.",
    },
    teams: {
      text: "Ten teams: sales, customer service, pricing, planning, warehouse, customs, invoicing, purchasing, people and IT.",
      quote:
        "Commercial is sales, service and pricing. Operations is planning, the warehouses and customs. Then finance, people and IT.",
    },
    goals: {
      text: "Grow volume by a fifth in two years without adding planners or declarants, and answer every shipper the same day.",
      quote:
        "I want twenty percent more freight through the same teams, and nobody waiting a day for an answer from us.",
    },
    success: {
      text: "Planners plan and declarants declare: nobody retypes what another system already knows.",
      quote:
        "Success is when a planner plans and a declarant declares, and nobody types an order over from an email.",
    },
    stakeholders: {
      text: "The managing director sponsors it; the operations director runs it with the heads of planning, customs and finance.",
      quote:
        "I sponsor it and Ilse runs it, with the heads of planning, customs and finance beside her.",
    },
    pain: {
      text: "Orders, customs documents and proofs of delivery arrive by email and are typed over by hand; invoices wait on paperwork.",
      quote:
        "Everything comes in by email and gets typed over, and we invoice two weeks late because the proof of delivery is missing.",
    },
    limits: {
      text: "Nothing is filed with customs and no rate is sent to a shipper without a person's check.",
      quote:
        "No declaration goes out and no price goes to a customer unless one of ours has looked at it.",
    },
    sensitivities: {
      text: "Shippers' rates and volumes, and a warehouse team wary of being measured.",
      quote:
        "The warehouse will ask whether this counts their pallets per hour. It doesn't, and we have to say that out loud.",
    },
    systems: {
      text: "Microsoft 365, the transport system Routeboard, the warehouse system Dockline, Tariffdesk for customs and Ledgerly for finance.",
      quote:
        "We live in Outlook and Teams, planning runs on Routeboard, the warehouse on Dockline, customs on Tariffdesk, finance on Ledgerly.",
    },
    languages: {
      text: "English at work, Dutch and German with shippers and carriers.",
      quote:
        "We speak English in the office, and Dutch or German with most customers and carriers.",
    },
  },
  ask: {},
  teams: [
    { name: "Sales", does: "Wins and keeps shippers", people: 10 },
    { name: "Customer service", does: "Answers shippers", people: 9 },
    { name: "Pricing and tenders", does: "Rates and tenders", people: 6 },
    { name: "Transport planning", does: "Plans every load", people: 10 },
    { name: "Warehouse", does: "Runs the cross-docks", people: 14 },
    { name: "Customs", does: "Files declarations", people: 7 },
    { name: "Invoicing", does: "Invoices and collects", people: 7 },
    { name: "Purchasing", does: "Buys capacity", people: 5 },
    { name: "People and culture", does: "Hires and onboards", people: 4 },
    { name: "IT", does: "Systems and service desk", people: 5 },
  ],
};

/** How a team works, as its people told it: one of its claims on the Brain page. */
export interface ClaimSeed {
  team: TeamKey;
  kind: StatementKind;
  text: string;
}

/**
 * The teams' claims: what the onboarding puts together from the lines a
 * team's people shared as how their team works. In the Brain's own words,
 * never a quote, naming roles and never people.
 */
export const claims: ClaimSeed[] = [
  {
    team: "sales",
    kind: "handover",
    text: "An accepted quote goes to Transport planning as a forwarded email thread, with the agreed rate somewhere in it.",
  },
  {
    team: "sales",
    kind: "tool",
    text: "Account managers keep their own customer notes in spreadsheets beside Clientbook.",
  },
  {
    team: "sales",
    kind: "rule",
    text: "A discount above five percent needs the head of sales before it is quoted.",
  },
  {
    team: "service",
    kind: "blocker",
    text: "A question about a delivery waits until a planner answers by phone or chat, because Routeboard shows service no live status.",
  },
  {
    team: "service",
    kind: "tool",
    text: "Every question comes into one shared mailbox and is picked up by whoever sees it first.",
  },
  {
    team: "service",
    kind: "handover",
    text: "A damage claim goes from service to the warehouse as a photo and a note in the shared mailbox.",
  },
  {
    team: "pricing",
    kind: "rule",
    text: "A tender answer is checked by a second analyst before it leaves.",
  },
  {
    team: "pricing",
    kind: "tool",
    text: "Carrier rates live in one shared rate sheet that two people may edit.",
  },
  {
    team: "planning",
    kind: "handover",
    text: "Planning gives the warehouse the next day's loads as a list at four in the afternoon.",
  },
  {
    team: "planning",
    kind: "blocker",
    text: "A load can't be planned until its order is typed into Routeboard from the shipper's email.",
  },
  {
    team: "planning",
    kind: "rule",
    text: "A subcontracted carrier is used only after Purchasing confirmed its rate.",
  },
  {
    team: "planning",
    kind: "tool",
    text: "Planners keep a whiteboard of the day's exceptions beside Routeboard.",
  },
  {
    team: "warehouse",
    kind: "rule",
    text: "Nothing leaves the dock without a scan of every pallet label.",
  },
  {
    team: "warehouse",
    kind: "handover",
    text: "The proof of delivery comes back on paper with the driver and is scanned at the dock office the next morning.",
  },
  {
    team: "warehouse",
    kind: "blocker",
    text: "Inbound trucks without a booked slot wait at the gate until a dock is free.",
  },
  {
    team: "customs",
    kind: "rule",
    text: "A declaration above the value threshold is signed off by the head of customs before filing.",
  },
  {
    team: "customs",
    kind: "blocker",
    text: "A declaration waits on the commercial invoice and the packing list, which shippers send late or incomplete.",
  },
  {
    team: "customs",
    kind: "tool",
    text: "Commodity codes are looked up in Tariffdesk and in a team spreadsheet of earlier rulings.",
  },
  {
    team: "invoicing",
    kind: "blocker",
    text: "A shipment is invoiced only once its proof of delivery is in, which takes up to two weeks.",
  },
  {
    team: "invoicing",
    kind: "handover",
    text: "Surcharges agreed by a planner reach invoicing as a remark on the order, when they are written down at all.",
  },
  {
    team: "invoicing",
    kind: "rule",
    text: "A credit note above 500 euros needs the finance manager.",
  },
  {
    team: "purchasing",
    kind: "tool",
    text: "Carrier invoices are matched to loads by hand, in Ledgerly beside a Routeboard export.",
  },
  {
    team: "purchasing",
    kind: "rule",
    text: "A new carrier is paid only after its insurance and licence are on file.",
  },
  {
    team: "people",
    kind: "handover",
    text: "A new hire's accounts are asked of IT by email, a week before the first day.",
  },
  {
    team: "people",
    kind: "tool",
    text: "Leave and sickness are kept in Peoplebase; warehouse shifts in a spreadsheet of their own.",
  },
];

/**
 * The lines each team's teller agreed to in their interview's read-back:
 * one shared as how their team works, what makes the team's results show
 * and its claims and drawings rest on them, and one they left only
 * counted anonymously, which makes them one who may back the company's
 * opinions.
 */
export const tellerLines: Pick<
  InterviewFact,
  "id" | "tag" | "text" | "record" | "share"
>[] = [
  {
    id: "f1",
    tag: "step",
    text: "Told how the team's work runs, step by step.",
    record: "Told how the team's work runs, step by step.",
    share: "team",
  },
  {
    id: "f2",
    tag: "wish",
    text: "Wants less typing over of what arrives by email.",
    record: "Wants less typing over of what arrives by email.",
  },
];

/**
 * What five or more people across the company say, put together from what
 * they left only counted anonymously: never a team's.
 */
export const opinions: { kind: StatementKind; text: string }[] = [
  {
    kind: "wish",
    text: "People want one place to see where a shipment is, instead of asking a colleague.",
  },
  {
    kind: "blocker",
    text: "Too much is typed over from email into a system by hand.",
  },
  {
    kind: "wish",
    text: "People want AI to draft routine emails, and to send nothing without their check.",
  },
  {
    kind: "tool",
    text: "Spreadsheets fill the gaps between Routeboard, Dockline and Ledgerly.",
  },
  {
    kind: "blocker",
    text: "Month-end is harder than it should be because paperwork arrives late.",
  },
];

/** A drawing's own parts: what the seed gives it beyond what every drawing has. */
type Drawn = Pick<
  WorkflowVersionRecord,
  "starts" | "steps" | "waits" | "differently"
> &
  Partial<
    Pick<
      WorkflowVersionRecord,
      | "state"
      | "decides"
      | "own"
      | "ai"
      | "right"
      | "ask"
      | "next"
      | "term"
      | "volumes"
      | "takes"
      | "wrong"
      | "open"
    >
  >;

/** A piece of a team's work as the onboarding drew it from its interviews. */
export interface DrawingSeed {
  key: string;
  team: TeamKey;
  name: string;
  /** Its name in the language its people speak. */
  local: string;
  drawn: Drawn;
}

/** A step, with who does it (a role), where, and how long one takes. */
const step = (
  text: string,
  who: string,
  tool: string,
  normal: number | null = null,
  documented = false
): WorkflowVersionRecord["steps"][number] => ({
  text,
  who,
  tool,
  minutes:
    normal === null
      ? null
      : {
          quickest: Math.max(1, Math.round(normal / 2)),
          normal,
          longest: normal * 3,
          basis: "estimated",
        },
  documented,
});

/**
 * The drawings: how a piece of work runs today, step by step, with who
 * does each step as a role and never who told it.
 */
export const drawings: DrawingSeed[] = [
  {
    key: "order-entry",
    team: "planning",
    name: "Taking a transport order into Routeboard",
    local: "Order invoeren",
    drawn: {
      state: "complete",
      starts: "A shipper's order arrives in the planning mailbox.",
      steps: [
        step(
          "Open the order email and its attachment",
          "Planner",
          "Microsoft 365",
          2
        ),
        step(
          "Type the addresses, pallets and dates into Routeboard",
          "Planner",
          "Routeboard",
          8
        ),
        step(
          "Check the agreed rate against the rate sheet",
          "Planner",
          "Rate sheet",
          3
        ),
        step(
          "Confirm the order to the shipper by email",
          "Planner",
          "Microsoft 365",
          2
        ),
      ],
      waits: [
        "A missing delivery window: the planner asks the shipper and waits.",
      ],
      differently: [
        {
          when: "The shipper sends orders through the EDI gateway",
          does: "The order is in Routeboard already and is only checked",
          outOfTen: 2,
          after: 0,
        },
      ],
      decides:
        "The planner decides whether an order with a missing window is taken.",
      own: "A personal list of shippers whose orders always need a call.",
      ai: "",
      right: "Every address and date as the shipper sent them.",
      ask: "The account manager, when the rate isn't on the sheet.",
      next: "The order is ready to plan onto a load.",
      term: {
        word: "window",
        meaning: "The hours in which a consignee takes delivery.",
      },
      volumes: [
        { of: "team", per: "week", low: 380, high: 450, basis: "estimated" },
      ],
      takes: { unit: "minutes", quickest: 8, longest: 40, basis: "estimated" },
      wrong: { low: 1, high: 2, basis: "estimated" },
      open: ["How many orders a week could come through the EDI gateway."],
    },
  },
  {
    key: "load-plan",
    team: "planning",
    name: "Planning the next day's loads",
    local: "Ritten plannen",
    drawn: {
      state: "saturating",
      starts:
        "The orders for tomorrow are in Routeboard by two in the afternoon.",
      steps: [
        step(
          "Group orders by region and delivery window",
          "Planner",
          "Routeboard",
          30
        ),
        step("Assign own trucks first", "Planner", "Routeboard", 20),
        step(
          "Ask Purchasing for a carrier for what is left",
          "Planner",
          "Microsoft 365",
          10
        ),
        step(
          "Send the load list to the warehouse",
          "Planner",
          "Microsoft 365",
          5,
          true
        ),
      ],
      waits: ["Purchasing's answer on a carrier's rate."],
      differently: [
        {
          when: "A load needs a tail lift or cooled transport",
          does: "It is planned by the head of planning",
          outOfTen: 1,
          after: 1,
        },
      ],
      decides: "The head of planning decides when a load goes out half full.",
      right: "Every order on a load before four.",
      next: "The warehouse picks and stages by the load list.",
      volumes: [
        { of: "team", per: "week", low: 150, high: 190, basis: "estimated" },
      ],
      takes: { unit: "hours", quickest: 2, longest: 4, basis: "estimated" },
    },
  },
  {
    key: "inbound",
    team: "warehouse",
    name: "Receiving an inbound truck",
    local: "Inslag",
    drawn: {
      state: "complete",
      starts: "A truck reports at the gate.",
      steps: [
        step(
          "Check the slot booking and assign a dock",
          "Shift lead",
          "Dockline",
          3
        ),
        step(
          "Unload and count the pallets against the consignment note",
          "Warehouse operator",
          "",
          25,
          true
        ),
        step(
          "Scan every pallet label into Dockline",
          "Warehouse operator",
          "Handheld scanners",
          10,
          true
        ),
        step(
          "Note damage with a photo and sign the consignment note",
          "Shift lead",
          "Handheld scanners",
          5
        ),
      ],
      waits: ["A truck without a slot waits for a free dock."],
      differently: [
        {
          when: "The count differs from the consignment note",
          does: "The shift lead calls customer service before signing",
          outOfTen: 1,
          after: 1,
        },
      ],
      decides: "The shift lead decides whether a damaged pallet is refused.",
      right: "The count in Dockline equals the consignment note.",
      next: "The pallets are staged for their outbound load.",
      volumes: [
        { of: "team", per: "week", low: 110, high: 140, basis: "estimated" },
      ],
      takes: { unit: "minutes", quickest: 25, longest: 90, basis: "estimated" },
      wrong: { low: 0, high: 1, basis: "estimated" },
    },
  },
  {
    key: "proof-of-delivery",
    team: "warehouse",
    name: "Bringing the proof of delivery back",
    local: "Afleverbewijs verwerken",
    drawn: {
      state: "mapping",
      starts: "A driver comes back with signed consignment notes.",
      steps: [
        step("Hand the signed notes in at the dock office", "Driver", ""),
        step(
          "Scan each note and attach it to its order",
          "Warehouse operator",
          "Dockline",
          2
        ),
      ],
      waits: [
        "Notes from subcontracted carriers arrive by post, up to two weeks later.",
      ],
      differently: [],
      next: "Invoicing can invoice the shipment.",
      open: ["How many notes a week come from subcontracted carriers."],
    },
  },
  {
    key: "import-declaration",
    team: "customs",
    name: "Filing an import declaration",
    local: "Invoeraangifte",
    drawn: {
      state: "variants",
      starts: "A shipment from outside the EU is announced by the planner.",
      steps: [
        step(
          "Collect the commercial invoice and packing list from the shipper",
          "Customs declarant",
          "Microsoft 365",
          15
        ),
        step(
          "Look up the commodity code for each line",
          "Customs declarant",
          "Tariffdesk",
          20,
          true
        ),
        step("Enter the declaration", "Customs declarant", "Tariffdesk", 15),
        step(
          "Have a declaration above the threshold signed off",
          "Head of customs",
          "Tariffdesk",
          5,
          true
        ),
        step(
          "File it and send the release to planning",
          "Customs declarant",
          "Tariffdesk",
          3
        ),
      ],
      waits: ["The shipper's documents, which arrive late or incomplete."],
      differently: [
        {
          when: "The goods were declared before under the same code",
          does: "The earlier declaration is copied and only the values change",
          outOfTen: 4,
          after: 0,
        },
        {
          when: "Customs selects the shipment for inspection",
          does: "The declarant books the inspection and tells planning",
          outOfTen: 1,
          after: 4,
        },
      ],
      decides:
        "The declarant decides the commodity code; the head of customs when in doubt.",
      own: "A team spreadsheet of earlier rulings.",
      ai: "Some declarants ask an AI assistant to read a packing list; nobody files what it says unchecked.",
      right: "The code, the value and the origin, each matching the invoice.",
      ask: "The head of customs.",
      next: "Planning may release the load.",
      term: {
        word: "release",
        meaning: "Customs' word that the goods may move on.",
      },
      volumes: [
        { of: "team", per: "week", low: 90, high: 120, basis: "estimated" },
      ],
      takes: {
        unit: "minutes",
        quickest: 20,
        longest: 120,
        basis: "estimated",
      },
      wrong: { low: 1, high: 3, basis: "estimated" },
      open: ["How often a declaration is corrected after filing."],
    },
  },
  {
    key: "shipment-invoice",
    team: "invoicing",
    name: "Invoicing a delivered shipment",
    local: "Zending factureren",
    drawn: {
      state: "complete",
      starts: "A shipment's proof of delivery is attached to its order.",
      steps: [
        step(
          "Check the order's rate and its surcharges",
          "Billing clerk",
          "Routeboard",
          4
        ),
        step("Create the invoice", "Billing clerk", "Ledgerly", 3, true),
        step(
          "Attach the proof of delivery and send it",
          "Billing clerk",
          "Microsoft 365",
          2
        ),
      ],
      waits: ["The proof of delivery, up to two weeks."],
      differently: [
        {
          when: "A surcharge is on the order without an amount",
          does: "The clerk asks the planner who agreed it",
          outOfTen: 2,
          after: 0,
        },
      ],
      decides: "The billing clerk decides nothing: the rate is the order's.",
      right: "The invoice equals the order, with every surcharge on it.",
      ask: "The planner of the load.",
      next: "The credit controller follows the payment.",
      volumes: [
        { of: "team", per: "week", low: 350, high: 420, basis: "estimated" },
      ],
      takes: { unit: "minutes", quickest: 5, longest: 25, basis: "estimated" },
      wrong: { low: 1, high: 2, basis: "estimated" },
    },
  },
  {
    key: "question-answer",
    team: "service",
    name: "Answering where a shipment is",
    local: "Statusvraag beantwoorden",
    drawn: {
      state: "complete",
      starts:
        "A shipper or consignee asks by email or phone where a shipment is.",
      steps: [
        step(
          "Find the order by its reference",
          "Service agent",
          "Routeboard",
          2
        ),
        step(
          "Ask the planner of the load for the truck's position",
          "Service agent",
          "Microsoft 365",
          6
        ),
        step("Answer the question", "Service agent", "Microsoft 365", 3),
      ],
      waits: ["The planner's answer, longest in the afternoon."],
      differently: [],
      right: "An answer the same day.",
      ask: "The planner of the load.",
      next: "Nothing, unless the delivery is late: then the account manager hears of it.",
      volumes: [
        { of: "team", per: "week", low: 500, high: 650, basis: "estimated" },
      ],
      takes: { unit: "minutes", quickest: 4, longest: 45, basis: "estimated" },
    },
  },
  {
    key: "tender-answer",
    team: "pricing",
    name: "Answering a tender",
    local: "Tender beantwoorden",
    drawn: {
      state: "saturating",
      starts: "A shipper sends a tender with its lanes and volumes.",
      steps: [
        step(
          "Read the tender and list its lanes",
          "Pricing analyst",
          "Microsoft 365",
          60
        ),
        step(
          "Price each lane from the rate sheet and past loads",
          "Pricing analyst",
          "Rate sheet",
          240
        ),
        step(
          "Have a second analyst check the answer",
          "Pricing analyst",
          "Rate sheet",
          60,
          true
        ),
        step(
          "Send it with the account manager",
          "Pricing lead",
          "Microsoft 365",
          20
        ),
      ],
      waits: ["Carrier rates for lanes not on the sheet."],
      differently: [],
      decides: "The pricing lead decides the margin on each lane.",
      right: "Every lane priced, none below cost.",
      next: "Sales follows the tender up.",
      volumes: [
        { of: "team", per: "month", low: 6, high: 10, basis: "estimated" },
      ],
      takes: { unit: "hours", quickest: 6, longest: 30, basis: "estimated" },
    },
  },
  {
    key: "quote",
    team: "sales",
    name: "Quoting a lane",
    local: "Offerte maken",
    drawn: {
      state: "complete",
      starts: "A shipper asks for a rate on a lane.",
      steps: [
        step(
          "Look the lane up on the rate sheet",
          "Account manager",
          "Rate sheet",
          5
        ),
        step(
          "Ask Pricing for a lane that isn't on it",
          "Account manager",
          "Microsoft 365",
          5
        ),
        step(
          "Write the quote and send it",
          "Account manager",
          "Clientbook",
          15
        ),
      ],
      waits: ["Pricing's answer on a new lane, about two days."],
      differently: [],
      decides: "The account manager decides a discount up to five percent.",
      right: "A quote the shipper can accept as it is.",
      ask: "The pricing lead.",
      next: "An accepted quote goes to Transport planning.",
      volumes: [
        { of: "team", per: "week", low: 40, high: 60, basis: "estimated" },
      ],
      takes: { unit: "minutes", quickest: 20, longest: 60, basis: "estimated" },
    },
  },
  {
    key: "new-hire",
    team: "people",
    name: "Getting a new hire ready for day one",
    local: "Nieuwe medewerker voorbereiden",
    drawn: {
      state: "mapping",
      starts: "A contract is signed.",
      steps: [
        step(
          "Enter the new hire in Peoplebase",
          "HR advisor",
          "Peoplebase",
          10
        ),
        step(
          "Ask IT for accounts and a laptop by email",
          "HR advisor",
          "Microsoft 365",
          5
        ),
        step(
          "Plan the first week with the team's lead",
          "HR advisor",
          "Microsoft 365",
          20
        ),
      ],
      waits: ["IT's confirmation that the accounts exist."],
      differently: [],
      right: "Accounts, a laptop and a plan on the first morning.",
      next: "The team's lead takes over.",
    },
  },
];

/**
 * A drawing whole, as the onboarding keeps one: what the seed gave it, and
 * nothing where it gave none. Refuses one that isn't a drawing core reads.
 */
export const drawingRecord = (
  seed: DrawingSeed,
  placed: { workflowId: string; sourceId: string; date: string }
): WorkflowVersionRecord => {
  const record = brainRecordSchema.parse({
    type: "workflowVersion",
    id: `${placed.workflowId}-v1`,
    ...placed,
    state: "mapping",
    decides: "",
    own: "",
    ai: "",
    right: "",
    ask: "",
    next: "",
    term: null,
    differs: null,
    volumes: [],
    takes: null,
    wrong: null,
    open: [],
    ...seed.drawn,
  });
  if (record.type !== "workflowVersion") {
    throw new Error(`${seed.key} isn't a drawing`);
  }
  return record;
};
