import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";

import type { LabPhase } from "./flow-layouts.ts";
import { samplePhases, sampleSettings, sampleTasksInOrder } from "./sample.ts";

// The layout lab's samples (concept/workflow-canvas only): the same
// layouts judged on three shapes. Client onboarding (concept E's own, in
// phases), a short one of four steps in a row and no phases, and a long
// one of 22 steps with two decisions, a repeat and a wait, in four
// phases.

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

/** What a card shows besides its title, at a glance: the app it works in, who decides, how long it waits. */
export interface StepDetail {
  app?: { name: string; brand: "microsoft" | "hubspot" | "google" | null };
  /** The app has no account connected: the step cannot run. */
  missing?: boolean;
  who?: string;
  waits?: string;
  over?: string;
}

export interface LabSample {
  id: string;
  name: string;
  starts: string;
  tasks: DiagramTask[];
  phases: LabPhase[];
  details: Readonly<Record<string, StepDetail>>;
  /**
   * What each step is set to beyond its title, as its panel shows it: a
   * condition in words, an AI step's instructions, who approves. A real
   * workflow reads these from its definition.
   */
  settings: Readonly<Record<string, Record<string, string>>>;
}

const outlook = { name: "Outlook", brand: "microsoft" } as const;
const teams = { name: "Teams", brand: "microsoft" } as const;
const hubspot = { name: "HubSpot", brand: "hubspot" } as const;
const exact = { name: "Exact", brand: null } as const;

const short: LabSample = {
  id: "short",
  name: "New lead",
  starts: "When the contact form is sent",
  tasks: [
    task("read", "call", "Read what they wrote in the form"),
    task("contact", "call", "Add them as a contact in HubSpot"),
    task("confirm", "call", "Send them a thank-you email"),
    task("tell", "call", "Tell sales in Teams"),
  ],
  phases: [],
  details: {
    read: { app: outlook },
    contact: { app: hubspot },
    confirm: { app: outlook },
    tell: { app: teams },
  },
  settings: {
    read: { app: "Outlook", action: "Read an email" },
    contact: { app: "HubSpot", action: "Create a contact" },
    confirm: { app: "Outlook", action: "Send an email" },
    tell: { app: "Teams", action: "Post a message" },
  },
};

const long: LabSample = {
  id: "long",
  name: "Supplier invoices",
  starts: "When an invoice arrives at facturen@",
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
    ask: { who: "Purchasing" },
    create: { app: exact },
    vat: { app: { name: "VIES", brand: null }, missing: true },
    lines: { over: "each invoice line" },
    cfo: { who: "the CFO" },
    owner: { who: "the budget owner" },
    wait: { waits: "3 days" },
    book: { app: exact },
    pay: { app: exact },
    archive: { app: { name: "SharePoint", brand: "microsoft" } },
    thank: { app: outlook },
    forecast: { app: exact },
    post: { app: teams },
  },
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
    eachDocument: { over: "each attachment" },
    approve: { who: "Finance" },
    contract: { waits: "5 days" },
    welcome: { app: outlook },
    kickoff: { app: outlook },
  },
  settings: sampleSettings,
};

export const labSamples: readonly LabSample[] = [onboarding, short, long];

/** A sample by its id, Client onboarding for any other. */
export const labSampleOf = (id: string | undefined): LabSample =>
  labSamples.find((sample) => sample.id === id) ?? onboarding;
