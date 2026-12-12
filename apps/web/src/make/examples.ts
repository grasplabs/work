import { businessProcesses } from "@grasp-os/shared/business-processes";
import type { BusinessProcess } from "@grasp-os/shared/business-processes";
import type { ChatPlanKind } from "@grasp-os/shared/chat";
import {
  ChartColumnIcon,
  CoinsIcon,
  FileInvoiceIcon,
  ListChecksIcon,
  MessageCircleIcon,
  UserPlusIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// The ideas to start something from, in people's words, each about one
// business process (`@grasp-os/shared/business-processes`): a workflow's
// for Make something (make-ideas.tsx), which fill its box; and an App's
// and a workflow's for the Apps and Workflows pages while they are empty
// (make-start.tsx), where picking one asks for it at once. Those of the
// processes the organization's Apps and workflows already serve come
// first, so the examples are about its own work; the rest fill in, in a
// fixed order.

/** An idea: its process, its mark, a few words to pick it by, and what is asked for it. */
export interface MakeExample {
  process: BusinessProcess;
  icon: IconData;
  title: MessageDescriptor;
  idea: MessageDescriptor;
}

const examples: Readonly<Record<BusinessProcess, MakeExample>> = {
  o2c: {
    process: "o2c",
    icon: CoinsIcon,
    title: msg`Follow quotes to payment`,
    idea: msg`Follow every quote from the first call until the invoice is paid, and tell me which ones stall.`,
  },
  i2r: {
    process: "i2r",
    icon: MessageCircleIcon,
    title: msg`Answer client questions`,
    idea: msg`Keep every client question in one place, and remind us when one waits too long for an answer.`,
  },
  p2p: {
    process: "p2p",
    icon: FileInvoiceIcon,
    title: msg`Approve big invoices`,
    idea: msg`Approve supplier invoices over €10,000 before they're paid.`,
  },
  r2c: {
    process: "r2c",
    icon: ListChecksIcon,
    title: msg`Keep the compliance checks`,
    idea: msg`Keep track of the yearly compliance checks: who does each one, by when, and proof that it was done.`,
  },
  r2r: {
    process: "r2r",
    icon: ChartColumnIcon,
    title: msg`Track the month-end close`,
    idea: msg`Keep track of the month-end close: who does what, and remind people when they're late.`,
  },
  h2r: {
    process: "h2r",
    icon: UserPlusIcon,
    title: msg`Onboard a new hire`,
    idea: msg`Onboard a new hire: laptop, accounts and a first-week plan.`,
  },
};

/** The order the ideas fill in after the organization's own. */
const fillOrder: readonly BusinessProcess[] = [
  "p2p",
  "h2r",
  "r2r",
  "o2c",
  "i2r",
  "r2c",
];

/** How many ideas a page offers. */
const offered = 3;

/**
 * The workflow ideas to offer: those of the processes in `served` first,
 * in the order the UI lists processes, then the rest in a fixed order.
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

/** The ideas an empty page offers for making `kind`, in their order. */
export const starterIdeas: Readonly<
  Record<ChatPlanKind, readonly MakeExample[]>
> = {
  app: [
    {
      process: "p2p",
      icon: FileInvoiceIcon,
      title: msg`Track invoice approvals`,
      idea: msg`Build an App for supplier invoices: each one's amount, due date and who approves it, and which still wait for a yes.`,
    },
    {
      process: "o2c",
      icon: CoinsIcon,
      title: msg`Track open quotes`,
      idea: msg`Build an App that lists every open quote with its client, value, owner and next step, so none goes quiet.`,
    },
    {
      process: "h2r",
      icon: UserPlusIcon,
      title: msg`Onboard new hires`,
      idea: msg`Build an App to onboard new hires: each person's start date, their checklist, and who owns each item on it.`,
    },
  ],
  // An empty page serves no process yet: the fixed order's first.
  workflow: examplesFor([]),
};
