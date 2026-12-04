import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { LabPhase } from "./flow-layouts.ts";
import { say } from "./sample-words.ts";
import { samplePhases, sampleSettings, sampleTasksInOrder } from "./sample.ts";

// The layout lab's samples (concept/workflow-canvas only): the same
// layouts judged on four shapes: a tiny one of one step and no phases,
// Client onboarding (concept E's own, in phases), a big one built round
// an agent, and a long one of 22 steps with two decisions, a repeat and
// a wait, in four phases.

const task = (
  id: string,
  kind: string,
  label: string,
  scopes: DiagramScope[] = []
): DiagramTask => ({
  id,
  pointer: `/lab/${id}`,
  kind,
  label,
  detail: null,
  guarded: false,
  next: { kind: "continue" },
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, next: null, tasks });

/**
 * Words a sample says: a name as it is written (a team, an app), or a
 * phrase in the page's language, read with `i18n._` when drawn.
 */
export type Words = string | MessageDescriptor;

/** Its words in the page's language. */
export const wordsOf = (words: Words): string =>
  typeof words === "string" ? words : i18n._(words);

/** What a card shows besides its title, at a glance: the app it works in, who decides, how long it waits. */
export interface StepDetail {
  app?: {
    name: string;
    brand: "microsoft" | "hubspot" | "google" | "shopify" | "trustpilot" | null;
  };
  /** The app has no account connected: the step cannot run. */
  missing?: boolean;
  who?: Words;
  /** The one named person who approves, when it is a person and not a role: their face on the card. */
  person?: string;
  waits?: Words;
  over?: Words;
  /** The apps an agent may use. */
  uses?: string[];
}

/**
 * What an agent step is set to beyond its instructions, as its panel
 * shows it: what it is given to read, the shape of its answer, the
 * model, and how its last runs went.
 */
export interface AgentSpec {
  reads: { from: string; what: string }[];
  answers: { name: string; what: string }[];
  uses: { app: string; what: string }[];
  model: string;
  runs: {
    /** How many minutes ago it began. */
    ago: number;
    state: "reached" | "failed" | "waiting";
    what: string;
  }[];
}

export interface LabSample {
  id: string;
  name: string;
  starts: string;
  /** Where what starts it comes from: a mailbox, an app. Its card's quiet line. */
  startsIn?: string;
  tasks: DiagramTask[];
  phases: LabPhase[];
  details: Readonly<Record<string, StepDetail>>;
  /**
   * What each step is set to beyond its title, as its panel shows it: a
   * condition in words, an AI step's instructions, who approves. A real
   * workflow reads these from its definition.
   */
  settings: Readonly<Record<string, Record<string, string>>>;
  /** Each agent step's own settings, by its id. */
  agents?: Readonly<Record<string, AgentSpec>>;
  /** Each condition's rule in plain words, by its id. */
  rules?: Readonly<Record<string, SampleRule>>;
  /** What a rule can read in this workflow. */
  fields?: readonly string[];
}

/** How a condition's rule compares its field. */
export type RuleOp =
  | "found"
  | "notFound"
  | "is"
  | "over"
  | "under"
  | "contains"
  | "yes";

/** A condition's rule in plain words: a field, how it compares, and a value where it takes one. */
export interface SampleRule {
  field: string;
  op: RuleOp;
  value?: string;
}

const outlook = { name: "Outlook", brand: "microsoft" } as const;
const teams = { name: "Teams", brand: "microsoft" } as const;
const hubspot = { name: "HubSpot", brand: "hubspot" } as const;
const exact = { name: "Exact", brand: null } as const;

/** Nothing yet: a workflow just made, to show the canvas's empty state. */
const empty: LabSample = {
  id: "empty",
  name: "New workflow",
  starts: "",
  tasks: [],
  phases: [],
  details: {},
  settings: {},
};

/** The least a workflow is: what starts it and one step. */
const tiny: LabSample = {
  id: "tiny",
  name: "Thank new leads",
  starts: "When the contact form is sent",
  tasks: [task("thank", "call", "Send them a thank-you email")],
  phases: [],
  details: { thank: { app: outlook } },
  settings: { thank: { app: "Outlook", action: "Send an email" } },
};

