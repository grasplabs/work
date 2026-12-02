import { describe, expect, test } from "vite-plus/test";

import { schemaFromDescriptor } from "../src/app/descriptor-text.ts";
import samples from "../src/app/stand-ins.json" with { type: "json" };
import { standInAnswer } from "../src/app/stand-ins.ts";
import { descriptorOf } from "../src/common/sealed-descriptors.ts";
import type {
  JsonValue,
  ValueDescriptor,
} from "../src/common/value-descriptor.ts";
import type { AnySchema } from "../src/common/value-schema.ts";
import { v } from "../src/common/values.ts";

// The made-up answers an App's picture is drawn from (stand-ins.ts): what a
// page reads when every query is answered from what it declares it
// returns. Each must pass that declaration, as the App's own client and
// pages expect; each field must look like what its name says it holds, in
// the Apps companies build (an invoice list, a pipeline, a leave planner, a
// ticket queue, a stock list), English or Dutch; rows must differ, so a
// table or a chart drawn from them looks like the App in use; and the same
// declaration must always give the same answer, so a picture changes only
// with the App's code.

/** A list of `row`s, as a query declares it returns one. */
const listOf = (row: Record<string, AnySchema>): ValueDescriptor =>
  descriptorOf(v.array(v.object(row)));

const invoices = listOf({
  invoiceNumber: v.string(),
  klant: v.string(),
  bedrag: v.number(),
  currency: v.string(),
  dueDate: v.string().date(),
  paymentTerms: v.string(),
  status: v.enum(["draft", "sent", "paid", "overdue"]),
  vat: v.number().integer(),
});

const pipeline = listOf({
  company: v.string(),
  contactName: v.string(),
  contactEmail: v.string().email(),
  phone: v.string(),
  stage: v.string(),
  probability: v.number().integer(),
  expectedRevenue: v.money(),
  industry: v.string(),
  city: v.string(),
});

const leave = listOf({
  employee: v.string(),
  department: v.string(),
  leave_type: v.string(),
  start_date: v.string(),
  end_date: v.string(),
  days: v.number().integer(),
  contract_type: v.string(),
  approved: v.boolean(),
});

const tickets = listOf({
  ticketNumber: v.string(),
  subject: v.string(),
  channel: v.string(),
  severity: v.string(),
  assignee: v.string(),
  createdAt: v.timestamp(),
  omschrijving: v.string(),
});

const stock = listOf({
  sku: v.string(),
  product: v.string(),
  quantity: v.number().integer(),
  unit: v.string(),
  warehouse: v.string(),
  price: v.number(),
  location: v.string(),
});

/** Whether `value` passes `descriptor`, as the App's client checks it. */
const passes = (descriptor: ValueDescriptor, value: unknown): boolean =>
  schemaFromDescriptor(JSON.stringify(descriptor))["~standard"].validate(value)
    .issues === undefined;

/** The answer's rows, each as a record of its fields. */
const rowsOf = (answer: JsonValue): Record<string, JsonValue>[] =>
  Array.isArray(answer)
    ? answer.flatMap((row) =>
        typeof row === "object" && row !== null && !Array.isArray(row)
          ? [row]
          : []
      )
    : [];

/** Each field's values down the rows of `name`'s answer. */
const columns = (name: string, descriptor: ValueDescriptor) => {
  const rows = rowsOf(standInAnswer(name, descriptor));
  return (field: string): JsonValue[] => rows.map((row) => row[field] ?? null);
};

/** Whether every one of `values` is among `category`'s samples. */
const from = (
  values: readonly JsonValue[],
  category: keyof typeof samples.strings
): boolean =>
  values.length > 0 &&
  values.every(
    (value) =>
      typeof value === "string" &&
      samples.strings[category].some((sample) => sample === value)
  );

/** Whether `values` are five, none the same as another. */
const distinct = (values: readonly JsonValue[]): boolean =>
  values.length === 5 &&
  new Set(values.map((value) => JSON.stringify(value))).size === 5;

/** Whether every one of `values` is a number from `low` to `high`. */
const within = (values: readonly JsonValue[], low: number, high: number) =>
  values.length > 0 &&
  values.every(
    (value) => typeof value === "number" && value >= low && value <= high
  );

/** Whether every one of `values` is text `pattern` matches. */
const like = (values: readonly JsonValue[], pattern: RegExp): boolean =>
  values.length > 0 &&
  values.every((value) => typeof value === "string" && pattern.test(value));

const isoDate = /^\d{4}-\d{2}-\d{2}$/u;

