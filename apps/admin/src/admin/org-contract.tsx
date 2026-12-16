/**
 * An organization's Contract, a tab of its Details, set on the page as
 * the product sets one: the agreements that have to be in place before
 * anyone is interviewed, which staff change here until the team is told
 * (agreements.tsx), and billing. The agreements are core's own. Core
 * holds no contract's terms, so the tab shows none; the seats taken stand
 * with the members.
 *
 * Billing is Stripe's (src/billing/billing.ts): what is open or overdue,
 * what it paid last and when the next invoice comes as figures, how the
 * company pays, and its invoices as Stripe has them, once someone at
 * Grasp linked it to its customer there; until then, or without Stripe's
 * key, it says so.
 */
import type { AgreementView } from "@grasp-os/shared/admin/admin-account";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type { Agreed } from "@grasp-os/shared/admin/onboarding-admin";
import { present } from "@grasp-os/shared/admin/present";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Link } from "@grasp-os/ui/components/link";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type {
  Billing,
  BillingAccount,
  BillingInvoice,
} from "../billing/billing.ts";
import { AgreementsAction } from "./agreements.tsx";
import { moneyOf, stripeUnreadWords } from "./org-glance.ts";
import { useOrganization } from "./organization.tsx";
import { StripeLink } from "./stripe-link.tsx";
import { addSecretStep, formatDate, money } from "./words.ts";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  part: { display: "flex", flexDirection: "column", gap: space["6"] },
});

/** One for one, many for the rest. */
const plural = (count: number, one: string, other: string): string =>
  count === 1 ? one : other;

/** Setup note when an outside source is not connected yet. */
const notConnected = (name: string, secret: string): string =>
  `${name} is not connected yet. ${addSecretStep(secret)}`;

/** Each agreement by name. */
const agreementWords: Record<keyof Agreed, string> = {
  processing: "Data processing agreement",
  assessment: "Risk assessment",
  council: "Works council",
};

/**
 * Examples only. Chat and small tasks use shared/ai-providers.ts (graspAi) and core/src/ai-model-choice.ts,
 * voice and mapping from core/src/platform-ai.ts. Hosting and billing
 * use Cloudflare and Stripe respectively. No tenant-specific list is loaded.
 */
const providerExamples = [
  { name: "Anthropic", what: "Chat, drafting, and analysis when selected." },
  {
    name: "ElevenLabs",
    what: "Live interviews with Stephen and voice synthesis.",
  },
  { name: "Mistral", what: "Live transcription." },
  {
    name: "OpenAI",
    what: "Chat when selected, audio transcription, and opportunity mapping. Grasp may also use OpenAI for chat titles and Home summaries even when another chat model is selected.",
  },
  { name: "Cloudflare", what: "Hosting and runtime infrastructure." },
  { name: "Stripe", what: "Invoices and payments." },
] as const;

/** Status line and badge for one agreement: green once in place, amber while open. */
const standsOf = (
  agreement: AgreementView
): { line: string; mark: string; tone: BadgeVariant } => {
  const on = present(agreement.on) ? formatDate(agreement.on) : "";
  const by = agreement.by ?? "";
  if (agreement.state === "signed") {
    const council = agreement.what === "council";
    let line = council ? "Approved" : "In place";
    if (on !== "" && by === "") {
      line = council ? `Approved on ${on}` : `In place since ${on}`;
    } else if (on !== "") {
      line = council
        ? `Approved on ${on}, via ${by}`
        : `Signed on ${on} by ${by}`;
    }
    return { line, mark: council ? "Approved" : "In place", tone: "success" };
  }
  if (agreement.state === "none") {
    return { line: "No works council", mark: "None", tone: "default" };
  }
  const line = agreement.state === "waiting" ? "Pending" : "Not signed";
  return { line, mark: line, tone: "warning" };
};

