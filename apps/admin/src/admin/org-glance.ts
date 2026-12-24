/**
 * An organization's account at a glance, as its overview and its Details
 * say it: its contract and members from the company's own Grasp, its
 * billing from Stripe and its company from Attio, each in a line with a
 * tone, and why an outside system wasn't read. Pure: it says only what
 * the page already read, never anything made up.
 */
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";

import type { Billing, BillingAccount, Money } from "../billing/billing.ts";
import type { StripeReadError } from "../billing/stripe.ts";
import type { AttioReadError } from "../crm/attio.ts";
import type { Crm, CrmDeal } from "../crm/crm.ts";
import {
  contractWords,
  formatDate,
  formatList,
  money,
  plural,
} from "./words.ts";

/** One thing at a glance: its line, and its tone (amber while it needs someone). */
export interface Glance {
  line: string;
  tone: BadgeVariant;
  /** Its mark, in a word or two, beside its title. */
  mark: string;
}

/** Why Stripe wasn't read now, as the rest of a sentence. */
export const stripeUnreadWords: Record<StripeReadError, string> = {
  refused: "Stripe rejected the API key",
  not_found: "customer not found in Stripe",
  invalid_answer: "Stripe returned an unreadable response",
  too_many: "too many open invoices to load at once",
  timeout: "Stripe request timed out",
  no_answer: "Stripe request failed",
};

/** Why Attio wasn't read now, as the rest of a sentence. */
export const attioUnreadWords: Record<AttioReadError, string> = {
  refused: "Attio rejected the API key",
  not_found: "company not found in Attio",
  invalid_answer: "Attio returned an unreadable response",
  timeout: "Attio request timed out",
  no_answer: "Attio request failed",
};

/** Amounts in one or more currencies, in a phrase. */
export const moneyOf = (amounts: readonly Money[]): string =>
  formatList(amounts.map(({ amount, currency }) => money(amount, currency)));

/** Its invoices once none is open: paid, not there yet, or some voided or written off. */
export const settledWords = (invoices: BillingAccount["invoices"]): string => {
  if (invoices.length === 0) {
    return "No invoices yet.";
  }
  return invoices.every(({ status }) => status === "paid")
    ? "All invoices paid."
    : "No open invoices.";
};

/** Its billing in a line: what is overdue or open, or why Stripe says nothing. */
export const billingGlance = (billing: Billing): Glance => {
  switch (billing.state) {
    case "not_connected": {
      return {
        line: "Stripe is not connected yet.",
        tone: "default",
        mark: "Not connected",
      };
    }
    case "not_linked": {
      return {
        line: "Not linked to a Stripe customer.",
        tone: "warning",
        mark: "Not linked",
      };
    }
    case "unread": {
      return {
        line: `Unavailable: ${stripeUnreadWords[billing.error]}.`,
        tone: "warning",
        mark: "Unavailable",
      };
    }
    case "read": {
      const { open, overdue } = billing.account;
      if (overdue.count > 0) {
        return {
          line: `${overdue.count} ${plural(overdue.count, "invoice", "invoices")} overdue (${moneyOf(overdue.amount)}).`,
          tone: "warning",
          mark: "Overdue",
        };
      }
      if (open.count > 0) {
        return {
          line: `${moneyOf(open.amount)} open, none overdue.`,
          tone: "default",
          mark: "Open",
        };
      }
      const line = settledWords(billing.account.invoices);
      return line === "All invoices paid."
        ? { line, tone: "success", mark: "Paid" }
        : { line, tone: "default", mark: "None open" };
    }
    default: {
      return billing satisfies never;
    }
  }
};

/** Its contract in a line, as its own Grasp has it, or that none is known. */
export const contractGlance = (view: AdminView): Glance => {
  if (view.unknown.contract) {
    return {
      line: "No contract recorded in workspace.",
      tone: "default",
      mark: "Not recorded",
    };
  }
  const { contract } = view;
  if (contract.status !== "signed") {
    return {
      line:
        contract.status === "sent" && contract.sent !== undefined
          ? `Sent ${formatDate(contract.sent)}, not signed yet.`
          : contractWords[contract.status],
      tone: "warning",
      mark: contractWords[contract.status],
    };
  }
  if (contract.ending) {
    return {
      line: `Ends ${formatDate(contract.until)}, no renewal agreed.`,
      tone: "warning",
      mark: "Ending",
    };
  }
  return {
    line: contract.renews
      ? `Active until ${formatDate(contract.until)}, auto-renews.`
      : `Active until ${formatDate(contract.until)}.`,
    tone: "success",
    mark: "Signed",
  };
};

/** Its members in a line: how many, and the seats they take of its contract's. */
export const membersGlance = (view: AdminView): Glance => {
  const { members, seats } = view;
  const count = `${members.length} ${plural(members.length, "member", "members")}`;
  if (view.unknown.contract) {
    return {
      line: `${count}. Seat limit not set without a contract.`,
      tone: "default",
      mark: String(members.length),
    };
  }
  const over = seats.used > seats.of;
  return {
    line: `${count}, ${seats.used} of ${seats.of} seats used.`,
    tone: over ? "warning" : "default",
    mark: over ? "Over seat limit" : String(members.length),
  };
};

/** The deal that matters most of the company in Attio: the one won, or else the latest. */
export const mainDeal = (deals: readonly CrmDeal[]): CrmDeal | undefined =>
  deals.find((deal) => deal.stage?.kind === "won") ?? deals[0];

/** Its company in Attio in a line: its main deal, or why Attio says nothing. */
export const crmGlance = (crm: Crm): Glance => {
  switch (crm.state) {
    case "not_connected": {
      return {
        line: "Attio is not connected yet.",
        tone: "default",
        mark: "Not connected",
      };
    }
    case "not_linked": {
      return {
        line: "Not linked to an Attio company.",
        tone: "warning",
        mark: "Not linked",
      };
    }
    case "unread": {
      return {
        line: `Unavailable: ${attioUnreadWords[crm.error]}.`,
        tone: "warning",
        mark: "Unavailable",
      };
    }
    case "read": {
      const deal = mainDeal(crm.records.deals);
      if (deal === undefined) {
        return {
          line: "Linked, no deals in Attio.",
          tone: "default",
          mark: "Linked",
        };
      }
      const line = [
        deal.name || "Untitled deal",
        deal.stage?.title ?? "",
        deal.owner ?? "",
      ]
        .filter((part) => part !== "")
        .join(" · ");
      return { line, tone: "default", mark: deal.stage?.title ?? "Linked" };
    }
    default: {
      return crm satisfies never;
    }
  }
};
