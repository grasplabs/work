/**
 * What an admin of Kestrelbrook Logistics (brain-company.ts) adds to the
 * Brain through `brain.addRecords`: where facts came from (interviews,
 * chats, documents, imports, a run log), the tools the teams use, each
 * team's pieces of work, what was said about them, one statement of every
 * kind many times over, sizes and stakeholders that changed, a team no
 * staff list names, questions nobody answered yet, and the board's goals.
 *
 * As the schema asks (packages/shared/src/brain-records.ts): a statement
 * is an agreed fact in the Brain's words, never a quote, and nothing names
 * a person, only roles.
 */
import type { StatementKind } from "@grasp-os/shared/brain";
import { brainRecordsMaxPerCall } from "@grasp-os/shared/brain-records";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";

import type { TeamKey } from "./brain-company.ts";

/** The team no staff list names: heard of in the warehouse's interview. */
export const nightShiftId = "team_night_shift";

/** What the records are placed in: the stack's ids for the teams, and the days things happened. */
export interface Placing {
  /** The Brain's id for a staff-list team. */
  team: (key: TeamKey) => string;
  /** The day `daysAgo` days back, as `YYYY-MM-DD`. */
  day: (daysAgo: number) => string;
}

type SourceRecord = Extract<BrainRecordInput, { type: "source" }>;

interface SourceSeed {
  id: string;
  kind: SourceRecord["kind"];
  title: string;
  daysAgo: number;
  who?: string;
  how?: string;
  step?: SourceRecord["step"];
  interviewee?: SourceRecord["interviewee"];
  teams?: TeamKey[];
}

/** A team's two conversations an admin wrote facts up from: with its lead, and with those who do the work. */
const conversations = (
  team: TeamKey,
  name: string,
  role: string,
  daysAgo: number
): SourceSeed[] => [
  {
    id: `src-${team}-lead`,
    kind: "interview",
    title: `Follow-up with ${name}`,
    daysAgo,
    how: "Live, 45 minutes",
    step: 2,
    interviewee: "stakeholder",
    teams: [team],
  },
  {
    id: `src-${team}-floor`,
    kind: "interview",
    title: `Working session with ${name}`,
    daysAgo: daysAgo - 4,
    who: role,
    how: "Live, 60 minutes",
    step: 2,
    interviewee: "employee",
    teams: [team],
  },
];

/**
 * Where the facts came from. Purchasing has no conversation with its lead
 * and IT none at all, so both still wait to be interviewed.
 */
const sources: SourceSeed[] = [
  ...conversations("sales", "Sales", "Account manager", 24),
  ...conversations("service", "Customer service", "Service agent", 23),
  ...conversations("pricing", "Pricing and tenders", "Pricing analyst", 22),
  ...conversations("planning", "Transport planning", "Planner", 25),
  // Three more conversations with planning, so one piece of its work was
  // told in five: what the Brain needs to say it heard it.
  {
    id: "src-planning-floor-2",
    kind: "interview",
    title: "Second working session with Transport planning",
    daysAgo: 15,
    who: "Planner",
    how: "Live, 45 minutes",
    step: 2,
    interviewee: "employee",
    teams: ["planning"],
  },
  {
    id: "src-planning-floor-3",
    kind: "interview",
    title: "Working session with the late planners",
    daysAgo: 11,
    who: "Planner",
    how: "Live, 30 minutes",
    step: 2,
    interviewee: "employee",
    teams: ["planning"],
  },
  {
    id: "src-chat-order-entry",
    kind: "chat",
    title: "Chat about typing orders over",
    daysAgo: 7,
    who: "Planner",
    how: "Chat link",
    step: 2,
    teams: ["planning"],
  },
  ...conversations("warehouse", "Warehouse", "Warehouse operator", 21),
  ...conversations("customs", "Customs", "Customs declarant", 24),
  ...conversations("invoicing", "Invoicing", "Billing clerk", 20),
  ...conversations("people", "People and culture", "HR advisor", 19),
  {
    id: "src-purchasing-floor",
    kind: "interview",
    title: "Working session with Purchasing",
    daysAgo: 17,
    who: "Buyer",
    how: "Live, 60 minutes",
    step: 2,
    interviewee: "employee",
    teams: ["purchasing"],
  },
  {
    id: "src-board-review",
    kind: "interview",
    title: "Board review of the goals",
    daysAgo: 12,
    how: "Live, 30 minutes",
    step: 1,
  },
  {
    id: "src-chat-customs-documents",
    kind: "chat",
    title: "Chat about late customs documents",
    daysAgo: 9,
    who: "Customs declarant",
    how: "Chat link",
    step: 2,
    teams: ["customs"],
  },
  {
    id: "src-chat-dock-slots",
    kind: "chat",
    title: "Chat about dock slots",
    daysAgo: 8,
    who: "Warehouse operator",
    how: "Chat link",
    step: 2,
    teams: ["warehouse"],
  },
  {
    id: "src-chat-credit-notes",
    kind: "chat",
    title: "Chat about credit notes",
    daysAgo: 6,
    who: "Billing clerk",
    how: "Chat link",
    step: 2,
    teams: ["invoicing"],
  },
  {
    id: "src-chat-quotes",
    kind: "chat",
    title: "Chat about quoting new lanes",
    daysAgo: 4,
    who: "Account manager",
    how: "Chat link",
    step: 3,
    teams: ["sales"],
  },
  {
    id: "src-doc-customs-handbook",
    kind: "document",
    title: "Customs handbook",
    daysAgo: 33,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-doc-dock-rules",
    kind: "document",
    title: "Dock safety and scanning rules",
    daysAgo: 33,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-doc-tender-playbook",
    kind: "document",
    title: "Tender playbook",
    daysAgo: 32,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-doc-payment-terms",
    kind: "document",
    title: "Credit and payment terms",
    daysAgo: 32,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-doc-carrier-checklist",
    kind: "document",
    title: "Carrier onboarding checklist",
    daysAgo: 31,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-doc-service-levels",
    kind: "document",
    title: "Service levels for shippers",
    daysAgo: 31,
    how: "Uploaded",
    step: 2,
  },
  {
    id: "src-import-hr",
    kind: "import",
    title: "Peoplebase export",
    daysAgo: 10,
    how: "File export",
    step: 2,
  },
  {
    id: "src-import-orders",
    kind: "import",
    title: "Routeboard order export",
    daysAgo: 14,
    how: "File export",
    step: 2,
  },
  {
    id: "src-runlog-invoices",
    kind: "runLog",
    title: "Invoice run log, last month",
    daysAgo: 5,
    how: "Run log",
  },
];