const long: LabSample = {
  id: "long",
  name: "Supplier invoices",
  starts: "When an invoice arrives",
  startsIn: "facturen@noordkade.nl",
  tasks: [
    task("read", "call", "Read the invoice in the email"),
    task("fields", "generate", "Pull out the supplier, amounts and VAT"),
    task("supplier", "call", "Look the supplier up in Exact"),
    task("known", "if", "The supplier is known", [
      scope("then", [
        task("po", "call", "Find the purchase order"),
        task("compare", "generate", "Compare the invoice with the order"),
      ]),
      scope("else", [
        task("ask", "decide", "Ask Purchasing to add the supplier"),
        task("create", "call", "Create the supplier in Exact"),
      ]),
    ]),
    task("vat", "call", "Check the VAT number"),
    task("lines", "forEach", "Go through each invoice line", [
      scope("each", [
        task("code", "generate", "Code the line to a ledger account"),
        task("budget", "generate", "Flag it if it is over budget"),
      ]),
    ]),
    task("total", "generate", "Add up the invoice"),
    task("large", "if", "The total is over €10,000", [
      scope("then", [task("cfo", "decide", "Ask the CFO to approve")]),
      scope("else", [
        task("owner", "decide", "Ask the budget owner to approve"),
      ]),
    ]),
    task("wait", "waitForEvent", "Wait up to 3 days for the approval"),
    task("book", "call", "Book the invoice in Exact"),
    task("pay", "call", "Schedule the payment"),
    task("archive", "call", "Archive the invoice in SharePoint"),
    task("thank", "call", "Tell the supplier it is booked"),
    task("forecast", "call", "Update the cash forecast"),
    task("post", "call", "Post a summary in Teams"),
  ],
  phases: [
    { id: "intake", title: "Intake", steps: ["read", "fields", "supplier"] },
    { id: "checks", title: "Checks", steps: ["known", "vat", "lines"] },
    { id: "approval", title: "Approval", steps: ["total", "large", "wait"] },
    {
      id: "booking",
      title: "Booking",
      steps: ["book", "pay", "archive", "thank", "forecast", "post"],
    },
  ],
  details: {
    read: { app: outlook },
    supplier: { app: exact },
    po: { app: exact },
    ask: { who: msg`Purchasing` },
    create: { app: exact },
    vat: { app: { name: "VIES", brand: null }, missing: true },
    lines: { over: msg`each invoice line` },
    cfo: { who: msg`the CFO` },
    owner: { who: msg`the budget owner` },
    wait: { waits: msg`3 days` },
    book: { app: exact },
    pay: { app: exact },
    archive: { app: { name: "SharePoint", brand: "microsoft" } },
    thank: { app: outlook },
    forecast: { app: exact },
    post: { app: teams },
  },
  rules: {
    known: { field: "Supplier in Exact", op: "found" },
    large: {
      field: "Invoice total, VAT included",
      op: "over",
      value: "€10,000",
    },
  },
  fields: [
    "Supplier in Exact",
    "Invoice total, VAT included",
    "VAT number",
    "Purchase order",
  ],
  settings: {
    read: { app: "Outlook", action: "Read an email" },
    fields: {
      instructions:
        "Read the invoice and pull out the supplier's name and VAT number, the invoice number, the amounts per line and the VAT.",
    },
    supplier: { app: "Exact", action: "Find a supplier" },
    known: {
      condition:
        "Exact found a supplier with the invoice's VAT number, or else its name and address",
    },
    po: { app: "Exact", action: "Find a purchase order" },
    compare: {
      instructions:
        "Check that each line matches the order in amount and price. Name every difference.",
    },
    ask: {
      who: "Purchasing",
      question: "Shall we add this supplier to Exact?",
    },
    create: { app: "Exact", action: "Create a supplier" },
    vat: { app: "VIES", action: "Check a VAT number" },
    lines: { items: "Each line on the invoice" },
    code: {
      instructions:
        "Choose the ledger account for the line from what was bought and the supplier's usual accounts.",
    },
    budget: {
      instructions:
        "Flag the line when it takes its cost centre over this month's budget.",
    },
    total: {
      instructions:
        "Add up the lines and the VAT, and check the invoice's own total.",
    },
    large: {
      condition: "The invoice's total, VAT included, is more than €10,000",
    },
    cfo: { who: "the CFO", question: "Do you approve this invoice?" },
    owner: {
      who: "the budget owner",
      question: "Do you approve this invoice?",
    },
    wait: { event: "The invoice is approved", timeout: "3 days" },
    book: { app: "Exact", action: "Book a purchase invoice" },
    pay: { app: "Exact", action: "Schedule a payment" },
    archive: { app: "SharePoint", action: "Save a file" },
    thank: { app: "Outlook", action: "Send an email" },
    forecast: { app: "Exact", action: "Update the cash forecast" },
    post: { app: "Teams", action: "Post a message" },
  },
};

