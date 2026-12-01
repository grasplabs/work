// Runs of the lab's samples (concept/workflow-canvas only): how a run
// went, step by step, as the canvas lays it over the workflow and a step's
// panel tells it. A real run reads this from its run object's checkpoints
// (workerflow); here, sample words. What a step was given and gave back
// is said in plain words first; `raw` is what a developer would read.

/** How a step went in one run. */
export type StepRunState =
  | "reached"
  | "running"
  | "waiting"
  | "failed"
  | "skipped";

/** One thing a step was given or gave back, in words. */
export interface RunFact {
  label: string;
  value: string;
}

/** One step in one run. */
export interface StepRun {
  state: StepRunState;
  /** How long it took, in milliseconds; none while it runs or waits. */
  ms?: number;
  input?: RunFact[];
  output?: RunFact[];
  /** An agent's calls to apps, in the order it made them. */
  tools?: { app: string; what: string; ms: number }[];
  /** Why it failed, in plain words. */
  error?: string;
  /** A repeat: how many of its items it went through, of how many. */
  done?: number;
  total?: number;
}

/** One run of a workflow. */
export interface SampleRun {
  id: string;
  /** How it ended, or where it stands. */
  state: "reached" | "waiting" | "failed";
  /** When it started, as minutes before now. */
  startedAgo: number;
  /** Each step that ran or was passed by, by its id; a step not here was not reached. */
  steps: Readonly<Record<string, StepRun>>;
}

const supportDone: SampleRun = {
  id: "support-done",
  state: "reached",
  startedAgo: 46,
  steps: {
    read: {
      state: "reached",
      ms: 640,
      input: [{ label: "Mailbox", value: "support@noordkade.nl" }],
      output: [
        { label: "From", value: "Lotte de Vries, Bakkerij Vermeer" },
        { label: "Subject", value: "How do I add a second shop?" },
      ],
    },
    customer: {
      state: "reached",
      ms: 410,
      output: [{ label: "Customer", value: "Bakkerij Vermeer, since 2024" }],
    },
    history: {
      state: "reached",
      ms: 380,
      output: [{ label: "Open tickets", value: "None" }],
    },
    attachments: { state: "reached", ms: 2100, done: 2, total: 2 },
    scan: {
      state: "reached",
      ms: 1900,
      output: [{ label: "Says", value: "A screenshot of the shop settings" }],
    },
    sort: {
      state: "reached",
      ms: 5200,
      input: [{ label: "Email", value: "How do I add a second shop?" }],
      output: [
        { label: "Kind", value: "Question" },
        { label: "Urgent", value: "No: nothing is stopped" },
        { label: "Need", value: "Steps to add a second shop" },
      ],
      tools: [{ app: "HubSpot", what: "Read the customer's plan", ms: 520 }],
    },
    urgent: {
      state: "reached",
      ms: 20,
      output: [{ label: "Went", value: "Otherwise: not urgent" }],
    },
    page: { state: "skipped" },
    ticketUrgent: { state: "skipped" },
    ticket: {
      state: "reached",
      ms: 450,
      output: [{ label: "Ticket", value: "#4127" }],
    },
    search: {
      state: "reached",
      ms: 1300,
      output: [{ label: "Found", value: "2 articles" }],
    },
    draft: {
      state: "reached",
      ms: 8400,
      input: [
        { label: "Email", value: "How do I add a second shop?" },
        { label: "Articles", value: "Shops and branches; Your plan" },
      ],
      output: [
        { label: "Reply", value: "Hi Lotte, you can add a second shop under…" },
        { label: "Certain", value: "Yes: every step is in an article" },
      ],
      tools: [
        { app: "HubSpot", what: "Read ticket #4127", ms: 390 },
        { app: "Outlook", what: "Read the last reply to Lotte", ms: 610 },
      ],
    },
    check: { state: "reached", ms: 2600 },
    confident: {
      state: "reached",
      ms: 15,
      output: [{ label: "Went", value: "If true: the answer is certain" }],
    },
    send: { state: "reached", ms: 720 },
    review: { state: "skipped" },
    sendReviewed: { state: "skipped" },
    log: { state: "reached", ms: 300 },
    wait: {
      state: "reached",
      ms: 1_380_000,
      output: [{ label: "Answer", value: "“That worked, thank you!”" }],
    },
    followUp: { state: "reached", ms: 1100 },
    close: { state: "reached", ms: 330 },
    survey: { state: "reached", ms: 600 },
    learn: { state: "reached", ms: 4300 },
    summary: { state: "reached", ms: 3900 },
    post: { state: "reached", ms: 480 },
  },
};