type ToolRecord = Extract<BrainRecordInput, { type: "tool" }>;

interface ToolSeed {
  id: string;
  name: string;
  teams: TeamKey[];
  source: string;
  ai?: ToolRecord["ai"];
}

/**
 * The tools the teams named. Microsoft 365, Notion and Linear are in the
 * local stack's catalogue of connections, so their pages show what Grasp
 * could reach; the rest are the company's own systems, with made-up names.
 */
const tools: ToolSeed[] = [
  {
    id: "tool-m365",
    name: "Microsoft 365",
    teams: ["sales", "service", "planning", "customs", "invoicing", "people"],
    source: "src-sales-lead",
    ai: "builtIn",
  },
  {
    id: "tool-routeboard",
    name: "Routeboard",
    teams: ["planning", "service", "invoicing", "purchasing"],
    source: "src-planning-lead",
    ai: "none",
  },
  {
    id: "tool-dockline",
    name: "Dockline",
    teams: ["warehouse", "planning"],
    source: "src-warehouse-lead",
    ai: "none",
  },
  {
    id: "tool-tariffdesk",
    name: "Tariffdesk",
    teams: ["customs"],
    source: "src-customs-lead",
    ai: "builtIn",
  },
  {
    id: "tool-ledgerly",
    name: "Ledgerly",
    teams: ["invoicing", "purchasing"],
    source: "src-invoicing-lead",
    ai: "none",
  },
  {
    id: "tool-clientbook",
    name: "Clientbook",
    teams: ["sales", "service"],
    source: "src-sales-lead",
    ai: "none",
  },
  {
    id: "tool-rate-sheet",
    name: "Rate sheet",
    teams: ["pricing", "sales", "planning"],
    source: "src-pricing-lead",
  },
  {
    id: "tool-scanners",
    name: "Handheld scanners",
    teams: ["warehouse"],
    source: "src-warehouse-floor",
    ai: "none",
  },
  {
    id: "tool-edi",
    name: "EDI gateway",
    teams: ["planning"],
    source: "src-planning-lead",
    ai: "none",
  },
  {
    id: "tool-carrier-portal",
    name: "Carrier portal",
    teams: ["purchasing", "planning"],
    source: "src-purchasing-floor",
  },
  {
    id: "tool-customer-portal",
    name: "Customer portal",
    teams: ["service"],
    source: "src-service-lead",
    ai: "none",
  },
  {
    id: "tool-peoplebase",
    name: "Peoplebase",
    teams: ["people"],
    source: "src-people-lead",
    ai: "none",
  },
  {
    id: "tool-notion",
    name: "Notion",
    teams: ["pricing", "people"],
    source: "src-pricing-floor",
    ai: "builtIn",
  },
  {
    id: "tool-linear",
    name: "Linear",
    teams: ["it"],
    source: "src-people-lead",
  },
  {
    id: "tool-draftmate",
    name: "Draftmate",
    teams: ["service", "sales"],
    source: "src-service-floor",
    ai: "tool",
  },
  {
    id: "tool-rulings-sheet",
    name: "Rulings spreadsheet",
    teams: ["customs"],
    source: "src-customs-floor",
  },
  {
    id: "tool-shift-sheet",
    name: "Shift spreadsheet",
    teams: ["warehouse", "people"],
    source: "src-warehouse-lead",
  },
  {
    id: "tool-bank-portal",
    name: "Bank portal",
    teams: ["invoicing", "purchasing"],
    source: "src-invoicing-floor",
    ai: "none",
  },
];

type Pain = "low" | "medium" | "high";

/** One thing said about a piece of work: its kind and the fact, then what else it names. */
interface Said {
  kind: StatementKind;
  text: string;
  /** How much it hurts: blockers, time sinks and handovers only. */
  pain?: Pain;
  tools?: string[];
  /** Where it was said, when not in the team's working session. */
  source?: string;
  /** Other teams it is about, after the work's own. */
  teams?: TeamKey[];
  /** The earlier statement of this piece of work it follows up, by its place in the list. */
  follows?: number;
}

/** A piece of a team's work, with what was said about it. */
interface WorkSeed {
  id: string;
  name: string;
  team: TeamKey;
  said: Said[];
}

/**
 * The teams' pieces of work. Operations has twenty, so its region of the
 * map holds more than it shows at once and folds them; IT has none, as
 * nobody there talked yet.
 */