/**
 * The stress test, as Grasp's chat would build it from "handle each new
 * order from the web shop": 25 steps, a condition inside a condition's
 * branch, a repeat with a condition inside it, a wait, an approval and
 * two agents, in four phases.
 */
const complex: LabSample = {
  id: "complex",
  name: "Web shop orders",
  starts: "When an order comes in from the web shop",
  startsIn: "Shopify",
  tasks: [
    task("read", "call", "Read the order"),
    task("customer", "call", "Find the customer in HubSpot"),
    task("check", "agent", "Check the order for anything odd"),
    task("business", "if", "It is a business customer", [
      scope("then", [
        task("credit", "call", "Look up their credit limit"),
        task("limit", "if", "The order is within the limit", [
          scope("then", [task("approveAuto", "call", "Mark it approved")]),
          scope("else", [
            task(
              "approveFinance",
              "decide",
              "Ask Finance to approve the order"
            ),
          ]),
        ]),
      ]),
      scope("else", [task("pay", "call", "Take the payment")]),
    ]),
    task("lines", "forEach", "Go through each order line", [
      scope("each", [
        task("stock", "call", "Check the stock"),
        task("inStock", "if", "It is in stock", [
          scope("then", [task("reserve", "call", "Reserve the item")]),
          scope("else", [
            task("backorder", "call", "Order it from the supplier"),
          ]),
        ]),
      ]),
    ]),
    task("pick", "call", "Make the pick list"),
    task("label", "call", "Book the shipping label"),
    task("shipped", "waitForEvent", "Wait up to 2 days for the parcel to ship"),
    task("invoice", "call", "Send the invoice"),
    task("book", "call", "Book the sale in Exact"),
    task("mail", "agent", "Write the customer a personal thank-you"),
    task("send", "call", "Send the thank-you email"),
    task("review", "call", "Ask for a review in a week"),
    task("report", "call", "Add the order to the weekly report"),
  ],
  phases: [
    { id: "check", title: "Check", steps: ["read", "customer", "check"] },
    { id: "pay", title: "Payment", steps: ["business"] },
    {
      id: "ship",
      title: "Shipping",
      steps: ["lines", "pick", "label", "shipped"],
    },
    {
      id: "close",
      title: "Wrap-up",
      steps: ["invoice", "book", "mail", "send", "review", "report"],
    },
  ],
  details: {
    read: { app: { name: "Shopify", brand: "shopify" } },
    customer: { app: hubspot },
    check: { uses: ["HubSpot"] },
    credit: { app: exact },
    approveFinance: { who: msg`Finance` },
    pay: { app: { name: "Mollie", brand: null }, missing: true },
    lines: { over: msg`each order line` },
    stock: { app: exact },
    reserve: { app: exact },
    backorder: { app: exact },
    pick: { app: exact },
    label: { app: { name: "Sendcloud", brand: null } },
    shipped: { waits: msg`2 days` },
    invoice: { app: exact },
    book: { app: exact },
    mail: { uses: ["HubSpot", "Outlook"] },
    send: { app: outlook },
    review: { app: { name: "Trustpilot", brand: "trustpilot" } },
    report: { app: { name: "SharePoint", brand: "microsoft" } },
  },
  settings: {},
};

/**
 * A big one built round an agent: a support inbox where Grasp reads each
 * email, sorts it, answers what it can and hands the rest on, in four
 * phases of 26 steps, with two conditions, a repeat, an approval and a wait.
 */
