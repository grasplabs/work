/**
 * How often the admin asks Stripe and Attio as Grasp gets more clients.
 * The frame reads every client's summary on each load, and the pages of
 * every organization (Ask Grasp, Apps asked for) and the admin's MCP every
 * client's snapshot: each a single Worker request, which Cloudflare allows
 * only so many requests out. What those lists show of Stripe is the same
 * one read for every client, and nothing of Attio, so that number mustn't
 * grow with the clients; an organization's own page reads its customer
 * and its company, for it alone.
 */
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import {
  setStoreSecret,
  useStoreSecrets,
} from "../../deployer/test/secrets-store.ts";
import { emptyAdminSnapshot } from "../../deployer/test/snapshots.ts";
import { setStripeCustomerFn } from "../src/billing/functions.ts";
import type { ListedAdmin } from "../src/clients/admin.ts";
import {
  fetchClientAdmin,
  fetchClientAdmins,
  fetchClientSummaries,
} from "../src/clients/org-functions.ts";
import type { ClientSummary } from "../src/clients/summary.ts";
import { setAttioCompanyFn } from "../src/crm/functions.ts";
import { attioValue, fakeAttio } from "./attio-fake.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";
import { daysFrom, fakeStripe } from "./stripe-fake.ts";

const token = "test-deployer-token-admin-outside-3b9d17";
/** Keys as Stripe and Attio make them; never real ones. */
const stripeKey = "rk_test_console_outside_fake_key_8e2a";
const attioKey = "attio-read-key-admin-outside-fake-5c0d";

const cloudflare = mockCloudflare(token);
mockAccess();
const stripe = fakeStripe(stripeKey);
const attio = fakeAttio(attioKey);

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };
const now = new Date();

/**
 * An active client whose core answers an empty snapshot, linked to a
 * customer in Stripe with one invoice 10 days overdue and to a company in
 * Attio with a person and a deal, as staff link them.
 */
const linkedClient = async (release: string): Promise<string> => {
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const { core } = await livePlacedClient(cloudflare, release, {
    id: clientId,
    name: `Noordkade ${clientId}`,
    signIn: null,
  });
  core.admin = emptyAdminSnapshot("Noordkade");
  const customerId = `cus_${clientId.replaceAll("-", "")}`;
  stripe.customers.set(customerId, {
    customer: { id: customerId, object: "customer", name: "Noordkade B.V." },
    subscriptions: [],
    invoices: [
      {
        id: `in_${clientId}`,
        object: "invoice",
        customer: customerId,
        number: "NK-0001",
        status: "open",
        created: daysFrom(now, -24),
        due_date: daysFrom(now, -10),
        total: 181_500,
        amount_remaining: 181_500,
        currency: "eur",
        collection_method: "send_invoice",
      },
    ],
  });
  const companyId = crypto.randomUUID();
  const person = crypto.randomUUID();
  const deal = crypto.randomUUID();
  attio.records.companies.set(companyId, {
    name: [attioValue.text("Noordkade Finance")],
    team: [attioValue.reference("people", person)],
    associated_deals: [attioValue.reference("deals", deal)],
  });
  attio.records.people.set(person, {
    name: [attioValue.personalName("Sanne", "de Wit")],
  });
  attio.records.deals.set(deal, {
    name: [attioValue.text("Noordkade pilot")],
  });
  await callServerFn(
    setStripeCustomerFn,
    { clientId, customerId },
    { email: staff.email }
  );
  await callServerFn(
    setAttioCompanyFn,
    { clientId, recordId: companyId },
    { email: staff.email }
  );
  return clientId;
};

/** How many requests reached Stripe and Attio while `read` ran. */
const outsideRequests = async (
  read: () => Promise<unknown>
): Promise<{ stripe: number; attio: number }> => {
  const before = { stripe: stripe.requests, attio: attio.requests };
  await read();
  return {
    stripe: stripe.requests - before.stripe,
    attio: attio.requests - before.attio,
  };
};