const works: WorkSeed[] = [
  // Sales
  {
    id: "work-quote-lane",
    name: "Quoting a new lane",
    team: "sales",
    said: [
      {
        kind: "timeSink",
        pain: "high",
        text: "A quote for a lane that isn't on the rate sheet takes about two days, because rates are asked of three carriers by email.",
        tools: ["tool-rate-sheet", "tool-m365"],
        teams: ["pricing"],
      },
      {
        kind: "handover",
        pain: "medium",
        text: "An accepted quote reaches Transport planning as a forwarded email thread.",
        teams: ["planning"],
        tools: ["tool-m365"],
      },
      {
        kind: "wish",
        text: "Sales wants a first rate estimate within an hour of a shipper's request.",
        source: "src-sales-lead",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "Since the rate sheet was cleaned up, a quote for a known lane takes half a day; a new lane still takes two days.",
        source: "src-chat-quotes",
        tools: ["tool-rate-sheet"],
        follows: 0,
      },
    ],
  },
  {
    id: "work-customer-records",
    name: "Keeping customer records current",
    team: "sales",
    said: [
      {
        kind: "blocker",
        pain: "medium",
        text: "Contact details in Clientbook are out of date for about one shipper in five.",
        tools: ["tool-clientbook"],
      },
      {
        kind: "tool",
        text: "Account managers keep their own contact lists in spreadsheets beside Clientbook.",
        tools: ["tool-clientbook"],
      },
      {
        kind: "rule",
        text: "Only the account manager changes a shipper's payment terms in Clientbook.",
        source: "src-sales-lead",
        tools: ["tool-clientbook"],
        teams: ["invoicing"],
      },
    ],
  },
  {
    id: "work-contract-renewal",
    name: "Renewing yearly contracts",
    team: "sales",
    said: [
      {
        kind: "goal",
        text: "Every yearly contract is renewed at least thirty days before it ends.",
        source: "src-sales-lead",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "Collecting last year's volumes for one shipper's renewal takes half a day.",
        tools: ["tool-routeboard"],
      },
      {
        kind: "handover",
        pain: "low",
        text: "Renewed rates go to Pricing and tenders by email, to be put on the rate sheet.",
        teams: ["pricing"],
        tools: ["tool-rate-sheet"],
      },
    ],
  },
  // Customer service
  {
    id: "work-status-questions",
    name: "Answering where a shipment is",
    team: "service",
    said: [
      {
        kind: "timeSink",
        pain: "high",
        text: "About six hundred questions a week ask where a shipment is, and each needs a planner's answer.",
        tools: ["tool-routeboard", "tool-m365"],
        teams: ["planning"],
      },
      {
        kind: "blocker",
        pain: "high",
        text: "Routeboard shows customer service an order's plan, never where the truck is now.",
        tools: ["tool-routeboard"],
      },
      {
        kind: "wish",
        text: "Service agents want to see a truck's last position without asking a planner.",
      },
      {
        kind: "tool",
        text: "Some service agents draft their answers with Draftmate and check them before sending.",
        tools: ["tool-draftmate"],
      },
      {
        kind: "goal",
        text: "Every question about a shipment is answered the same working day.",
        source: "src-doc-service-levels",
      },
    ],
  },
  {
    id: "work-damage-claims",
    name: "Handling a damage claim",
    team: "service",
    said: [
      {
        kind: "handover",
        pain: "medium",
        text: "A damage claim goes to the warehouse as a photo and a note in the shared mailbox.",
        teams: ["warehouse"],
        tools: ["tool-m365"],
      },
      {
        kind: "rule",
        text: "A claim is acknowledged to the shipper within two working days.",
        source: "src-doc-service-levels",
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "A claim waits on the dock's damage photo, which is on a scanner and not on the order.",
        tools: ["tool-scanners"],
        teams: ["warehouse"],
      },
    ],
  },
  {
    id: "work-delivery-appointments",
    name: "Booking delivery appointments",
    team: "service",
    said: [
      {
        kind: "timeSink",
        pain: "medium",
        text: "Booking a delivery appointment with a consignee takes two or three phone calls.",
      },
      {
        kind: "handover",
        pain: "low",
        text: "A booked appointment is typed into the order's remarks for the planner.",
        teams: ["planning"],
        tools: ["tool-routeboard"],
      },
    ],
  },
  {
    id: "work-portal-accounts",
    name: "Giving shippers portal access",
    team: "service",
    said: [
      {
        kind: "tool",
        text: "Shippers see their own orders in the customer portal, once customer service made their account.",
        tools: ["tool-customer-portal"],
        source: "src-service-lead",
      },
      {
        kind: "wish",
        text: "Customer service wants shippers to reset their own portal passwords.",
        tools: ["tool-customer-portal"],
      },
    ],
  },
  // Pricing and tenders
  {
    id: "work-tender-answer",
    name: "Answering a tender",
    team: "pricing",
    said: [
      {
        kind: "timeSink",
        pain: "high",
        text: "A tender of two hundred lanes takes two analysts a week to price.",
        tools: ["tool-rate-sheet"],
      },
      {
        kind: "rule",
        text: "A second analyst checks every tender answer before it leaves.",
        source: "src-doc-tender-playbook",
      },
      {
        kind: "goal",
        text: "A tender is answered three working days before its deadline.",
        source: "src-pricing-lead",
      },
      {
        kind: "wish",
        text: "Analysts want past loads on a lane beside its price while they answer a tender.",
        tools: ["tool-routeboard"],
      },
    ],
  },
  {
    id: "work-rate-sheet-upkeep",
    name: "Keeping the rate sheet current",
    team: "pricing",
    said: [
      {
        kind: "tool",
        text: "Carrier rates live in one shared rate sheet that two analysts may edit.",
        tools: ["tool-rate-sheet"],
        source: "src-pricing-lead",
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "Fuel surcharges change monthly and reach the rate sheet a week or two late.",
        tools: ["tool-rate-sheet"],
        teams: ["purchasing"],
      },
      {
        kind: "handover",
        pain: "medium",
        text: "Purchasing sends new carrier rates to Pricing as attachments, each in the carrier's own layout.",
        teams: ["purchasing"],
        tools: ["tool-m365"],
      },
    ],
  },
  {
    id: "work-margin-review",
    name: "Reviewing margin per shipper",
    team: "pricing",
    said: [
      {
        kind: "timeSink",
        pain: "medium",
        text: "The monthly margin review per shipper is put together by hand from two exports.",
        tools: ["tool-routeboard", "tool-ledgerly"],
        teams: ["invoicing"],
      },
      {
        kind: "tool",
        text: "The margin review is written up in Notion for the head of sales.",
        tools: ["tool-notion"],
        teams: ["sales"],
      },
    ],
  },
  // Transport planning
  {
    id: "work-order-entry",
    name: "Taking orders into Routeboard",
    team: "planning",
    said: [
      {
        kind: "timeSink",
        pain: "high",
        text: "About four hundred orders a week are typed into Routeboard from email, eight minutes each.",
        tools: ["tool-routeboard", "tool-m365"],
      },
      {
        kind: "tool",
        text: "One order in five comes through the EDI gateway and needs no typing.",
        tools: ["tool-edi"],
        source: "src-planning-lead",
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "An order without a delivery window can't be planned until the shipper answers.",
      },
      {
        kind: "wish",
        text: "Planners want an order read from its email and laid ready to check.",
      },
      {
        kind: "timeSink",
        pain: "high",
        text: "The Routeboard export counts 430 orders a week over the last quarter, 82 of them through the EDI gateway.",
        source: "src-import-orders",
        tools: ["tool-routeboard", "tool-edi"],
        follows: 0,
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "An order's attachment is a PDF, a spreadsheet or plain text, and each shipper lays it out its own way.",
        source: "src-planning-floor-2",
        tools: ["tool-m365"],
      },
      {
        kind: "rule",
        text: "An order that arrives after two in the afternoon is planned for the day after tomorrow, unless the head of planning says otherwise.",
        source: "src-planning-floor-3",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "On Mondays typing the weekend's orders over takes two planners the whole morning.",
        source: "src-chat-order-entry",
        tools: ["tool-routeboard"],
        follows: 0,
      },
    ],
  },
  {
    id: "work-load-planning",
    name: "Planning the next day's loads",
    team: "planning",
    said: [
      {
        kind: "goal",
        text: "Every order for tomorrow is on a load by four in the afternoon.",
        source: "src-planning-lead",
      },
      {
        kind: "handover",
        pain: "medium",
        text: "The warehouse gets the next day's loads as a list by email at four.",
        teams: ["warehouse"],
        tools: ["tool-m365", "tool-dockline"],
      },
      {
        kind: "rule",
        text: "Own trucks are filled before a carrier is asked.",
      },
    ],
  },
  {
    id: "work-carrier-booking",
    name: "Booking a subcontracted carrier",
    team: "planning",
    said: [
      {
        kind: "rule",
        text: "A subcontracted carrier is booked only after Purchasing confirmed its rate.",
        teams: ["purchasing"],
        source: "src-planning-lead",
      },
      {
        kind: "blocker",
        pain: "high",
        text: "A load waits on Purchasing's answer about a carrier's rate, longest after three in the afternoon.",
        teams: ["purchasing"],
      },
      {
        kind: "tool",
        text: "Loads are offered to carriers on the carrier portal and confirmed by phone.",
        tools: ["tool-carrier-portal"],
      },
    ],
  },
  {
    id: "work-exceptions",
    name: "Handling the day's exceptions",
    team: "planning",
    said: [
      {
        kind: "tool",
        text: "Planners keep the day's exceptions on a whiteboard beside Routeboard.",
        tools: ["tool-routeboard"],
      },
      {
        kind: "handover",
        pain: "high",
        text: "A delay reaches customer service only when a planner remembers to call.",
        teams: ["service"],
      },
      {
        kind: "wish",
        text: "Planners want customer service told of a delay without picking up the phone.",
        teams: ["service"],
      },
    ],
  },
  {
    id: "work-surcharges",
    name: "Agreeing surcharges with shippers",
    team: "planning",
    said: [
      {
        kind: "handover",
        pain: "high",
        text: "A surcharge a planner agrees by phone reaches invoicing as a remark on the order, often without an amount.",
        teams: ["invoicing"],
        tools: ["tool-routeboard"],
      },
      {
        kind: "rule",
        text: "Waiting time is charged after the first free hour at a consignee.",
        source: "src-doc-payment-terms",
      },
    ],
  },
  {
    id: "work-rail-bookings",
    name: "Booking rail and short-sea slots",
    team: "planning",
    said: [
      {
        kind: "timeSink",
        pain: "medium",
        text: "A rail or short-sea slot is booked on each operator's own website, then typed into Routeboard.",
        tools: ["tool-routeboard"],
      },
      {
        kind: "blocker",
        pain: "low",
        text: "A slot's cut-off time is only in the operator's confirmation email.",
        tools: ["tool-m365"],
      },
    ],
  },
  {
    id: "work-driver-briefing",
    name: "Briefing drivers for the day",
    team: "planning",
    said: [
      {
        kind: "handover",
        pain: "low",
        text: "Drivers get their day as a printed run sheet at the dock office.",
        teams: ["warehouse"],
      },
      {
        kind: "wish",
        text: "Planners want a changed run to reach the driver's phone.",
      },
    ],
  },
  // Warehouse
  {
    id: "work-inbound",
    name: "Receiving inbound trucks",
    team: "warehouse",
    said: [
      {
        kind: "blocker",
        pain: "medium",
        text: "A truck without a booked slot waits at the gate until a dock is free.",
        tools: ["tool-dockline"],
      },
      {
        kind: "rule",
        text: "Every pallet is counted against the consignment note before it is signed.",
        source: "src-doc-dock-rules",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "About one inbound truck in four arrives without a slot and is fitted in by the shift lead.",
        source: "src-chat-dock-slots",
        tools: ["tool-dockline"],
        follows: 0,
      },
    ],
  },
  {
    id: "work-outbound",
    name: "Staging and loading outbound",
    team: "warehouse",
    said: [
      {
        kind: "rule",
        text: "Nothing leaves the dock without a scan of every pallet label.",
        source: "src-doc-dock-rules",
        tools: ["tool-scanners"],
      },
      {
        kind: "handover",
        pain: "medium",
        text: "The load list comes from planning at four; changes after that come by phone.",
        teams: ["planning"],
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "A load list changed after four means pallets staged for the wrong dock.",
        teams: ["planning"],
        tools: ["tool-dockline"],
      },
    ],
  },
  {
    id: "work-proof-of-delivery",
    name: "Bringing proofs of delivery back",
    team: "warehouse",
    said: [
      {
        kind: "handover",
        pain: "high",
        text: "Signed consignment notes come back on paper and are scanned at the dock office the next morning.",
        teams: ["invoicing"],
        tools: ["tool-dockline"],
      },
      {
        kind: "timeSink",
        pain: "high",
        text: "Notes from subcontracted carriers arrive by post, up to two weeks after delivery.",
        teams: ["invoicing", "purchasing"],
      },
      {
        kind: "wish",
        text: "The warehouse wants drivers to photograph a signed note at the consignee.",
      },
    ],
  },
  {
    id: "work-damage-photos",
    name: "Recording damage at the dock",
    team: "warehouse",
    said: [
      {
        kind: "tool",
        text: "Damage is photographed with the handheld scanners; the photos stay on the device until someone copies them.",
        tools: ["tool-scanners"],
      },
      {
        kind: "handover",
        pain: "medium",
        text: "Customer service asks the dock for a damage photo by email, a day or more after delivery.",
        teams: ["service"],
        tools: ["tool-m365"],
      },
    ],
  },
  {
    id: "work-stock-count",
    name: "Counting stock at the cross-docks",
    team: "warehouse",
    said: [
      {
        kind: "timeSink",
        pain: "low",
        text: "The weekly count of pallets left on the floor takes two operators a morning.",
        tools: ["tool-dockline", "tool-scanners"],
      },
      {
        kind: "goal",
        text: "No pallet stays at a cross-dock longer than forty-eight hours.",
        source: "src-warehouse-lead",
      },
    ],
  },
  {
    id: "work-shift-planning",
    name: "Planning shifts",
    team: "warehouse",
    said: [
      {
        kind: "tool",
        text: "Shifts are planned in a spreadsheet the shift leads keep, apart from Peoplebase.",
        tools: ["tool-shift-sheet", "tool-peoplebase"],
        source: "src-warehouse-lead",
        teams: ["people"],
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "Approved leave in Peoplebase isn't in the shift spreadsheet until someone copies it over.",
        tools: ["tool-shift-sheet", "tool-peoplebase"],
        teams: ["people"],
      },
      {
        kind: "handover",
        pain: "low",
        text: "The night shift hands open trucks over to the morning shift on a paper list.",
      },
    ],
  },
  {
    id: "work-pallet-exchange",
    name: "Keeping the pallet exchange balance",
    team: "warehouse",
    said: [
      {
        kind: "timeSink",
        pain: "low",
        text: "Exchanged pallets are tallied per carrier on paper and typed over once a month.",
      },
      {
        kind: "wish",
        text: "Shift leads want the pallet balance per carrier kept where they scan.",
        tools: ["tool-scanners"],
      },
    ],
  },
  // Customs
  {
    id: "work-import-declaration",
    name: "Filing import declarations",
    team: "customs",
    said: [
      {
        kind: "blocker",
        pain: "high",
        text: "A declaration waits on the commercial invoice and the packing list, which shippers send late or incomplete.",
        tools: ["tool-m365"],
      },
      {
        kind: "rule",
        text: "A declaration above the value threshold is signed off by the head of customs before filing.",
        source: "src-doc-customs-handbook",
        tools: ["tool-tariffdesk"],
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "Typing a forty-line packing list into Tariffdesk takes about half an hour.",
        tools: ["tool-tariffdesk"],
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "Since shippers were sent a checklist, about one set of documents in three is still incomplete, down from one in two.",
        source: "src-chat-customs-documents",
        follows: 0,
      },
      {
        kind: "tool",
        text: "Some declarants have Tariffdesk's assistant read a packing list and check every line it filled.",
        tools: ["tool-tariffdesk"],
        source: "src-chat-customs-documents",
      },
    ],
  },
  {
    id: "work-commodity-codes",
    name: "Classifying goods",
    team: "customs",
    said: [
      {
        kind: "tool",
        text: "Commodity codes are looked up in Tariffdesk and in a team spreadsheet of earlier rulings.",
        tools: ["tool-tariffdesk", "tool-rulings-sheet"],
      },
      {
        kind: "rule",
        text: "A code not used before for a shipper is confirmed by a second declarant.",
        source: "src-doc-customs-handbook",
      },
      {
        kind: "wish",
        text: "Declarants want earlier rulings found by the goods' description, not by scrolling.",
        tools: ["tool-rulings-sheet"],
      },
    ],
  },
  {
    id: "work-export-declaration",
    name: "Filing export declarations",
    team: "customs",
    said: [
      {
        kind: "handover",
        pain: "medium",
        text: "Planning tells customs of an export load by forwarding the order, usually the afternoon before.",
        teams: ["planning"],
        tools: ["tool-m365"],
      },
      {
        kind: "goal",
        text: "An export declaration is filed before the truck is loaded.",
        source: "src-customs-lead",
      },
    ],
  },
  {
    id: "work-inspections",
    name: "Arranging customs inspections",
    team: "customs",
    said: [
      {
        kind: "blocker",
        pain: "medium",
        text: "A shipment selected for inspection holds its whole load at the dock.",
        teams: ["warehouse", "planning"],
      },
      {
        kind: "handover",
        pain: "medium",
        text: "The declarant tells planning of an inspection by phone and the warehouse hears it from planning.",
        teams: ["planning", "warehouse"],
      },
    ],
  },
  {
    id: "work-release",
    name: "Releasing cleared loads",
    team: "customs",
    said: [
      {
        kind: "handover",
        pain: "medium",
        text: "Customs' release reaches planning as an email with the declaration number.",
        teams: ["planning"],
        tools: ["tool-m365", "tool-tariffdesk"],
      },
      {
        kind: "wish",
        text: "Planners and declarants want a release to show on the order by itself.",
        teams: ["planning"],
        tools: ["tool-routeboard"],
      },
    ],
  },
  {
    id: "work-duty-statements",
    name: "Checking monthly duty statements",
    team: "customs",
    said: [
      {
        kind: "timeSink",
        pain: "low",
        text: "The monthly duty statement is checked line by line against the declarations filed.",
        tools: ["tool-tariffdesk"],
      },
      {
        kind: "handover",
        pain: "low",
        text: "Duties paid for a shipper go to invoicing as a spreadsheet once a month.",
        teams: ["invoicing"],
      },
    ],
  },
  // Invoicing
  {
    id: "work-shipment-invoices",
    name: "Invoicing delivered shipments",
    team: "invoicing",
    said: [
      {
        kind: "blocker",
        pain: "high",
        text: "A shipment is invoiced only once its proof of delivery is in, which takes up to two weeks.",
        teams: ["warehouse"],
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "About four hundred invoices a week are made one by one in Ledgerly from the order in Routeboard.",
        tools: ["tool-ledgerly", "tool-routeboard"],
      },
      {
        kind: "goal",
        text: "A shipment is invoiced within three working days of delivery.",
        source: "src-invoicing-lead",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "Last month's run log shows 1,640 invoices, 212 of them made more than ten days after delivery.",
        source: "src-runlog-invoices",
        tools: ["tool-ledgerly"],
        follows: 1,
      },
    ],
  },
  {
    id: "work-credit-notes",
    name: "Making credit notes",
    team: "invoicing",
    said: [
      {
        kind: "rule",
        text: "A credit note above 500 euros needs the finance manager.",
        source: "src-doc-payment-terms",
      },
      {
        kind: "timeSink",
        pain: "medium",
        text: "Most credit notes correct a surcharge that was on the order without an amount.",
        source: "src-chat-credit-notes",
        teams: ["planning"],
      },
      {
        kind: "wish",
        text: "Billing clerks want a surcharge refused on the order until it has an amount.",
        source: "src-chat-credit-notes",
        tools: ["tool-routeboard"],
      },
    ],
  },
  {
    id: "work-collections",
    name: "Chasing overdue invoices",
    team: "invoicing",
    said: [
      {
        kind: "tool",
        text: "Payments are read from the bank portal each morning and ticked off in Ledgerly.",
        tools: ["tool-bank-portal", "tool-ledgerly"],
      },
      {
        kind: "handover",
        pain: "low",
        text: "The credit controller tells the account manager before calling a shipper about an overdue invoice.",
        teams: ["sales"],
        source: "src-invoicing-lead",
      },
    ],
  },
  {
    id: "work-month-end",
    name: "Closing the month",
    team: "invoicing",
    said: [
      {
        kind: "blocker",
        pain: "medium",
        text: "Month-end waits on carrier invoices that Purchasing hasn't matched yet.",
        teams: ["purchasing"],
        tools: ["tool-ledgerly"],
      },
      {
        kind: "goal",
        text: "The month is closed by the fifth working day.",
        source: "src-invoicing-lead",
      },
    ],
  },
  // Purchasing
  {
    id: "work-carrier-invoices",
    name: "Matching carrier invoices to loads",
    team: "purchasing",
    said: [
      {
        kind: "timeSink",
        pain: "high",
        text: "Each carrier invoice is matched to its loads by hand, in Ledgerly beside a Routeboard export.",
        tools: ["tool-ledgerly", "tool-routeboard"],
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "A carrier's invoice names its own trip numbers, never the load number in Routeboard.",
        tools: ["tool-routeboard"],
      },
      {
        kind: "wish",
        text: "Buyers want a carrier's invoice laid beside the loads it is about.",
      },
    ],
  },
  {
    id: "work-carrier-onboarding",
    name: "Taking on a new carrier",
    team: "purchasing",
    said: [
      {
        kind: "rule",
        text: "A new carrier is paid only after its insurance and licence are on file.",
        source: "src-doc-carrier-checklist",
      },
      {
        kind: "tool",
        text: "Carriers upload their papers on the carrier portal; a buyer checks the dates by eye.",
        tools: ["tool-carrier-portal"],
      },
    ],
  },
  {
    id: "work-rate-agreements",
    name: "Agreeing carrier rates",
    team: "purchasing",
    said: [
      {
        kind: "handover",
        pain: "medium",
        text: "A newly agreed carrier rate goes to Pricing by email, in the carrier's own layout.",
        teams: ["pricing"],
        tools: ["tool-rate-sheet"],
      },
      {
        kind: "goal",
        text: "A planner's question about a carrier's rate is answered within the hour.",
        teams: ["planning"],
      },
    ],
  },
  // People and culture
  {
    id: "work-new-hires",
    name: "Getting a new hire ready",
    team: "people",
    said: [
      {
        kind: "handover",
        pain: "medium",
        text: "A new hire's accounts are asked of IT by email, a week before the first day.",
        teams: ["it"],
        tools: ["tool-m365", "tool-linear"],
        source: "src-people-lead",
      },
      {
        kind: "blocker",
        pain: "medium",
        text: "About one new hire in three starts without a Routeboard or Dockline account.",
        teams: ["it"],
        tools: ["tool-routeboard", "tool-dockline"],
      },
      {
        kind: "tool",
        text: "The first-week plan for a new hire is a Notion page per team.",
        tools: ["tool-notion"],
      },
    ],
  },
  {
    id: "work-leave",
    name: "Approving leave",
    team: "people",
    said: [
      {
        kind: "tool",
        text: "Leave is asked and approved in Peoplebase.",
        tools: ["tool-peoplebase"],
      },
      {
        kind: "rule",
        text: "Leave in the four weeks before Christmas needs the team's lead and the operations director.",
        source: "src-people-lead",
      },
    ],
  },
  {
    id: "work-hiring",
    name: "Hiring warehouse operators",
    team: "people",
    said: [
      {
        kind: "timeSink",
        pain: "medium",
        text: "Hiring a warehouse operator takes about six weeks from the opening to the first day.",
        teams: ["warehouse"],
        source: "src-people-lead",
      },
      {
        kind: "wish",
        text: "People and culture wants shift leads to see applicants without a forwarded email.",
        teams: ["warehouse"],
      },
    ],
  },
];