const bigEmailAgent: LabSample = {
  id: "big-email-agent",
  name: "Support inbox",
  starts: "When an email arrives",
  startsIn: "support@noordkade.nl",
  tasks: [
    task("read", "call", "Read the email and its thread"),
    task("customer", "call", "Find the customer in HubSpot"),
    task("history", "call", "Look up their open tickets"),
    task("attachments", "forEach", "Go through each attachment", [
      scope("each", [
        task("scan", "generate", "Read what the attachment says"),
      ]),
    ]),
    task("sort", "agent", "Sort the email and say what they need"),
    task("urgent", "if", "It is urgent", [
      scope("then", [
        task("page", "call", "Tell the person on duty in Teams"),
        task("ticketUrgent", "call", "Open an urgent ticket"),
      ]),
      scope("else", [task("ticket", "call", "Open a ticket")]),
    ]),
    task("search", "generate", "Search the help centre for an answer"),
    task("draft", "agent", "Answer the customer"),
    task("check", "generate", "Check the reply against our tone of voice"),
    task("confident", "if", "The answer is certain", [
      scope("then", [task("send", "call", "Send the reply")]),
      scope("else", [
        task("review", "decide", "Ask support to review the reply"),
        task("sendReviewed", "call", "Send the reviewed reply"),
      ]),
    ]),
    task("log", "call", "Log the reply on the ticket"),
    task("wait", "waitForEvent", "Wait up to 2 days for their answer"),
    task("followUp", "generate", "Write a follow-up if they did not answer"),
    task("close", "call", "Close the ticket"),
    task("survey", "call", "Send a short survey"),
    task("learn", "generate", "Add what was learned to the help centre"),
    task("summary", "generate", "Write the day's summary"),
    task("post", "call", "Post the summary in Teams"),
  ],
  phases: [
    {
      id: "read",
      title: "Read",
      steps: ["read", "customer", "history", "attachments"],
    },
    { id: "sort", title: "Sort", steps: ["sort", "urgent"] },
    {
      id: "answer",
      title: "Answer",
      steps: ["search", "draft", "check", "confident", "log"],
    },
    {
      id: "follow",
      title: "Follow up",
      steps: [
        "wait",
        "followUp",
        "close",
        "survey",
        "learn",
        "summary",
        "post",
      ],
    },
  ],
  details: {
    read: { app: outlook },
    customer: { app: hubspot },
    history: { app: hubspot },
    attachments: { over: msg`each attachment` },
    page: { app: teams },
    ticketUrgent: { app: hubspot },
    ticket: { app: hubspot },
    review: { who: "Support" },
    sort: { uses: ["HubSpot"] },
    draft: { uses: ["HubSpot", "Outlook"] },
    send: { app: outlook },
    sendReviewed: { app: outlook },
    log: { app: hubspot },
    wait: { waits: msg`2 days` },
    close: { app: hubspot },
    survey: { app: { name: "Typeform", brand: null }, missing: true },
    post: { app: teams },
  },
  settings: {
    read: { app: "Outlook", action: "Read an email" },
    customer: { app: "HubSpot", action: "Find a contact" },
    history: { app: "HubSpot", action: "List tickets" },
    attachments: { items: "Each attachment in the email" },
    scan: {
      instructions: "Read the attachment and say in a few lines what it holds.",
    },
    sort: {
      instructions:
        "Read the email and the customer's history. Say whether it asks a question, makes a complaint or places an order, whether it is urgent, and what they need, in one sentence.",
    },
    urgent: {
      condition:
        "The customer cannot work, or the email says it is urgent and it is",
    },
    page: { app: "Teams", action: "Post a message" },
    ticketUrgent: { app: "HubSpot", action: "Create a ticket" },
    ticket: { app: "HubSpot", action: "Create a ticket" },
    search: {
      instructions: "Find the help centre articles that answer the email.",
    },
    draft: {
      instructions:
        "Answer in the customer's language, only from the articles found. Keep it short, name the next step, and say which articles you used.",
    },
    check: {
      instructions:
        "Check the reply follows our tone of voice and fix it if not.",
    },
    confident: {
      condition: "Every claim in the reply comes from an article found",
    },
    send: { app: "Outlook", action: "Reply to an email" },
    review: { who: "Support", question: "Can this reply go out?" },
    sendReviewed: { app: "Outlook", action: "Reply to an email" },
    log: { app: "HubSpot", action: "Add a note" },
    wait: { event: "The customer answers", timeout: "2 days" },
    followUp: {
      instructions:
        "Ask kindly whether the answer helped. One short paragraph.",
    },
    close: { app: "HubSpot", action: "Close a ticket" },
    survey: { app: "Typeform", action: "Send a survey" },
    learn: {
      instructions:
        "Where the answer was new, add it to the help centre as a draft article.",
    },
    summary: {
      instructions:
        "Summarise the day's emails: how many, what about, what is open.",
    },
    post: { app: "Teams", action: "Post a message" },
  },
  rules: {
    urgent: { field: "Urgent", op: "yes" },
    confident: { field: "Every claim has a source", op: "yes" },
  },
  fields: [
    "Urgent",
    "Every claim has a source",
    "Kind of email",
    "Customer in HubSpot",
  ],
  agents: {
    sort: {
      reads: [
        { from: "Outlook", what: "The email and its thread" },
        { from: "HubSpot", what: "The customer and their open tickets" },
        { from: "Brain", what: "How we sort support email" },
      ],
      answers: [
        { name: "Kind", what: "Question, complaint or order" },
        { name: "Urgent", what: "Yes or no, and why" },
        { name: "Need", what: "What they need, in one sentence" },
      ],
      uses: [{ app: "HubSpot", what: "Find a contact, list tickets" }],
      model: "Mistral Large",
      runs: [
        {
          ago: 46,
          state: "reached",
          what: "Question, not urgent",
        },
        { ago: 75, state: "reached", what: "Complaint, urgent" },
        {
          ago: 1010,
          state: "failed",
          what: "The email was empty",
        },
      ],
    },
    draft: {
      reads: [
        { from: "Outlook", what: "The email and its thread" },
        { from: "Help centre", what: "The articles the search found" },
        { from: "Brain", what: "Our tone of voice" },
      ],
      answers: [
        { name: "Reply", what: "The reply, in the customer's language" },
        { name: "Sources", what: "The articles it rests on" },
        { name: "Certain", what: "Whether every claim has a source" },
      ],
      uses: [
        { app: "HubSpot", what: "Read the customer's tickets" },
        { app: "Outlook", what: "Read earlier replies" },
      ],
      model: "Mistral Large",
      runs: [
        {
          ago: 46,
          state: "reached",
          what: "Answered from 2 articles",
        },
        {
          ago: 12,
          state: "waiting",
          what: "Waiting for Support's review",
        },
        {
          ago: 1045,
          state: "reached",
          what: "Answered from 1 article",
        },
      ],
    },
  },
};