/** The frame's read of every client's summary, as the staff member. */
const summaries = async (): Promise<ClientSummary[]> =>
  await callServerFn(fetchClientSummaries, undefined, { email: staff.email });

/** A page of every organization's read of every client's snapshot, as the staff member. */
const snapshots = async (): Promise<ListedAdmin[]> =>
  await callServerFn(fetchClientAdmins, undefined, { email: staff.email });

/** Each read of every client, as the frame and the pages of every organization ask it. */
const everyRead = async () => ({
  summaries: await outsideRequests(summaries),
  snapshots: await outsideRequests(snapshots),
});

/**
 * How many of client `clientId`'s invoices a list says are overdue, or why
 * it says none: its billing's state, or its own when its core didn't answer.
 */
const overdueAt = (
  entries: readonly (ClientSummary | ListedAdmin)[],
  clientId: string
): number | string | undefined => {
  const entry = entries.find(({ client }) => client.id === clientId);
  if (entry?.state !== "answered") {
    return entry?.state;
  }
  return entry.billing.state === "read"
    ? entry.billing.account.overdue.count
    : entry.billing.state;
};

describe("what the admin asks Stripe and Attio as Grasp gets more clients", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
    await setStoreSecret(
      env.STRIPE_RESTRICTED_KEY,
      "STRIPE_RESTRICTED_KEY",
      stripeKey
    );
    await setStoreSecret(env.ATTIO_READ_KEY, "ATTIO_READ_KEY", attioKey);
  });

  it("asks Stripe as often and Attio never for every organization, with two clients or five", async () => {
    const release = await placedRelease("feat(core): outside reads");
    await linkedClient(release);
    await linkedClient(release);
    const withTwo = await everyRead();
    await Promise.all([1, 2, 3].map(async () => await linkedClient(release)));
    const withFive = await everyRead();

    expect({ withTwo, withFive }).toStrictEqual({
      withTwo: {
        summaries: { stripe: 1, attio: 0 },
        snapshots: { stripe: 1, attio: 0 },
      },
      withFive: {
        summaries: { stripe: 1, attio: 0 },
        snapshots: { stripe: 1, attio: 0 },
      },
    });
  });

  it("counts each client's overdue invoice from that one read", async () => {
    const release = await placedRelease("feat(core): outside overdue");
    const one = await linkedClient(release);
    const other = await linkedClient(release);
    const paid = await linkedClient(release);
    for (const held of stripe.customers.values()) {
      if (held.invoices.some(({ id }) => id === `in_${paid}`)) {
        held.invoices = [];
      }
    }

    const [listed, read] = [await summaries(), await snapshots()];

    expect(
      [one, other, paid].map((clientId) => [
        overdueAt(listed, clientId),
        overdueAt(read, clientId),
      ])
    ).toStrictEqual([
      [1, 1],
      [1, 1],
      [0, 0],
    ]);
  });

  it("still lists every organization while Stripe is down, saying its billing isn't read", async () => {
    const release = await placedRelease("feat(core): outside down");
    const clientId = await linkedClient(release);
    stripe.down = true;

    const [listed, read] = [await summaries(), await snapshots()];

    expect([
      overdueAt(listed, clientId),
      overdueAt(read, clientId),
    ]).toStrictEqual(["unread", "unread"]);
  });

  it("reads one organization's customer and company for its own page, and no other's", async () => {
    const release = await placedRelease("feat(core): outside page");
    const clientId = await linkedClient(release);
    await linkedClient(release);
    const paths: string[] = [];
    const before = attio.paths.length;

    const asked = await outsideRequests(
      async () =>
        await callServerFn(
          fetchClientAdmin,
          { clientId },
          { email: staff.email }
        )
    );
    paths.push(...attio.paths.slice(before));

    expect({
      stripe: asked.stripe > 0,
      // Its company, its person and its deal, the deal's owners, its calls.
      attio: asked.attio > 0,
      companies: paths.filter((path) => path.includes("/companies/records/"))
        .length,
    }).toStrictEqual({ stripe: true, attio: true, companies: 1 });
  });
});
