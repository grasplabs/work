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
// ticket queue, a stock list), named in any of the product's languages and
// worded in the page's; rows must differ, so a table or a chart drawn from
// them looks like the App in use; and the same declaration must always give
// the same answer, so a picture changes only with the App's code.

/** A list of `row`s, as a query declares it returns one. */
const listOf = (row: Record<string, AnySchema>): ValueDescriptor =>
  descriptorOf(v.array(v.object(row)));

const invoices = listOf({
  invoiceNumber: v.string(),
  customer: v.string(),
  amount: v.number(),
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
});

const stock = listOf({
  sku: v.string(),
  product: v.string(),
  quantity: v.number().integer(),
  unit: v.string(),
  warehouse: v.string(),
  price: v.number(),
});

/** An invoice list as an App in each language names it. */
const invoicesIn = {
  de: listOf({
    rechnungsnummer: v.string(),
    kunde: v.string(),
    betrag: v.number(),
    faelligAm: v.string(),
    status: v.string(),
    beschreibung: v.string(),
    mitarbeiter: v.string(),
  }),
  nl: listOf({
    factuurnummer: v.string(),
    klant: v.string(),
    bedrag: v.number(),
    vervaldatum: v.string(),
    status: v.string(),
    omschrijving: v.string(),
    medewerker: v.string(),
  }),
  es: listOf({
    numeroFactura: v.string(),
    cliente: v.string(),
    importe: v.number(),
    fechaVencimiento: v.string(),
    estado: v.string(),
    descripcion: v.string(),
    empleado: v.string(),
  }),
  fr: listOf({
    numeroFacture: v.string(),
    client: v.string(),
    montant: v.number(),
    dateEcheance: v.string(),
    statut: v.string(),
    description: v.string(),
    employe: v.string(),
  }),
};

type Language = keyof typeof samples.localized;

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

/** Each field's values down the rows of `name`'s answer in `language`. */
const columns = (
  name: string,
  descriptor: ValueDescriptor,
  language = "en"
) => {
  const rows = rowsOf(standInAnswer(name, descriptor, language));
  return (field: string): JsonValue[] => rows.map((row) => row[field] ?? null);
};

/** A category's samples in `language`, or the one set every language shares. */
const samplesOf = (category: string, language: Language): readonly string[] => {
  const shared: Readonly<Record<string, readonly string[]>> = samples.neutral;
  const own: Readonly<Record<string, readonly string[]>> =
    samples.localized[language];
  return shared[category] ?? own[category] ?? [];
};

/** Whether every one of `values` is among `category`'s samples in `language`. */
const from = (
  values: readonly JsonValue[],
  category: string,
  language: Language = "en"
): boolean =>
  values.length > 0 &&
  values.every(
    (value) =>
      typeof value === "string" && samplesOf(category, language).includes(value)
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
  test("answers each App's lists as their declarations allow, the same every time", () => {
    const contracts = {
      invoices,
      pipeline,
      leave,
      tickets,
      stock,
      ...invoicesIn,
    };
    const answers = () =>
      Object.entries(contracts).map(([name, descriptor]) =>
        standInAnswer(name, descriptor, "en")
      );
    const first = answers();

    expect({
      valid: Object.entries(contracts).map(([name, descriptor], at) => [
        name,
        passes(descriptor, first[at]),
      ]),
      same: answers(),
    }).toStrictEqual({
      valid: Object.keys(contracts).map((name) => [name, true]),
      same: first,
    });
  });

  test("fills an invoice list, a pipeline, a leave planner, a ticket queue and a stock list as each", () => {
    const invoice = columns("invoices.list", invoices);
    const deal = columns("deals.list", pipeline);
    const absence = columns("leave.list", leave);
    const ticket = columns("tickets.list", tickets);
    const item = columns("stock.list", stock);

    expect({
      invoices: {
        numbers: like(invoice("invoiceNumber"), /^INV-\d{4}$/u),
        customers: from(invoice("customer"), "company"),
        distinctCustomers: distinct(invoice("customer")),
        amounts: within(invoice("amount"), 25, 5000),
        distinctAmounts: distinct(invoice("amount")),
        currencies: from(invoice("currency"), "currency"),
        dueDates: like(invoice("dueDate"), isoDate),
        terms: from(invoice("paymentTerms"), "paymentTerms"),
        statuses: invoice("status"),
        vat: within(invoice("vat"), 0, 21),
      },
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
      },
      stock: {
        skus: like(item("sku"), /^SKU-\d{4}$/u),
        products: from(item("product"), "product"),
        quantities: within(item("quantity"), 1, 40),
        distinctQuantities: distinct(item("quantity")),
        units: from(item("unit"), "unit"),
        warehouses: from(item("warehouse"), "warehouse"),
        prices: within(item("price"), 25, 5000),
      },
    }).toStrictEqual({
      invoices: {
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
      },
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
      },
      stock: {
        skus: true,
        products: true,
        quantities: true,
        distinctQuantities: true,
        units: true,
        warehouses: true,
        prices: true,
      },
    });
  });

  test("reads an App's field names in German, Dutch, Spanish and French, and words its rows in the page's language", () => {
    const filled = (language: "de" | "nl" | "es" | "fr") => {
      const column = columns("invoices.list", invoicesIn[language], language);
      const [number, customer, amount, due, state, text, person] = Object.keys(
        rowsOf(
          standInAnswer("invoices.list", invoicesIn[language], language)
        )[0] ?? {}
      );
      return {
        numbers: like(column(number ?? ""), /^INV-\d{4}$/u),
        customers: from(column(customer ?? ""), "company", language),
        amounts: within(column(amount ?? ""), 25, 5000),
        dueDates: like(column(due ?? ""), isoDate),
        statuses: from(column(state ?? ""), "status", language),
        distinctStatuses: distinct(column(state ?? "")),
        descriptions: from(column(text ?? ""), "description", language),
        people: from(column(person ?? ""), "fullName", language),
      };
    };
    const every = {
      numbers: true,
      customers: true,
      amounts: true,
      dueDates: true,
      statuses: true,
      distinctStatuses: true,
      descriptions: true,
      people: true,
    };

    expect({
      de: filled("de"),
      nl: filled("nl"),
      es: filled("es"),
      fr: filled("fr"),
    }).toStrictEqual({ de: every, nl: every, es: every, fr: every });
  });

  test("words a page in a language it has no samples of in English", () => {
    const status = columns("invoices.list", invoicesIn.fr, "pt")("statut");

    expect(from(status, "status", "en")).toBeTruthy();
  });

  test("answers nothing for a function that declares nothing", () => {
    expect(standInAnswer("notes.count", null, "en")).toBeNull();
  });
});