type GapRecord = Extract<BrainRecordInput, { type: "gap" }>;

/**
 * What isn't known yet, each with the role that can answer it. What
 * becomes of each (asked, answered, closed) is `gapFates`.
 */
const gaps: Omit<GapRecord, "type">[] = [
  {
    id: "gap-orders-by-edi",
    question:
      "How many more shippers could send their orders through the EDI gateway?",
    owner: "Head of planning",
    sourceId: "src-import-orders",
    about: ["work-order-entry", "tool-edi"],
  },
  {
    id: "gap-declarations-corrected",
    question: "How many declarations a week are corrected after filing?",
    owner: "Head of customs",
    sourceId: "src-customs-floor",
    about: ["work-import-declaration"],
  },
  {
    id: "gap-value-threshold",
    question: "Above which value does a declaration need a sign-off?",
    owner: "Head of customs",
    sourceId: "src-doc-customs-handbook",
    about: ["work-import-declaration", "tool-tariffdesk"],
  },
  {
    id: "gap-late-list-changes",
    question:
      "How often does the load list change after four in the afternoon?",
    owner: "Planner",
    sourceId: "src-warehouse-floor",
    about: ["work-outbound", "work-load-planning"],
  },
  {
    id: "gap-carrier-pods",
    question: "Which carriers send their proofs of delivery by post?",
    owner: "Purchasing lead",
    sourceId: "src-warehouse-floor",
    about: ["work-proof-of-delivery"],
  },
  {
    id: "gap-it-accounts",
    question: "How long does IT need to make a new hire's accounts?",
    owner: "IT manager",
    sourceId: "src-people-lead",
    about: ["work-new-hires", "tool-linear"],
  },
  {
    id: "gap-truck-positions",
    question: "Can Routeboard show customer service where a truck is?",
    owner: "IT manager",
    sourceId: "src-service-floor",
    about: ["work-status-questions", "tool-routeboard"],
  },
  {
    id: "gap-night-shift-size",
    question: "Who leads the night shift, and how many work in it?",
    owner: "Warehouse manager",
    sourceId: "src-warehouse-floor",
    about: [nightShiftId],
  },
  {
    id: "gap-draftmate-approved",
    question: "Is Draftmate approved for emails that name a shipper?",
    owner: "IT manager",
    sourceId: "src-service-floor",
    about: ["tool-draftmate"],
  },
  {
    id: "gap-fuel-surcharge",
    question: "Who tells Pricing when a carrier's fuel surcharge changes?",
    owner: "Buyer",
    sourceId: "src-pricing-floor",
    about: ["work-rate-sheet-upkeep", "tool-rate-sheet"],
  },
  {
    id: "gap-credit-note-share",
    question: "What share of credit notes corrects a surcharge?",
    owner: "Finance manager",
    sourceId: "src-chat-credit-notes",
    about: ["work-credit-notes", "work-surcharges"],
  },
  {
    id: "gap-rail-operators",
    question: "How many rail and short-sea operators does planning book with?",
    owner: "Planner",
    sourceId: "src-planning-floor",
    about: ["work-rail-bookings"],
  },
  {
    id: "gap-pallet-balance",
    question: "Does any carrier dispute its pallet balance?",
    owner: "Shift lead",
    sourceId: "src-warehouse-lead",
    about: ["work-pallet-exchange"],
  },
];

