// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  act,
  answeredAdmin,
  answeredSummary,
  gridRow,
  lineOf,
  openAdmin,
  settle,
} from "../../test/app.tsx";
import type { BillingAccount } from "../billing/billing.ts";
import type { ClientAdmin } from "../clients/admin.ts";
import { formatDate } from "./words.ts";

// An organization's Billing, under Details' Contract tab, and what of it
// needs Grasp on its overview, as Stripe's answer reads
// (test/admin-billing.test.ts: what the Worker reads of Stripe, and that
// nothing of the key or the customer beyond it reaches the browser).

/** The day these tests count their dates from: 2 December 2026, 12:00 UTC. */
const today = Date.UTC(2026, 11, 2, 12, 0);

/** The day `days` from `today`. */
const day = (days: number): string =>
  new Date(today + days * 86_400_000).toISOString().slice(0, 10);

const euros = (amount: number) => ({ amount, currency: "eur" });

const customerId = "cus_Noordkade1";

/** A customer Stripe charges each month, with its last two invoices paid. */
const paid: BillingAccount = {
  name: "Noordkade B.V.",
  url: `https://dashboard.stripe.com/test/customers/${customerId}`,
  pays: { by: "charge" },
  subscription: {
    status: "active",
    next: { on: day(20), amount: euros(1500) },
    ends: null,
  },
  open: { count: 0, amount: [] },
  overdue: { count: 0, amount: [], since: null },
  lastPaid: { on: day(-9), amount: euros(1815) },
  invoices: ["NK-0002", "NK-0001"].map((number, back) => ({
    number,
    date: day(-10 - back * 30),
    amount: 1815,
    currency: "eur",
    status: "paid",
    due: null,
  })),
};

/** One sent to pay within 14 days, one invoice unpaid 10 days past its due date. */
const late: BillingAccount = {
  ...paid,
  pays: { by: "invoice", daysToPay: 14 },
  open: { count: 1, amount: [euros(1815)] },
  overdue: { count: 1, amount: [euros(1815)], since: day(-10) },
  invoices: [
    {
      number: "NK-0003",
      date: day(-24),
      amount: 1815,
      currency: "eur",
      status: "overdue",
      due: day(-10),
    },
    ...paid.invoices,
  ],
};

/** Billing's figure labelled `label`: its value, then what it says under it. */
const figureOf = (root: Element, label: string): string[] => {
  const name = [
    ...root.querySelectorAll('[aria-label="Billing summary"] p'),
  ].find((element) => element.textContent === label);
  const figures = name?.parentElement?.nextElementSibling;
  return [...(figures?.children ?? [])].map((part) => part.textContent ?? "");
};

/** Acme's Contract tab and its overview, with `billing`. */
const opened = async (
  billing: Extract<ClientAdmin, { state: "answered" }>["billing"]
) => {
  const answers = {
    fetchClientGrid: [gridRow()],
    fetchClientAdmin: answeredAdmin({ billing }),
  };
  const contract = await openAdmin(
    "/organizations/acme/details?tab=contract",
    answers
  );
  const contractText = contract.main();
  const billingPart = contract.container.querySelector(
    'section[aria-labelledby="contract-billing"]'
  );
  const invoices = contract.container.querySelector(
    'section[aria-labelledby="contract-invoices"]'
  );
  const lines = Object.fromEntries(
    ["Stripe customer", "Payment method"].map((label) => [
      label,
      billingPart === null ? undefined : lineOf(billingPart, label),
    ])
  );
  const figures = Object.fromEntries(
    ["Open", "Overdue", "Last paid", "Next invoice"].map((label) => [
      label,
      figureOf(contract.container, label),
    ])
  );
  const opens = [...contract.container.querySelectorAll("a")].some(
    (link) => link.getAttribute("href") === paid.url
  );
  const field = contract.container.querySelector<HTMLInputElement>(
    'input[name="customerId"]'
  );
  const overview = await openAdmin("/organizations/acme", answers);
  return {
    contract: contractText,
    lines,
    figures,
    opens,
    invoices: invoices?.textContent ?? null,
    field: field === null ? null : field.value,
    overview: overview.main(),
  };
};

