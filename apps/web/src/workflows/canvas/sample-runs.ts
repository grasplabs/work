import { msg } from "@lingui/core/macro";

import { wordsOf } from "./sample-lab.ts";
import type { Words } from "./sample-lab.ts";

// Runs of the lab's samples (concept/workflow-canvas only): how a run
// went, step by step, as the canvas lays it over the workflow and a step's
// panel tells it. A real run reads this from its run object's checkpoints
// (workerflow); here, sample words, in the page's language. What a step was given and gave back
// is said in plain words first; `raw` is what a developer would read.

/** How a step went in one run. */
export type StepRunState =
  | "reached"
  | "running"
  | "waiting"
  | "failed"
  | "skipped";

/** One thing a step was given or gave back, in words: a phrase in the page's language, or a value as it is (a name, a number). */
export interface RunFact {
  label: Words;
  value: Words;
}

/** One step in one run. */
export interface StepRun {
  state: StepRunState;
  /** How long it took, in milliseconds; none while it runs or waits. */
  ms?: number;
  input?: RunFact[];
  output?: RunFact[];
  /** An agent's calls to apps, in the order it made them. */
  tools?: { app: string; what: Words; ms: number }[];
  /** Why it failed: an app it needs has no account connected. */
  error?: { notConnected: string };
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
      input: [{ label: msg`Mailbox`, value: "support@noordkade.nl" }],
      output: [
        { label: msg`From`, value: "Lotte de Vries, Bakkerij Vermeer" },
        { label: msg`Subject`, value: msg`How do I add a second shop?` },
      ],
    },
    customer: {
      state: "reached",
      ms: 410,
      output: [{ label: msg`Customer`, value: "Bakkerij Vermeer" }],
    },
    history: {
      state: "reached",
      ms: 380,
      output: [{ label: msg`Open tickets`, value: msg`None` }],
    },
    attachments: { state: "reached", ms: 2100, done: 2, total: 2 },
    scan: {
      state: "reached",
      ms: 1900,
      output: [
        { label: msg`Says`, value: msg`A screenshot of the shop settings` },
      ],
    },
    sort: {
      state: "reached",
      ms: 5200,
      input: [{ label: msg`Email`, value: msg`How do I add a second shop?` }],
      output: [
        { label: msg`Kind`, value: msg`Question` },
        { label: msg`Urgent`, value: msg`No: nothing is stopped` },
        { label: msg`Need`, value: msg`Steps to add a second shop` },
      ],
      tools: [{ app: "HubSpot", what: msg`Read the customer's plan`, ms: 520 }],
    },
    urgent: {
      state: "reached",
      ms: 20,
      output: [{ label: msg`Went`, value: msg`Otherwise: not urgent` }],
    },
    page: { state: "skipped" },
    ticketUrgent: { state: "skipped" },
    ticket: {
      state: "reached",
      ms: 450,
      output: [{ label: msg`Ticket`, value: "#4127" }],
    },
    search: {
      state: "reached",
      ms: 1300,
      output: [{ label: msg`Found`, value: msg`2 articles` }],
    },
    draft: {
      state: "reached",
      ms: 8400,
      input: [
        { label: msg`Email`, value: msg`How do I add a second shop?` },
        { label: msg`Articles`, value: msg`Shops and branches; Your plan` },
      ],
      output: [
        {
          label: msg`Reply`,
          value: msg`Hi Lotte, you can add a second shop under…`,
        },
        { label: msg`Certain`, value: msg`Yes: every step is in an article` },
      ],
      tools: [
        { app: "HubSpot", what: msg`Read ticket #4127`, ms: 390 },
        { app: "Outlook", what: msg`Read the last reply to Lotte`, ms: 610 },
      ],
    },
    check: { state: "reached", ms: 2600 },
    confident: {
      state: "reached",
      ms: 15,
      output: [
        { label: msg`Went`, value: msg`If true: the answer is certain` },
      ],
    },
    send: { state: "reached", ms: 720 },
    review: { state: "skipped" },
    sendReviewed: { state: "skipped" },
    log: { state: "reached", ms: 300 },
    wait: {
      state: "reached",
      ms: 1_380_000,
      output: [{ label: msg`Answer`, value: msg`“That worked, thank you!”` }],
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
        { label: msg`From`, value: "Ahmed Yilmaz, Yilmaz Transport" },
        { label: msg`Subject`, value: msg`Invoice charged twice` },
      ],
    },
    customer: { state: "reached", ms: 430 },
    history: {
      state: "reached",
      ms: 400,
      output: [
        { label: msg`Open tickets`, value: msg`1, about the same invoice` },
      ],
    },
    attachments: { state: "reached", ms: 3800, done: 3, total: 3 },
    scan: { state: "reached", ms: 1200 },
    sort: {
      state: "reached",
      ms: 6100,
      output: [
        { label: msg`Kind`, value: msg`Complaint` },
        { label: msg`Urgent`, value: msg`No: the money can be returned` },
      ],
      tools: [
        { app: "HubSpot", what: msg`Read the open ticket`, ms: 470 },
        { app: "HubSpot", what: msg`Read the customer's invoices`, ms: 650 },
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
          label: msg`Reply`,
          value: msg`Hi Ahmed, I'm sorry you were charged twice…`,
        },
        { label: msg`Certain`, value: msg`No: no article covers refunds` },
      ],
      tools: [
        { app: "HubSpot", what: msg`Read the open ticket`, ms: 410 },
        { app: "HubSpot", what: msg`Read the payments`, ms: 880 },
      ],
    },
    check: { state: "reached", ms: 2400 },
    confident: {
      state: "reached",
      ms: 14,
      output: [{ label: msg`Went`, value: msg`Otherwise: not certain` }],
    },
    send: { state: "skipped" },
    review: {
      state: "waiting",
      input: [
        { label: msg`Asked`, value: "Support" },
        { label: msg`Question`, value: msg`Can this reply go out?` },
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
      output: [{ label: msg`From`, value: "facturen@drukkerij-delta.nl" }],
    },
    fields: {
      state: "reached",
      ms: 4800,
      output: [
        { label: msg`Supplier`, value: "Drukkerij Delta" },
        { label: msg`Total`, value: msg`€2,480.50, VAT included` },
      ],
    },
    supplier: { state: "reached", ms: 520 },
    known: {
      state: "reached",
      ms: 16,
      output: [
        { label: msg`Went`, value: msg`If true: the supplier is known` },
      ],
    },
    po: { state: "reached", ms: 610 },
    compare: { state: "reached", ms: 3900 },
    ask: { state: "skipped" },
    create: { state: "skipped" },
    vat: {
      state: "failed",
      ms: 120,
      input: [{ label: msg`VAT number`, value: "NL812345678B01" }],
      error: { notConnected: "VIES" },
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
        (step.input ?? []).map((fact) => [
          wordsOf(fact.label),
          wordsOf(fact.value),
        ])
      ),
      output: Object.fromEntries(
        (step.output ?? []).map((fact) => [
          wordsOf(fact.label),
          wordsOf(fact.value),
        ])
      ),
      ...(step.tools === undefined
        ? {}
        : {
            toolCalls: step.tools.map((call) => ({
              ...call,
              what: wordsOf(call.what),
            })),
          }),
      ...(step.error === undefined
        ? {}
        : {
            error: {
              code: "connect.not_connected",
              app: step.error.notConnected,
            },
          }),
      ...(step.total === undefined
        ? {}
        : { items: { done: step.done, total: step.total } }),
    },
    null,
    2
  );