const supportWaiting: SampleRun = {
  id: "support-waiting",
  state: "waiting",
  startedAgo: 12,
  steps: {
    read: {
      state: "reached",
      ms: 590,
      output: [
        { label: "From", value: "Ahmed Yilmaz, Yilmaz Transport" },
        { label: "Subject", value: "Invoice charged twice" },
      ],
    },
    customer: { state: "reached", ms: 430 },
    history: {
      state: "reached",
      ms: 400,
      output: [{ label: "Open tickets", value: "1, about the same invoice" }],
    },
    attachments: { state: "reached", ms: 3800, done: 3, total: 3 },
    scan: { state: "reached", ms: 1200 },
    sort: {
      state: "reached",
      ms: 6100,
      output: [
        { label: "Kind", value: "Complaint" },
        { label: "Urgent", value: "No: the money can be returned" },
      ],
      tools: [
        { app: "HubSpot", what: "Read the open ticket", ms: 470 },
        { app: "HubSpot", what: "Read the customer's invoices", ms: 650 },
      ],
    },
    urgent: { state: "reached", ms: 18 },
    page: { state: "skipped" },
    ticketUrgent: { state: "skipped" },
    ticket: { state: "reached", ms: 440 },
    search: { state: "reached", ms: 1500 },
    draft: {
      state: "reached",
      ms: 9100,
      output: [
        {
          label: "Reply",
          value: "Hi Ahmed, I'm sorry you were charged twice…",
        },
        { label: "Certain", value: "No: no article covers refunds" },
      ],
      tools: [
        { app: "HubSpot", what: "Read the open ticket", ms: 410 },
        { app: "HubSpot", what: "Read the payments", ms: 880 },
      ],
    },
    check: { state: "reached", ms: 2400 },
    confident: {
      state: "reached",
      ms: 14,
      output: [{ label: "Went", value: "Otherwise: not certain" }],
    },
    send: { state: "skipped" },
    review: {
      state: "waiting",
      input: [
        { label: "Asked", value: "Support" },
        { label: "Question", value: "Can this reply go out?" },
      ],
    },
  },
};

const invoiceFailed: SampleRun = {
  id: "invoice-failed",
  state: "failed",
  startedAgo: 95,
  steps: {
    read: {
      state: "reached",
      ms: 700,
      output: [{ label: "From", value: "facturen@drukkerij-delta.nl" }],
    },
    fields: {
      state: "reached",
      ms: 4800,
      output: [
        { label: "Supplier", value: "Drukkerij Delta" },
        { label: "Total", value: "€2,480.50, VAT included" },
      ],
    },
    supplier: { state: "reached", ms: 520 },
    known: {
      state: "reached",
      ms: 16,
      output: [{ label: "Went", value: "If true: the supplier is known" }],
    },
    po: { state: "reached", ms: 610 },
    compare: { state: "reached", ms: 3900 },
    ask: { state: "skipped" },
    create: { state: "skipped" },
    vat: {
      state: "failed",
      ms: 120,
      input: [{ label: "VAT number", value: "NL812345678B01" }],
      error:
        "VIES is not connected, so the VAT number could not be checked. Connect VIES, then retry this step: the run goes on from here.",
    },
  },
};

/** Each sample's runs, newest first, by the sample's id. */
export const sampleRuns: Readonly<Record<string, readonly SampleRun[]>> = {
  "big-email-agent": [supportWaiting, supportDone],
  long: [invoiceFailed],
};

/** What a developer reads of a step in a run: everything, as the run object keeps it. */
export const rawOf = (id: string, step: StepRun): string =>
  JSON.stringify(
    {
      step: id,
      state: step.state,
      durationMs: step.ms ?? null,
      input: Object.fromEntries(
        (step.input ?? []).map((fact) => [fact.label, fact.value])
      ),
      output: Object.fromEntries(
        (step.output ?? []).map((fact) => [fact.label, fact.value])
      ),
      ...(step.tools === undefined ? {} : { toolCalls: step.tools }),
      ...(step.error === undefined
        ? {}
        : { error: { code: "connect.not_connected", message: step.error } }),
      ...(step.total === undefined
        ? {}
        : { items: { done: step.done, total: step.total } }),
    },
    null,
    2
  );
