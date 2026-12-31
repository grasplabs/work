import "@tanstack/react-start/server-only";
/**
 * What Grasp's Stripe holds on its customers, read from Stripe's REST API
 * (`https://api.stripe.com/v1`) with a restricted key that can read
 * customers, subscriptions and invoices and nothing else
 * (`STRIPE_RESTRICTED_KEY`, Secrets Store), as Attio is read with its key
 * (src/crm/attio.ts). Two reads: one customer in full, for its
 * organization's page; and every open invoice, a page of a hundred at a
 * time, for the lists of every organization, which read Stripe once
 * however many clients Grasp has, never once for each.
 *
 * Threat model: the key is the admin's alone. It is read from Secrets
 * Store on the server, sent only to Stripe's API as its bearer token, and
 * never logged, kept in D1 or sent to the browser. Two things keep this
 * read-only, each enough on its own: Stripe refuses anything the
 * restricted key isn't granted, and the admin only ever sends GETs. What
 * Stripe answers is untrusted: every answer is checked against what the
 * admin reads of it, and an invoice or subscription of any customer but
 * the one asked for is dropped, so one company is never shown another's.
 */
import { z } from "zod";

/** Stripe's API, which only ever gets this key. */
export const stripeApi = "https://api.stripe.com/v1";

/** How many of a customer's invoices are read, the newest first: two years of monthly ones. */
export const invoicesRead = 24;

/** The most a list of Stripe's holds in one page. */
const pageSize = 100;

/**
 * The most pages of open invoices read in one go: a thousand invoices.
 * Each page is a round trip after the one before, within the list's
 * deadline (a few seconds), and Grasp's clients each have one or two
 * open at a time, so a thousand is far past any real count. More than
 * that is never counted in part: it reads as not read (`too_many`).
 */
const pagesRead = 10;

/**
 * Why Stripe wasn't read, as a code: what is logged and shown, never an
 * answer's body.
 * - `refused`: Stripe turned the key away (401, 403);
 * - `not_found`: Stripe has no such customer, or it was deleted;
 * - `invalid_answer`: an answer isn't what Stripe's objects look like, or
 *   a list says more follow from no new invoice;
 * - `too_many`: more open invoices than the admin reads at once;
 * - `timeout`: no answer within the deadline;
 * - `no_answer`: the request failed otherwise, a rate limit too.
 */
export type StripeReadError =
  | "refused"
  | "not_found"
  | "invalid_answer"
  | "too_many"
  | "timeout"
  | "no_answer";

/** A Unix time, in seconds, as Stripe gives it. */
const unix = z.number().int();

const collectionMethod = z.enum(["charge_automatically", "send_invoice"]);

/** A reference to a customer: its id, or the customer itself where expanded. */
const customerRef = z.union([z.string(), z.object({ id: z.string() })]);

/** An invoice, as far as the admin reads it. */
const invoiceSchema = z.object({
  id: z.string(),
  customer: customerRef,
  number: z.string().nullish(),
  status: z.enum(["draft", "open", "paid", "uncollectible", "void"]).nullish(),
  created: unix,
  due_date: unix.nullish(),
  total: z.number().int(),
  amount_remaining: z.number().int(),
  currency: z.string(),
  /** Stripe has tried to collect it: for one it charges itself, that payment failed. */
  attempted: z.boolean().optional(),
  collection_method: collectionMethod.optional(),
  status_transitions: z.object({ paid_at: unix.nullish() }).nullish(),
});
export type StripeInvoice = z.output<typeof invoiceSchema>;

/** One item of a subscription: what it bills, and until when, where Stripe's API version puts it there. */
const subscriptionItemSchema = z.object({
  quantity: z.number().int().nullish(),
  current_period_end: unix.optional(),
  price: z
    .object({
      unit_amount: z.number().int().nullish(),
      currency: z.string(),
    })
    .nullish(),
});

/** A subscription, as far as the admin reads it. */
const subscriptionSchema = z.object({
  id: z.string(),
  customer: customerRef,
  status: z.string(),
  currency: z.string().optional(),
  collection_method: collectionMethod.optional(),
  days_until_due: z.number().int().nullish(),
  cancel_at_period_end: z.boolean().optional(),
  cancel_at: unix.nullish(),
  /** Where API versions before 2025-03-31 put it; later ones put it on each item. */
  current_period_end: unix.optional(),
  items: z.object({ data: z.array(subscriptionItemSchema) }).optional(),
});
export type StripeSubscription = z.output<typeof subscriptionSchema>;

/** A page of a list, as Stripe answers one. */
const listOf = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), has_more: z.boolean() });

/** A page of open invoices, as Stripe lists them. */
const invoicePage = listOf(invoiceSchema);

/** The customer, as far as the admin reads it, with its subscriptions that aren't cancelled. */
const customerSchema = z.object({
  id: z.string(),
  object: z.literal("customer"),
  name: z.string().nullish(),
  currency: z.string().nullish(),
  subscriptions: listOf(subscriptionSchema).nullish(),
});
export type StripeCustomer = z.output<typeof customerSchema>;

/** A customer Stripe deleted: what it answers for one by its id. */
const deletedCustomerSchema = z.looseObject({
  id: z.string(),
  deleted: z.literal(true),
});

/** What Stripe holds on one customer. */
export interface StripeRecords {
  customer: StripeCustomer;
  /** Its subscriptions that aren't cancelled, the newest first. */
  subscriptions: StripeSubscription[];
  /** Its latest invoices, the newest first. */
  invoices: StripeInvoice[];
  /** Every open invoice of it, however old. */
  open: StripeInvoice[];
}

