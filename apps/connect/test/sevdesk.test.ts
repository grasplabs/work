import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { connections } from "../src/db/schema.ts";
import { classesNow, outcome, someone } from "./connect.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, outputOf, toolError } from "./tool-calls.ts";

// sevdesk (packages/connectors/sevdesk), its API faked as its spec
// describes it: one API token, sent as it is in the Authorization header,
// lists paged by an offset and a limit the spec documents once for all of
// them, and each object naming the company it belongs to. Nothing here
// has met the real API.

const host = "my.sevdesk.de";
const token = "0123456789abcdef0123456789abcdef";

/**
 * Each token's company. Another company's connection is another
 * connection: one the vendor has asked to slow down is paused for a while.
 */
const companies = new Map([
  [token, "4711"],
  ["fedcba9876543210fedcba9876543210", "4712"],
]);

/** The company's contacts: five, so pages of two end with a short one. */
const contacts = Array.from({ length: 5 }, (_, index) => ({
  id: String(index + 1),
  objectName: "Contact",
}));

/** The check account every sevdesk setup comes with, naming its company. */
const baseAccount = (company: string) => ({
  id: "1",
  objectName: "CheckAccount",
  sevClient: { id: company, objectName: "SevClient" },
});

/** What the vendor answers instead, while a test sets it. */
let instead: (() => Response) | undefined;

const count = (value: string | null, fallback: number): number =>
  value === null ? fallback : Number(value);

fakeProviders();

const internet = fakeInternet((request, url) => {
  const company = companies.get(request.headers.get("authorization") ?? "");
  if (url.hostname !== host || company === undefined) {
    return json({ error: { message: "Authentication required" } }, 401);
  }
  if (instead !== undefined) {
    return instead();
  }
  if (url.pathname === "/api/v1/CheckAccount") {
    return json({ objects: [baseAccount(company)] });
  }
  const one = /^\/api\/v1\/Contact\/(?<id>\d+)$/u.exec(url.pathname)?.groups
    ?.id;
  if (one !== undefined) {
    return json({ objects: [{ id: one, objectName: "Contact" }] });
  }
  const offset = count(url.searchParams.get("offset"), 0);
  const limit = count(url.searchParams.get("limit"), 1000);
  return json({ objects: contacts.slice(offset, offset + limit) });
});

const answering = async <Answer>(
  answer: () => Response,
  run: () => Promise<Answer>
): Promise<Answer> => {
  instead = answer;
  try {
    return await run();
  } finally {
    instead = undefined;
  }
};

const connect = async (key = token) => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sevdesk",
    scope: "shared",
    key,
  });
  return { id: connectionId, person };
};

/** What left connect: each request's method, address and Authorization. */
const sent = () =>
  internet.sent.map(({ method, host: to, path, headers }) => [
    `${method} https://${to}${path}`,
    headers.authorization,
  ]);

/**
 * Every tool it makes, by name: a regeneration that adds one, which may do
 * more than read, fails here until someone has looked at it.
 */
const toolNames = [
  "AccountingContact.get",
  "AccountingContact.list",
  "CheckAccount.get",
  "CheckAccount.getBalanceAtDate.getBalanceAtDate",
  "CheckAccount.list",
  "CheckAccountTransaction.get",
  "CheckAccountTransaction.list",
  "CommunicationWay.get",
  "CommunicationWay.list",
  "CommunicationWayKey.list",
  "Contact.Factory.findContactsByCustomFieldValue",
  "Contact.get",
  "Contact.getTabsItemCount.getContactTabsItemCountById",
  "Contact.list",
  "ContactAddress.get",
  "ContactAddress.list",
  "ContactCustomField.get",
  "ContactCustomField.list",
  "CreditNote.get",
  "CreditNote.list",
  "CreditNotePos.list",
  "DocServer.getLetterpapersWithThumb.getLetterpapersWithThumb",
  "DocServer.getTemplatesWithThumb.getTemplates",
  "Order.get",
  "Order.getDiscounts",
  "Order.getPositions.list",
  "Order.getRelatedObjects",
  "Order.list",
  "OrderPos.get",
  "OrderPos.list",
  "Part.get",
  "Part.getStock.partGetStock",
  "Part.list",
  "ReceiptGuidance.forAccountNumber",
  "ReceiptGuidance.forAllAccounts",
  "ReceiptGuidance.forExpense",
  "ReceiptGuidance.forRevenue",
  "Tag.get",
  "Tag.list",
  "TagRelation.list",
  "Textparser.fetchDictionaryEntriesByType.list",
  "Tools.bookkeepingSystemVersion.bookkeepingSystemVersion",
  "Voucher.get",
  "Voucher.list",
  "VoucherPos.list",
];

/** The GETs it makes no tools of (src/index.ts says why). */
const notReads = [
  "CreditNote.sendByWithRender.sendCreditNoteByPrinting",
  "CreditNote.getPdf.creditNoteGetPdf",
  "Order.getPdf.orderGetPdf",
  "Export.datevCSV.list",
  "Export.createDatevCsvZipExportJob.exportDatevCSV",
  "Export.createDatevXmlZipExportJob.exportDatevXML",
  "Progress.generateDownloadHash",
  "Progress.getProgress",
  "ExportJob.jobDownloadInfo",
  "Contact.Factory.getNextCustomerNumber.getNextCustomerNumber",
  "Contact.Mapper.checkCustomerNumberAvailability.contactCustomerNumberAvailabilityCheck",
];