describe(standInAnswer, () => {
  test("answers each App's lists as their declarations allow, and the same every time", () => {
    const contracts = { invoices, pipeline, leave, tickets, stock };

    const first = Object.entries(contracts).map(([name, descriptor]) =>
      standInAnswer(name, descriptor)
    );
    const again = Object.entries(contracts).map(([name, descriptor]) =>
      standInAnswer(name, descriptor)
    );

    expect({
      valid: Object.entries(contracts).map(([name, descriptor], at) => [
        name,
        passes(descriptor, first[at]),
      ]),
      same: again,
    }).toStrictEqual({
      valid: Object.keys(contracts).map((name) => [name, true]),
      same: first,
    });
  });

  test("fills an invoice list as one, its Dutch field names too", () => {
    const column = columns("invoices.list", invoices);

    expect({
      numbers: like(column("invoiceNumber"), /^INV-\d{4}$/u),
      customers: from(column("klant"), "company"),
      distinctCustomers: distinct(column("klant")),
      amounts: within(column("bedrag"), 25, 5000),
      distinctAmounts: distinct(column("bedrag")),
      currencies: from(column("currency"), "currency"),
      dueDates: like(column("dueDate"), isoDate),
      terms: from(column("paymentTerms"), "paymentTerms"),
      statuses: column("status"),
      vat: within(column("vat"), 0, 21),
    }).toStrictEqual({
      numbers: true,
      customers: true,
      distinctCustomers: true,
      amounts: true,
      distinctAmounts: true,
      currencies: true,
      dueDates: true,
      terms: true,
      statuses: ["draft", "sent", "paid", "overdue", "draft"],
      vat: true,
    });
  });

  test("fills a sales pipeline, a leave planner, a ticket queue and a stock list as each", () => {
    const deal = columns("deals.list", pipeline);
    const absence = columns("leave.list", leave);
    const ticket = columns("tickets.list", tickets);
    const item = columns("stock.list", stock);

    expect({
      pipeline: {
        companies: from(deal("company"), "company"),
        contacts: from(deal("contactName"), "fullName"),
        emails: like(deal("contactEmail"), /@example\.com$/u),
        phones: from(deal("phone"), "phone"),
        stages: from(deal("stage"), "status"),
        probability: within(deal("probability"), 10, 90),
        revenue: distinct(deal("expectedRevenue")),
        industries: from(deal("industry"), "industry"),
        cities: from(deal("city"), "city"),
      },
      leave: {
        employees: from(absence("employee"), "fullName"),
        departments: from(absence("department"), "department"),
        types: from(absence("leave_type"), "leaveType"),
        starts: like(absence("start_date"), isoDate),
        days: within(absence("days"), 1, 25),
        contracts: from(absence("contract_type"), "contractType"),
        approved: absence("approved"),
      },
      tickets: {
        numbers: like(ticket("ticketNumber"), /^TCK-\d{4}$/u),
        subjects: from(ticket("subject"), "ticketSubject"),
        distinctSubjects: distinct(ticket("subject")),
        channels: from(ticket("channel"), "channel"),
        severities: from(ticket("severity"), "severity"),
        assignees: from(ticket("assignee"), "fullName"),
        descriptions: from(ticket("omschrijving"), "description"),
      },
      stock: {
        skus: like(item("sku"), /^SKU-\d{4}$/u),
        products: from(item("product"), "product"),
        quantities: within(item("quantity"), 1, 40),
        distinctQuantities: distinct(item("quantity")),
        units: from(item("unit"), "unit"),
        warehouses: from(item("warehouse"), "warehouse"),
        prices: within(item("price"), 25, 5000),
        locations: from(item("location"), "location"),
      },
    }).toStrictEqual({
      pipeline: {
        companies: true,
        contacts: true,
        emails: true,
        phones: true,
        stages: true,
        probability: true,
        revenue: true,
        industries: true,
        cities: true,
      },
      leave: {
        employees: true,
        departments: true,
        types: true,
        starts: true,
        days: true,
        contracts: true,
        approved: [true, false, true, false, true],
      },
      tickets: {
        numbers: true,
        subjects: true,
        distinctSubjects: true,
        channels: true,
        severities: true,
        assignees: true,
        descriptions: true,
      },
      stock: {
        skus: true,
        products: true,
        quantities: true,
        distinctQuantities: true,
        units: true,
        warehouses: true,
        prices: true,
        locations: true,
      },
    });
  });

  test("answers nothing for a function that declares nothing", () => {
    expect(standInAnswer("notes.count", null)).toBeNull();
  });
});