/** What becomes of a gap after it is added, as the people who do it would. */
export type GapFate =
  | { gap: string; does: "ask" }
  | { gap: string; does: "answer"; by: string; answer: string }
  | { gap: string; does: "close" }
  | { gap: string; does: "redact"; by: string; answer: string };

/**
 * Asked: of a role someone who signs in holds. Answered: by whoever holds
 * the role, in their own words (`by` is their job on the staff list).
 * Closed: by an admin, without an answer. Redacted: answered, then the
 * answer taken away by an admin. The rest stay open and unasked.
 */
export const gapFates: GapFate[] = [
  { gap: "gap-declarations-corrected", does: "ask" },
  { gap: "gap-orders-by-edi", does: "ask" },
  {
    gap: "gap-value-threshold",
    does: "answer",
    by: "Head of customs",
    answer:
      "Anything above 50,000 euros of goods value comes to me before it is filed. Below that the declarant files alone.",
  },
  {
    gap: "gap-late-list-changes",
    does: "answer",
    by: "Planner",
    answer:
      "Two or three days a week, mostly for one or two loads when a shipper adds an order late.",
  },
  {
    gap: "gap-rail-operators",
    does: "answer",
    by: "Planner",
    answer: "Five: three rail operators and two short-sea lines.",
  },
  { gap: "gap-pallet-balance", does: "close" },
  {
    gap: "gap-credit-note-share",
    does: "redact",
    by: "Planner",
    answer: "I only know this from one shipper, so better ask finance.",
  },
];