describe("sevdesk", () => {
  it("signs in with the token alone, as the vendor takes it, and names the account by its company", async () => {
    internet.sent.length = 0;
    const connection = await connect();
    const stored = await drizzle(env.DB)
      .select({ account: connections.accountId })
      .from(connections)
      .where(eq(connections.id, connection.id));
    expect({ sent: sent(), stored }).toStrictEqual({
      sent: [[`GET https://${host}/api/v1/CheckAccount?limit=1`, token]],
      stored: [{ account: "4711" }],
    });
  });

  it("walks a list by offset and limit to its end, asking for the offset each page before it answered", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const first = await outputOf(
      callTool(connection, "Contact.list", { limit: 2 })
    );
    const second = await outputOf(
      callTool(connection, "Contact.list", { offset: 2, limit: 2 })
    );
    const last = await outputOf(
      callTool(connection, "Contact.list", { offset: 4, limit: 2 })
    );
    expect({ pages: [first, second, last], sent: sent() }).toStrictEqual({
      pages: [
        { items: contacts.slice(0, 2), next: 2 },
        { items: contacts.slice(2, 4), next: 4 },
        { items: contacts.slice(4), next: null },
      ],
      sent: [0, 2, 4].map((offset) => [
        `GET https://${host}/api/v1/Contact?offset=${offset}&limit=2`,
        token,
      ]),
    });
  });

  it("reads one record at its own path", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const answered = await outputOf(
      callTool(connection, "Contact.get", { contactId: 7 })
    );
    expect({ answered, sent: sent() }).toStrictEqual({
      answered: { objects: [{ id: "7", objectName: "Contact" }] },
      sent: [[`GET https://${host}/api/v1/Contact/7`, token]],
    });
  });

  it("keeps no token the vendor refuses, nor one whose company it can't name", async () => {
    const refused = await outcome(connect("ffffffffffffffffffffffffffffffff"));
    const unnamed = await answering(
      () => json({ objects: [] }),
      async () => await outcome(connect())
    );
    expect({ refused, unnamed }).toStrictEqual({
      refused: "connection.provider_refused",
      // What a person reads for it is the platform's own, as for a token
      // refused: it didn't finish at the service.
      unnamed: "connection.provider_refused",
    });
  });

  it("says the token was refused, or to try again once the vendor's limit has passed", async () => {
    const connection = await connect("fedcba9876543210fedcba9876543210");
    const list = async () =>
      await toolError(callTool(connection, "Contact.list", {}));
    const refused = await answering(
      () => json({ error: { message: "No" } }, 401),
      list
    );
    const limited = await answering(
      () => json({ error: { message: "Slow down" } }, 429),
      async () => await callTool(connection, "Contact.list", {}).catch(String)
    );
    expect(JSON.stringify(refused)).toContain("sevdesk refused access");
    expect(limited).toContain("Try again later");
  });

  it("has tools that read and none that write, send, export or touch an invoice", async () => {
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "sevdesk",
    });
    const names = tools.map(({ name }) => name);
    expect({
      names: names.toSorted(),
      notRead: tools
        .filter(({ readOnly }) => !readOnly)
        .map(({ name }) => name),
      left: notReads.filter((name) => names.includes(name)),
      invoices: names.filter((name) => /invoice/iu.test(name)),
    }).toStrictEqual({ names: toolNames, notRead: [], left: [], invoices: [] });
  });

  it("refuses an offset or a limit out of bounds, and an ID that isn't a number, before anything is sent", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const calls: [string, Record<string, number | string>][] = [
      ["Contact.list", { limit: 0 }],
      ["Contact.list", { limit: 1001 }],
      ["Contact.list", { offset: -1 }],
      ["Contact.get", { contactId: "seven" }],
    ];
    const ends = await Promise.all(
      calls.map(
        async ([action, input]) =>
          await outcome(callTool(connection, action, input))
      )
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: calls.map(() => "connect.action_failed"),
      sent: [],
    });
  });

  it("fails, and gives no page, where a list isn't one or isn't there", async () => {
    const connection = await connect();
    const ends = [
      await answering(
        () => json({ objects: "bad" }),
        async () => await outcome(callTool(connection, "Contact.list", {}))
      ),
      await answering(
        () => json({}),
        async () => await outcome(callTool(connection, "Contact.list", {}))
      ),
    ];
    expect(ends).toStrictEqual(ends.map(() => "connect.action_failed"));
  });

  it("refuses a tool it leaves out, and one Grasp never runs, sending nothing", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const ends = Object.fromEntries(
      await Promise.all(
        [
          "CreditNote.getPdf.creditNoteGetPdf",
          "Contact.create",
          "Invoice.list",
        ].map(async (action): Promise<[string, string]> => [
          action,
          await outcome(callTool(connection, action, {})),
        ])
      )
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: {
        "CreditNote.getPdf.creditNoteGetPdf": "connect.action_not_found",
        "Contact.create": "connect.action_not_found",
        "Invoice.list": "connect.never",
      },
      sent: [],
    });
  });
});