/** Pre-interview agreements required before inviting the team, plus subprocessors. */
const Agreements = ({
  view,
  recorded,
  action,
}: {
  view: AdminView;
  recorded: boolean;
  /** Changing what was agreed. */
  action: ReactNode;
}) => {
  const open = view.agreements.filter(
    (agreement) => agreement.state === "open" || agreement.state === "waiting"
  ).length;
  let description = "All three agreements are in place.";
  if (!recorded) {
    description =
      "No agreements recorded in the workspace yet. All three are required before sending interview invitations.";
  } else if (view.told) {
    description = "Locked because the team has already been notified.";
  } else if (open > 0) {
    description = `All three are required before inviting the team. ${open} still open.`;
  }
  return (
    <Part aria-labelledby="contract-agreements">
      <SectionHeader
        actions={action}
        description={description}
        id="contract-agreements"
        size="sm"
        title="Pre-interview agreements"
        variant="group"
      />
      <div {...stylex.props(styles.part)}>
        <ItemGroup aria-labelledby="contract-agreements" separated>
          {view.agreements.map((agreement) => {
            const stands = recorded
              ? standsOf(agreement)
              : {
                  line: "Not recorded",
                  mark: "Not recorded",
                  tone: "warning" as const,
                };
            const paper = [
              // Said once: in the mark alone when the line says no more.
              stands.line === stands.mark ? "" : stands.line,
              present(agreement.version)
                ? `Grasp standard text v${agreement.version}`
                : "",
              agreement.file ?? "",
            ].filter((part) => part !== "");
            return (
              <Item key={agreement.what}>
                <ItemContent>
                  <ItemTitle>{agreementWords[agreement.what]}</ItemTitle>
                  <ItemDescription>{paper.join(" · ")}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge dot variant={stands.tone}>
                    {stands.mark}
                  </Badge>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
        <Collapsible fitContent>
          <CollapsibleTrigger>Provider examples by feature</CollapsibleTrigger>
          <CollapsibleContent asChild>
            <div {...stylex.props(styles.part)}>
              <p>
                Providers depend on enabled features and model settings. Check
                the organization’s signed data processing agreement for the list
                that applies.
              </p>
              <KeyValueList
                divided
                items={providerExamples.map((other) => ({
                  id: other.name,
                  label: other.name,
                  value: other.what,
                }))}
                orientation="vertical"
              />
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </Part>
  );
};

/** What Billing says in a line under its title. */
const billingLine = (billing: Billing): string => {
  switch (billing.state) {
    case "not_connected": {
      return notConnected("Stripe", "STRIPE_RESTRICTED_KEY");
    }
    case "not_linked": {
      return "Not linked to a Stripe customer yet. Enter the customer ID below to load billing details.";
    }
    case "unread": {
      return `Could not read Stripe: ${stripeUnreadWords[billing.error]}.`;
    }
    case "read": {
      const { open, overdue } = billing.account;
      if (overdue.count > 0) {
        return `${overdue.count} ${plural(overdue.count, "invoice", "invoices")} overdue (${moneyOf(overdue.amount)} total).`;
      }
      if (open.count > 0) {
        return `${moneyOf(open.amount)} open, none overdue.`;
      }
      return "All invoices paid.";
    }
    default: {
      return billing satisfies never;
    }
  }
};

/** Payment method summary from Stripe. */
const paysWords = (pays: BillingAccount["pays"]): string => {
  if (pays === null) {
    return "Not set";
  }
  if (pays.by === "charge") {
    return "Automatic charge via Stripe";
  }
  return pays.daysToPay === null
    ? "Manual invoice"
    : `Invoice, due within ${pays.daysToPay} ${plural(pays.daysToPay, "day", "days")}`;
};

/** The next invoice as a figure: what it comes to and when, or that none comes, and why. */
const nextFigure = (
  subscription: BillingAccount["subscription"]
): { value: string; change: string } => {
  if (subscription === null) {
    return { value: "None", change: "No active subscription" };
  }
  if (subscription.next !== null) {
    const { on, amount } = subscription.next;
    return amount === null
      ? { value: formatDate(on), change: "Amount pending" }
      : {
          value: money(amount.amount, amount.currency),
          change: `${formatDate(on)}, before tax`,
        };
  }
  return {
    value: "None",
    change:
      subscription.ends === null
        ? `Subscription ${subscription.status.replaceAll("_", " ")}`
        : `Ends ${formatDate(subscription.ends)}`,
  };
};

/** What Stripe says the organization owes, paid, and is billed next, as figures. */
const BillingFigures = ({ account }: { account: BillingAccount }) => {
  const { open, overdue, lastPaid, subscription } = account;
  return (
    <StatGroup aria-label="Billing summary" columns={4}>
      <Stat
        change={
          open.count === 0
            ? "No open invoices"
            : `${open.count} ${plural(open.count, "invoice", "invoices")}`
        }
        label="Open"
        value={open.count === 0 ? "None" : moneyOf(open.amount)}
      />
      <Stat
        change={
          overdue.count === 0 || overdue.since === null
            ? "No overdue invoices"
            : `Due since ${formatDate(overdue.since)}`
        }
        label="Overdue"
        value={overdue.count === 0 ? "None" : moneyOf(overdue.amount)}
        variant={overdue.count === 0 ? "default" : "warning"}
      />
      <Stat
        change={lastPaid === null ? "No payments yet" : formatDate(lastPaid.on)}
        label="Last paid"
        value={
          lastPaid === null
            ? "None"
            : money(lastPaid.amount.amount, lastPaid.amount.currency)
        }
      />
      <Stat label="Next invoice" {...nextFigure(subscription)} />
    </StatGroup>
  );
};

/**
 * Billing: what Stripe reports for this organization, and the Stripe
 * customer link managed by staff.
 */
const BillingPart = ({
  billing,
  clientId,
}: {
  billing: Billing;
  clientId: string;
}) => {
  const customerId = billing.state === "not_linked" ? null : billing.customerId;
  return (
    <Part aria-labelledby="contract-billing">
      <SectionHeader
        badge={<Badge variant="outline">Stripe</Badge>}
        description={billingLine(billing)}
        id="contract-billing"
        size="sm"
        title="Billing"
        variant="group"
      />
      <div {...stylex.props(styles.part)}>
        {billing.state === "read" ? (
          <>
            <BillingFigures account={billing.account} />
            <KeyValueList
              divided
              items={[
                {
                  id: "customer",
                  label: "Stripe customer",
                  value: (
                    <Link external href={billing.account.url}>
                      {billing.account.name ?? billing.customerId}
                    </Link>
                  ),
                },
                {
                  id: "pays",
                  label: "Payment method",
                  value: paysWords(billing.account.pays),
                },
              ]}
              orientation="horizontal"
            />
          </>
        ) : null}
        <StripeLink clientId={clientId} customerId={customerId} />
      </div>
    </Part>
  );
};

/** Each status of an invoice in Stripe, in a word. */
const invoiceStatusWords: Record<BillingInvoice["status"], string> = {
  paid: "Paid",
  open: "Due",
  overdue: "Overdue",
  void: "Void",
  uncollectible: "Written off",
  draft: "Draft",
};

/** How an invoice stands, as its mark: amber while it is to be paid. */
const invoiceTones: Record<BillingInvoice["status"], BadgeVariant> = {
  paid: "success",
  open: "warning",
  overdue: "warning",
  void: "default",
  uncollectible: "default",
  draft: "outline",
};

/** The invoices as Stripe has them, the newest first. */
const StripeInvoices = ({ account }: { account: BillingAccount }) => {
  const { invoices, open } = account;
  let description = "No invoices in Stripe yet.";
  if (invoices.length > 0) {
    description =
      open.count > 0
        ? `Latest ${invoices.length} from Stripe. ${open.count} open.`
        : `Latest ${invoices.length} from Stripe. All paid.`;
  }
  return (
    <Part aria-labelledby="contract-invoices">
      <SectionHeader
        badge={<Badge variant="outline">Stripe</Badge>}
        description={description}
        id="contract-invoices"
        size="sm"
        title="Invoices"
        variant="group"
      />
      {invoices.length > 0 ? (
        <ItemGroup aria-labelledby="contract-invoices" separated>
          {invoices.map((invoice) => (
            <Item key={invoice.number} size="sm">
              <ItemContent>
                <ItemTitle>{invoice.number}</ItemTitle>
                <ItemDescription>
                  {`${formatDate(invoice.date)} · ${money(invoice.amount, invoice.currency)}`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge variant={invoiceTones[invoice.status]}>
                  {invoiceStatusWords[invoice.status]}
                </Badge>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : null}
    </Part>
  );
};

/** An organization's Contract: the agreements and billing. */
export const OrgContract = () => {
  const { admin, view } = useOrganization();
  // Until staff say where the agreements stand, core holds none, and the model's "no works council" is only its default.
  const recorded = admin.snapshot.agreements !== null;
  const { billing } = admin;
  return (
    <div {...stylex.props(styles.parts)}>
      <Agreements
        action={
          <AgreementsAction
            agreements={admin.snapshot.agreements}
            clientId={admin.client.id}
            told={view.told}
          />
        }
        recorded={recorded}
        view={view}
      />
      <BillingPart billing={billing} clientId={admin.client.id} />
      {billing.state === "read" ? (
        <StripeInvoices account={billing.account} />
      ) : null}
    </div>
  );
};