/**
 * The jobs whose first holder on the staff list signs in: those who answer
 * a question, and those a question is asked of, as core asks only someone
 * who can sign in.
 */
export const signingIn: string[] = [
  ...new Set(
    gapFates.flatMap((fate) => {
      if (fate.does === "answer" || fate.does === "redact") {
        return [fate.by];
      }
      const asked = gaps.find(({ id }) => id === fate.gap)?.owner;
      return fate.does === "ask" && asked !== undefined ? [asked] : [];
    })
  ),
];

/** The board's goals, as the kickoff set them, and how two were worded again in the board's review. */
const goals: {
  id: string;
  title: string;
  howWeNotice: string;
  /** A later wording, from the board's review. */
  adjusted?: { title: string; howWeNotice: string };
}[] = [
  {
    id: "goal-same-day-answers",
    title: "Every shipper gets an answer the same day",
    howWeNotice:
      "No question in the shared mailbox is older than one working day.",
  },
  {
    id: "goal-volume-same-teams",
    title: "A fifth more freight with the same teams",
    howWeNotice: "Orders per planner and declarations per declarant go up.",
    adjusted: {
      title: "A fifth more freight without more planners or declarants",
      howWeNotice:
        "Orders per planner and declarations per declarant are a fifth higher than this year's.",
    },
  },
  {
    id: "goal-invoice-in-three-days",
    title: "Invoice within three days of delivery",
    howWeNotice: "The days between delivery and invoice, per week.",
  },
  {
    id: "goal-no-retyping",
    title: "Nobody types an order over from an email",
    howWeNotice: "The share of orders that reach Routeboard without typing.",
    adjusted: {
      title: "Nobody retypes what another system already knows",
      howWeNotice:
        "The share of orders, declarations and invoices made without typing anything over.",
    },
  },
  {
    id: "goal-first-day-ready",
    title: "Every new hire can work on day one",
    howWeNotice: "Accounts and equipment are there on the first morning.",
  },
  {
    id: "goal-documents-complete",
    title: "Customs documents complete before the truck leaves",
    howWeNotice: "The share of declarations filed before loading.",
  },
];