describe("an organization's billing, as Stripe's answer reads", () => {
  it("shows a linked company's customer, how it pays, what it paid last and its next invoice, all paid, and nothing that needs Grasp", async () => {
    const { contract, lines, figures, opens, invoices, overview } =
      await opened({
        state: "read",
        customerId,
        account: paid,
      });

    expect({
      line: contract.includes("All invoices paid."),
      lines,
      figures,
      opens,
      invoices: ["NK-0002", "NK-0001"].map((number) =>
        invoices?.includes(number)
      ),
      inStripe: invoices?.includes("Latest 2 from Stripe. All invoices paid."),
      notConnected: contract.includes("Stripe is not connected"),
      needs: overview.includes("overdue"),
      // Its account at a glance, on its overview.
      atAGlance: overview.includes("All invoices paid."),
    }).toStrictEqual({
      line: true,
      lines: {
        // The link says it opens a new tab, as Damsko's Link to another site does.
        "Stripe customer": "Noordkade B.V. (opens in a new tab)",
        "Payment method": "Automatic charge via Stripe",
      },
      figures: {
        Open: ["None", "No open invoices"],
        Overdue: ["None", "No overdue invoices"],
        "Last paid": ["€1,815.00", formatDate(day(-9))],
        "Next invoice": ["€1,500.00", `${formatDate(day(20))}, before tax`],
      },
      opens: true,
      invoices: [true, true],
      inStripe: true,
      notConnected: false,
      needs: false,
      atAGlance: true,
    });
  });

  it.each([
    {
      what: "has none yet",
      invoices: [],
      line: "No invoices yet.",
      listed: "No invoices yet.",
    },
    {
      what: "had one written off",
      invoices: paid.invoices.map((invoice, at) =>
        at === 0 ? { ...invoice, status: "uncollectible" as const } : invoice
      ),
      line: "No open invoices.",
      listed: "Latest 2 from Stripe. No open invoices.",
    },
  ])(
    "never says every invoice is paid for a company that $what",
    async ({ invoices, line, listed }) => {
      const page = await opened({
        state: "read",
        customerId,
        account: { ...paid, invoices },
      });

      expect({
        line: page.contract.includes(line),
        listed: page.invoices?.includes(listed),
        atAGlance: page.overview.includes(line),
        allPaid: `${page.contract}${page.overview}`.includes("invoices paid"),
      }).toStrictEqual({
        line: true,
        listed: true,
        atAGlance: true,
        allPaid: false,
      });
    }
  );

  it("lists an overdue invoice in the sidebar's Inbox, leading to the Contract tab", async () => {
    const acme = gridRow();
    const { container } = await openAdmin("/", {
      fetchClientGrid: [acme],
      fetchClientSummaries: [
        answeredSummary({
          client: acme,
          billing: { state: "read", account: { overdue: late.overdue } },
        }),
      ],
    });
    const inbox = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((tab) => tab.textContent?.includes("Inbox"));
    await act(() => {
      inbox?.click();
    });
    await settle();
    const overdue = [
      ...container.querySelectorAll('[data-slot="sidebar"] a'),
    ].find((link) => link.textContent?.includes("Overdue invoices"));

    expect(overdue?.getAttribute("href")).toBe(
      `/organizations/${acme.id}/details?tab=contract`
    );
  });

  it("lists an overdue invoice of an organization whose core has no summary this admin reads, or didn't answer, beside its update, reading no snapshot", async () => {
    const older = gridRow({ id: "older", name: "Older" });
    const down = gridRow({ id: "down", name: "Down" });
    const unread = gridRow({ id: "unread", name: "Unread" });
    const overdue = {
      state: "read",
      account: { overdue: late.overdue },
    } as const;
    const { container, calls } = await openAdmin("/inbox", {
      fetchClientGrid: [older, down, unread],
      fetchClientSummaries: [
        { client: older, state: "older", billing: overdue },
        { client: down, state: "unreachable", billing: overdue },
        {
          client: unread,
          state: "older",
          billing: { state: "unread", error: "no_answer" },
        },
      ],
    });
    const links = Array.from(
      container.querySelectorAll("main tbody a"),
      (link) => link.getAttribute("href")
    );
    const main = container.querySelector("main")?.textContent ?? "";

    expect({
      links: links.toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
      missing: main.includes("overdue invoices may be missing"),
      snapshots: calls.filter(({ fn }) => fn.startsWith("fetchClientAdmin"))
        .length,
    }).toStrictEqual({
      links: [
        "/organizations/down/details?tab=contract",
        "/organizations/older/details?tab=contract",
        "/organizations/older/setup",
        "/organizations/unread/setup",
      ],
      missing: true,
      snapshots: 0,
    });
  });

  it("never says nothing needs Grasp while Stripe can't be read, in the Inbox or on Home", async () => {
    const acme = gridRow();
    const { container, main } = await openAdmin("/", {
      fetchClientGrid: [acme],
      fetchClientSummaries: [
        answeredSummary({
          client: acme,
          billing: { state: "unread", error: "no_answer" },
        }),
      ],
    });
    const home = main();
    const inbox = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((tab) => tab.textContent?.includes("Inbox"));
    await act(() => {
      inbox?.click();
    });
    await settle();
    const sidebar =
      container.querySelector('[data-slot="sidebar"]')?.textContent ?? "";

    expect({
      inbox: {
        note: sidebar.includes(
          "Stripe couldn’t be reached, so overdue invoices may be missing."
        ),
        nothing: sidebar.includes("Nothing needs Grasp"),
      },
      home: {
        unread: home.includes("Stripe couldn’t be reached"),
        missing: home.includes("overdue invoices may be missing"),
        nothing: [
          "Nothing needs attention",
          "Nothing needs Grasp",
          "No action needed",
        ].filter((claim) => home.includes(claim)),
      },
    }).toStrictEqual({
      inbox: { note: true, nothing: false },
      home: { unread: true, missing: true, nothing: [] },
    });
  });

  it("shows an overdue invoice in Billing and among what needs Grasp", async () => {
    const { contract, lines, figures, invoices, overview } = await opened({
      state: "read",
      customerId,
      account: late,
    });

    expect({
      line: contract.includes("1 invoice overdue (€1,815.00 total)."),
      pays: lines["Payment method"],
      open: figures.Open,
      overdue: figures.Overdue,
      invoice: /NK-0003.*?Overdue/su.test(invoices ?? ""),
      need: overview.includes(
        `1 invoice overdue (€1,815.00), due ${formatDate(day(-10))}.`
      ),
    }).toStrictEqual({
      line: true,
      pays: "Invoice, due within 14 days",
      open: ["€1,815.00", "1 invoice"],
      overdue: ["€1,815.00", `Due since ${formatDate(day(-10))}`],
      invoice: true,
      need: true,
    });
  });

  it("says a company not linked yet isn't, offers to link it, and shows no invoices", async () => {
    const { contract, field, invoices } = await opened({ state: "not_linked" });

    expect({
      line: contract.includes(
        "Not linked to a Stripe customer yet. Enter the customer ID below to load billing details."
      ),
      form: field,
      invoices,
    }).toStrictEqual({ line: true, form: "", invoices: null });
  });

  it("says Stripe isn't connected, keeps the customer it is linked to, and says nothing is overdue", async () => {
    const { contract, field, overview } = await opened({
      state: "not_connected",
      customerId,
    });

    expect({
      line: contract.includes(
        "Stripe is not connected yet. Add STRIPE_RESTRICTED_KEY to the stage’s 1Password Environment, then run Deploy platform."
      ),
      linkedTo: field,
      overdue: overview.includes("overdue"),
    }).toStrictEqual({ line: true, linkedTo: customerId, overdue: false });
  });
});