const onboarding: LabSample = {
  id: "onboarding",
  name: "Client onboarding",
  starts: "When an email arrives at aanvragen@",
  tasks: sampleTasksInOrder,
  phases: samplePhases,
  details: {
    read: { app: outlook },
    register: { app: { name: "KvK register", brand: null }, missing: true },
    open: { app: hubspot },
    eachDocument: { over: msg`each attachment` },
    approve: { who: msg`Finance` },
    contract: { waits: msg`5 days` },
    welcome: { app: outlook },
    kickoff: { app: outlook },
  },
  settings: sampleSettings,
  rules: { hasClient: { field: "Client named in the email", op: "found" } },
  fields: ["Client named in the email", "KvK number", "Risk score"],
};

/** The lab's samples, smallest first: `?s=tiny`, `onboarding`, `big-email-agent`, `long`. */
export const labSamples: readonly LabSample[] = [
  empty,
  tiny,
  onboarding,
  bigEmailAgent,
  long,
  complex,
];

/** A step in the page's language, its branches' steps too. */
const saidTask = (each: DiagramTask): DiagramTask => ({
  ...each,
  label: each.label === null ? null : say(each.label),
  scopes: each.scopes.map((inner) => ({
    ...inner,
    tasks: inner.tasks.map(saidTask),
  })),
});

/** Every value of a record in the page's language. */
const saidValues = (
  values: Readonly<Record<string, string>>
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, say(value)])
  );

/** An agent's settings in the page's language. */
const saidAgent = (agent: AgentSpec): AgentSpec => ({
  ...agent,
  reads: agent.reads.map((each) => ({
    from: say(each.from),
    what: say(each.what),
  })),
  answers: agent.answers.map((each) => ({
    name: say(each.name),
    what: say(each.what),
  })),
  uses: agent.uses.map((each) => ({ app: each.app, what: say(each.what) })),
  runs: agent.runs.map((each) => ({ ...each, what: say(each.what) })),
});

/** A sample in the page's language, built when a page shows it. */
const said = (sample: LabSample): LabSample => ({
  ...sample,
  name: say(sample.name),
  starts: say(sample.starts),
  tasks: sample.tasks.map(saidTask),
  phases: sample.phases.map((phase) => ({
    ...phase,
    title: say(phase.title),
  })),
  settings: Object.fromEntries(
    Object.entries(sample.settings).map(([id, values]) => [
      id,
      saidValues(values),
    ])
  ),
  ...(sample.rules === undefined
    ? {}
    : {
        rules: Object.fromEntries(
          Object.entries(sample.rules).map(([id, rule]) => [
            id,
            {
              ...rule,
              field: say(rule.field),
              ...(rule.value === undefined ? {} : { value: say(rule.value) }),
            },
          ])
        ),
      }),
  ...(sample.fields === undefined ? {} : { fields: sample.fields.map(say) }),
  ...(sample.agents === undefined
    ? {}
    : {
        agents: Object.fromEntries(
          Object.entries(sample.agents).map(([id, agent]) => [
            id,
            saidAgent(agent),
          ])
        ),
      }),
});

/** A sample by its id, in the page's language; Client onboarding for any other. */
export const labSampleOf = (id: string | undefined): LabSample =>
  said(labSamples.find((sample) => sample.id === id) ?? onboarding);

/** A sample's name in the page's language. */
export const sampleNameOf = (sample: LabSample): string => say(sample.name);
