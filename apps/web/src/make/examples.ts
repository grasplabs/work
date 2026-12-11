import { businessProcesses } from "@grasp-os/shared/business-processes";
import type { BusinessProcess } from "@grasp-os/shared/business-processes";
import type { ChatPlanKind } from "@grasp-os/shared/chat";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// The ideas to start something from, in people's words, each about one
// business process (`@grasp-os/shared/business-processes`): a workflow's
// for Make something (make-ideas.tsx), and an App's and a workflow's for
// the Apps and Workflows pages while they are empty (make-start.tsx).
// Each is named by a key the address carries (an App's
// `/apps/new?idea=…`, a workflow's `/?make=workflow&idea=…`), and fills
// the box of the chat that makes it with its sentence, for the person to
// change and send: nothing is made from it alone.

/** An idea: a key, a few words to pick it by, a line about it, and what it fills the box with. */
export interface StarterIdea {
  key: string;
  process: BusinessProcess;
  title: MessageDescriptor;
  description: MessageDescriptor;
  idea: MessageDescriptor;
}

/** A workflow's idea, keyed by its process: one each. */
export interface MakeExample extends StarterIdea {
  key: BusinessProcess;
}

const examples: Readonly<Record<BusinessProcess, MakeExample>> = {
  o2c: {
    key: "o2c",
    process: "o2c",
    title: msg`Follow quotes to payment`,
    description: msg`Each quote from first call to paid invoice.`,
    idea: msg`Follow every quote from the first call until the invoice is paid, and tell me which ones stall.`,
  },
  i2r: {
    key: "i2r",
    process: "i2r",
    title: msg`Answer client questions`,
    description: msg`A nudge when a question waits too long.`,
    idea: msg`Keep every client question in one place, and remind us when one waits too long for an answer.`,
  },
  p2p: {
    key: "p2p",
    process: "p2p",
    title: msg`Approve big invoices`,
    description: msg`Invoices over €10,000 wait for a yes.`,
    idea: msg`Approve supplier invoices over €10,000 before they're paid.`,
  },
  r2c: {
    key: "r2c",
    process: "r2c",
    title: msg`Keep the compliance checks`,
    description: msg`Each yearly check, its owner and its proof.`,
    idea: msg`Keep track of the yearly compliance checks: who does each one, by when, and proof that it was done.`,
  },
  r2r: {
    key: "r2r",
    process: "r2r",
    title: msg`Track the month-end close`,
    description: msg`Who does what, and a nudge when it's late.`,
    idea: msg`Keep track of the month-end close: who does what, and remind people when they're late.`,
  },
  h2r: {
    key: "h2r",
    process: "h2r",
    title: msg`Onboard a new hire`,
    description: msg`Laptop, accounts and a first-week plan.`,
    idea: msg`Onboard a new hire: laptop, accounts and a first-week plan.`,
  },
};

/** The order the workflow ideas fill in after the organization's own. */
const fillOrder: readonly BusinessProcess[] = [
  "p2p",
  "h2r",
  "r2r",
  "o2c",
  "i2r",
  "r2c",
];

/** An App's ideas, in the order they are offered. */
const appIdeas: readonly StarterIdea[] = [
  {
    key: "invoice-approvals",
    process: "p2p",
    title: msg`Invoice approvals`,
    description: msg`Who approves each supplier invoice, and what waits.`,
    idea: msg`Build an App for supplier invoices: each one's amount, due date and who approves it, and which still wait for a yes.`,
  },
  {
    key: "quote-tracker",
    process: "o2c",
    title: msg`Quote tracker`,
    description: msg`Every open quote, its value and next step.`,
    idea: msg`Build an App that lists every open quote with its client, value, owner and next step, so none goes quiet.`,
  },
  {
    key: "new-hires",
    process: "h2r",
    title: msg`New-hire onboarding`,
    description: msg`Each new hire's checklist, owner and start date.`,
    idea: msg`Build an App to onboard new hires: each person's start date, their checklist, and who owns each item on it.`,
  },
  {
    key: "client-questions",
    process: "i2r",
    title: msg`Client questions`,
    description: msg`Every question, who has it and how long it waits.`,
    idea: msg`Build an App for client questions: who has each one, how long it has waited, and what was answered.`,
  },
];

/** Every idea to start from, for an App and for a workflow, in the order they are offered. */
export const starterIdeas: Readonly<
  Record<ChatPlanKind, readonly StarterIdea[]>
> = {
  app: appIdeas,
  workflow: fillOrder.map((process) => examples[process]),
};

/** The idea `key` for making `kind`; none for a key it doesn't have. */
export const starterIdeaOf = (
  kind: ChatPlanKind,
  key: unknown
): StarterIdea | undefined =>
  starterIdeas[kind].find((idea) => idea.key === key);

/** How many ideas Make something offers. */
const offered = 3;

/**
 * The workflow ideas Make something offers: those of the processes in
 * `served` first, in the order the UI lists processes, then the rest in a
 * fixed order.
 */
export const examplesFor = (
  served: Iterable<BusinessProcess | null>
): MakeExample[] => {
  const own = new Set(served);
  const first = businessProcesses.filter((process) => own.has(process));
  const rest = fillOrder.filter((process) => !own.has(process));
  return [...first, ...rest]
    .slice(0, offered)
    .map((process) => examples[process]);
};