/**
 * The workflows the admin started building in chat, each still a draft,
 * and the goals each serves: what a goal's "workflows serve it" counts.
 * Five of the six goals are served, by one workflow or two; nobody built
 * one for new hires yet.
 */
export const servingWorkflows: {
  /** Its name in the organization: lowercase letters, digits and dashes. */
  name: string;
  /** The name people see. */
  title: string;
  /** The goals it serves, by id. */
  goals: string[];
  /** How long ago it was linked, in days. */
  linkedDaysAgo: number;
}[] = [
  {
    name: "order-intake",
    title: "Read transport orders from email into Routeboard",
    goals: ["goal-no-retyping", "goal-volume-same-teams"],
    linkedDaysAgo: 9,
  },
  {
    name: "shipment-status-replies",
    title: "Answer where a shipment is",
    goals: ["goal-same-day-answers"],
    linkedDaysAgo: 8,
  },
  {
    name: "invoice-on-delivery",
    title: "Invoice a shipment once its proof of delivery is in",
    goals: ["goal-invoice-in-three-days"],
    linkedDaysAgo: 6,
  },
  {
    name: "carrier-invoice-matching",
    title: "Match carrier invoices to their loads",
    goals: ["goal-invoice-in-three-days", "goal-no-retyping"],
    linkedDaysAgo: 5,
  },
  {
    name: "declaration-documents-check",
    title: "Check a declaration's documents before loading",
    goals: ["goal-documents-complete"],
    linkedDaysAgo: 3,
  },
];