/** Why a read stopped, carried up to the one place that answers it. */
class StripeError extends Error {
  readonly code: StripeReadError;

  constructor(code: StripeReadError) {
    super(code);
    this.name = "StripeError";
    this.code = code;
  }
}

const parsed = <T extends z.ZodType>(schema: T, data: unknown): z.output<T> => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new StripeError("invalid_answer");
  }
  return result.data;
};

/** A GET to Stripe's API at `path` with `query`: its JSON answer, or null for a 404. */
const get = async (
  key: string,
  path: string,
  query: Record<string, string>,
  signal: AbortSignal
): Promise<unknown> => {
  const response = await fetch(
    `${stripeApi}${path}?${new URLSearchParams(query).toString()}`,
    {
      headers: { authorization: `Bearer ${key}` },
      // A redirect isn't followed (Workers has no "error"): it isn't ok, so no answer.
      redirect: "manual",
      signal,
    }
  );
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new StripeError("refused");
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new StripeError("no_answer");
  }
  return await response.json().catch(() => {
    throw new StripeError("invalid_answer");
  });
};

/** The id a reference names. */
const idOf = (ref: z.output<typeof customerRef>): string =>
  typeof ref === "string" ? ref : ref.id;

/**
 * What `read` found, or why it stopped. Throws only when `signal` aborts,
 * so the caller can tell its deadline from a failure.
 */
const settled = async <T>(
  signal: AbortSignal,
  read: () => Promise<T>
): Promise<{ read: T } | { error: StripeReadError }> => {
  try {
    return { read: await read() };
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return { error: error instanceof StripeError ? error.code : "no_answer" };
  }
};

/** What reading a customer takes. */
export interface StripeReadOptions {
  /** The restricted key, from Secrets Store. */
  key: string;
  /** The customer to read, as linked by hand. */
  customerId: string;
  /** Stops the read: the caller's deadline. */
  signal: AbortSignal;
}

/** Every open invoice `of` narrows to (all of them, or one customer's), a page at a time. */
const openInvoices = async (
  key: string,
  signal: AbortSignal,
  of: { customer?: string }
): Promise<StripeInvoice[]> => {
  const open: StripeInvoice[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < pagesRead; page += 1) {
    const answer: z.output<typeof invoicePage> = parsed(
      invoicePage,
      // oxlint-disable-next-line no-await-in-loop -- each page's cursor is the one before's last invoice
      await get(
        key,
        "/invoices",
        {
          status: "open",
          limit: String(pageSize),
          ...of,
          ...(after === undefined ? {} : { starting_after: after }),
        },
        signal
      )
    );
    open.push(...answer.data.filter(({ status }) => status === "open"));
    const last: string | undefined = answer.data.at(-1)?.id;
    if (!answer.has_more) {
      return open;
    }
    // More follow, but from no new invoice: never counted in part.
    if (last === undefined || cursors.has(last)) {
      throw new StripeError("invalid_answer");
    }
    cursors.add(last);
    after = last;
  }
  throw new StripeError("too_many");
};

/**
 * Customer `customerId`'s records in Stripe, with its subscriptions, its
 * latest invoices and every open one, or why they weren't read. Throws only when
 * `signal` aborts.
 */
export const readStripeCustomer = async ({
  key,
  customerId,
  signal,
}: StripeReadOptions): Promise<
  { records: StripeRecords } | { error: StripeReadError }
> => {
  const read = await settled(signal, async (): Promise<StripeRecords> => {
    // All asked at once; the customer's answer is decided first, as Stripe
    // refuses the invoices of a customer it doesn't have (400).
    const [customerAnswer, invoicesAnswer, openAnswer] =
      await Promise.allSettled([
        get(
          key,
          `/customers/${encodeURIComponent(customerId)}`,
          { "expand[]": "subscriptions" },
          signal
        ),
        get(
          key,
          "/invoices",
          { customer: customerId, limit: String(invoicesRead) },
          signal
        ),
        openInvoices(key, signal, { customer: customerId }),
      ]);
    if (customerAnswer.status === "rejected") {
      throw customerAnswer.reason;
    }
    const answer = customerAnswer.value;
    if (answer === null || deletedCustomerSchema.safeParse(answer).success) {
      throw new StripeError("not_found");
    }
    const customer = parsed(customerSchema, answer);
    if (customer.id !== customerId) {
      throw new StripeError("not_found");
    }
    if (invoicesAnswer.status === "rejected") {
      throw invoicesAnswer.reason;
    }
    if (openAnswer.status === "rejected") {
      throw openAnswer.reason;
    }
    // Only what is the customer's own, whatever Stripe answered.
    const own = (each: { customer: z.output<typeof customerRef> }): boolean =>
      idOf(each.customer) === customerId;
    return {
      customer,
      subscriptions: (customer.subscriptions?.data ?? [])
        .filter(own)
        .filter(({ status }) => status !== "canceled"),
      invoices: parsed(invoicePage, invoicesAnswer.value)
        .data.filter(own)
        .toSorted((a, b) => b.created - a.created),
      open: openAnswer.value.filter(own),
    };
  });
  return "read" in read ? { records: read.read } : read;
};

/**
 * Every open invoice in Grasp's Stripe, of any customer, read a page at a
 * time, or why they weren't. Throws only when `signal` aborts.
 */
export const readOpenInvoices = async ({
  key,
  signal,
}: Omit<StripeReadOptions, "customerId">): Promise<
  { invoices: StripeInvoice[] } | { error: StripeReadError }
> => {
  const read = await settled(
    signal,
    async () => await openInvoices(key, signal, {})
  );
  return "read" in read ? { invoices: read.read } : read;
};