/**
 * Each serving workflow linked to the goals it serves, once the admin
 * created it: `workflow` gives core's id for a workflow's name.
 */
export const goalLinks = ({
  workflow,
  day,
}: {
  workflow: (name: string) => string;
  day: Placing["day"];
}): BrainRecordInput[] =>
  servingWorkflows.flatMap(({ name, goals: served, linkedDaysAgo }) =>
    served.map((goalId): BrainRecordInput => ({
      type: "goalLink",
      id: `link-${name}-${goalId.replace(/^goal-/u, "")}`,
      goalId,
      workflow: workflow(name),
      linked: true,
      date: day(linkedDaysAgo),
    }))
  );

/** The statement's id: its piece of work and its place in what was said about it. */
const statementId = (work: string, index: number): string =>
  `st-${work.replace(/^work-/u, "")}-${index + 1}`;

/**
 * Every record, in an order in which each names only what comes before
 * it: sources, the team no staff list names, tools, pieces of work, what
 * was said, sizes and stakeholders, gaps, then the goals and their later
 * wordings.
 */
export const brainRecords = ({ team, day }: Placing): BrainRecordInput[] => [
  ...sources.map(({ daysAgo, teams, ...source }): BrainRecordInput => ({
    type: "source",
    ...source,
    date: day(daysAgo),
    teamIds: (teams ?? []).map(team),
  })),
  {
    type: "team",
    id: nightShiftId,
    name: "Night shift",
    sourceId: "src-warehouse-floor",
  },
  ...tools.map(({ teams, source, ...tool }): BrainRecordInput => ({
    type: "tool",
    ...tool,
    teamIds: teams.map(team),
    sourceId: source,
  })),
  ...works.map(({ id, name }): BrainRecordInput => ({
    type: "candidate",
    id,
    name,
  })),
  ...works.flatMap((work) =>
    work.said.map((said, index): BrainRecordInput => ({
      type: "statement",
      id: statementId(work.id, index),
      kind: said.kind,
      text: said.text,
      sourceId: said.source ?? `src-${work.team}-floor`,
      // The work's own team first: the map files a piece of work with
      // the first team that told of it.
      teamIds: [work.team, ...(said.teams ?? [])].map(team),
      toolIds: said.tools ?? [],
      candidateId: work.id,
      ...(said.pain === undefined ? {} : { pain: said.pain }),
      ...(said.follows === undefined
        ? {}
        : { followsUp: statementId(work.id, said.follows) }),
    }))
  ),
  // Other sizes and stakeholders beside the staff list's, each a dated
  // value of its own: the newest counts, the rest are the team's history.
  {
    type: "teamCount",
    id: "count-warehouse-hr",
    teamId: team("warehouse"),
    sourceId: "src-import-hr",
    date: day(10),
    people: 14,
    roles: [
      { name: "Warehouse manager", people: 1 },
      { name: "Shift lead", people: 3 },
      { name: "Warehouse operator", people: 10 },
    ],
  },
  {
    type: "teamCount",
    id: "count-night-shift",
    teamId: nightShiftId,
    sourceId: "src-import-hr",
    date: day(10),
    people: 6,
  },
  {
    type: "stakeholder",
    id: "stakeholder-night-shift",
    teamId: nightShiftId,
    sourceId: "src-warehouse-lead",
    date: day(21),
    role: "Shift lead",
  },
  {
    type: "stakeholder",
    id: "stakeholder-purchasing-acting",
    teamId: team("purchasing"),
    sourceId: "src-import-hr",
    date: day(10),
    role: "Senior buyer",
  },
  ...gaps.map((gap): BrainRecordInput => ({ type: "gap", ...gap })),
  ...goals.map(({ id, title, howWeNotice }): BrainRecordInput => ({
    type: "goal",
    id,
    title,
    howWeNotice,
    sourceId: "src-kickoff",
    date: day(45),
  })),
  ...goals.flatMap(({ id, adjusted }): BrainRecordInput[] =>
    adjusted === undefined
      ? []
      : [
          {
            type: "goalVersion",
            id: `${id}-v2`,
            goalId: id,
            ...adjusted,
            sourceId: "src-board-review",
            date: day(12),
          },
        ]
  ),
];

/** `records` in calls of as many as `brain.addRecords` takes at once, their order kept. */
export const inCalls = (records: BrainRecordInput[]): BrainRecordInput[][] => {
  const calls: BrainRecordInput[][] = [];
  for (let index = 0; index < records.length; index += brainRecordsMaxPerCall) {
    calls.push(records.slice(index, index + brainRecordsMaxPerCall));
  }
  return calls;
};
