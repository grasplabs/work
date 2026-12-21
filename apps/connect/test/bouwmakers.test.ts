import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { connectorCredentialFor } from "../src/tokens.ts";
import { classesNow, outcome, someone } from "./connect.ts";
import { egressProps } from "./connectors-harness.ts";
import { fakeInternet, json } from "./internet.ts";
import { callTool, outputOf, toolError } from "./tool-calls.ts";

// Bouwmakers (packages/connectors/bouwmakers), its API faked as its spec
// describes it: an address per customer, a key and its secret joined in one
// header, the customer's company in another, and the caller's name. How
// such a sign-in fails is field-sign-in.test.ts's; here, that this
// connector's own says what the vendor asks for. Nothing here has met the
// real API.

const template = "{company}.bouwmakers.nl";
const host = "acme.bouwmakers.nl";
const fields = { companyId: "3", apiKey: "a-key", apiSecret: "a-secret" };
const signedIn = {
  "api-key": btoa("a-key:a-secret"),
  "company-id": "3",
  "user-agent": "Grasp (joingrasp.com)",
};

const projects = [{ id: 12, description: "Roof" }];

/** The lists of payment records it offers, each a GET of its collection. */
const paymentLists = [
  "salesinvoices.list",
  "purchaseorders.list",
  "purchaseorderlines.list",
  "purchaseorderreceiptlines.list",
  "purchaseorderinvoicematching.list",
  "purchaseinvoices.list",
  "purchaseinvoicelines.list",
  "purchaseinvoiceapprovals.list",
];

/** The reads of one invoice it offers, each at /<collection>/id/{id}. */
const invoiceReads = ["salesinvoices.id.get", "purchaseinvoices.id.get"];

/** The status the vendor answers instead, while a test sets it. */
let refusing: number | undefined;

const internet = fakeInternet((request, url) => {
  if (refusing !== undefined) {
    return json({ success: false, message: "No" }, refusing);
  }
  if (
    url.hostname !== host ||
    request.headers.get("api-key") !== signedIn["api-key"]
  ) {
    return json({ success: false, message: "Unauthorized" }, 401);
  }
  if (url.pathname === "/api/v1/companies") {
    return json({ result: [{ id: 3 }] });
  }
  const one = /\/id\/(?<id>\d+)$/u.exec(url.pathname)?.groups?.id;
  if (one !== undefined) {
    return json({ result: { id: Number(one) } });
  }
  return json({
    result: url.searchParams.get("current_page") === "2" ? [] : projects,
  });
});

const refusingWith = async <Answer>(
  status: number,
  run: () => Promise<Answer>
): Promise<Answer> => {
  refusing = status;
  try {
    return await run();
  } finally {
    refusing = undefined;
  }
};

const connect = async ({
  person = someone("admin"),
  at = host,
  companyId = fields.companyId,
}: { person?: ConnectionPerson; at?: string; companyId?: string } = {}) => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "bouwmakers",
    scope: "shared",
    fields: { ...fields, companyId },
    hosts: { [template]: at },
  });
  return { id: connectionId, person };
};

describe("Bouwmakers", () => {
  it("lists a customer's records at the customer's own address alone, by page and filter, with the headers the vendor asks for", async () => {
    const connection = await connect();
    const first = await outputOf(
      callTool(connection, "projects.list", {
        limit: "50",
        last_update_date_from: "01-12-2026",
      })
    );
    const last = await outputOf(
      callTool(connection, "projects.list", { current_page: "2" })
    );
    expect({
      first,
      last,
      sent: internet.sent.map(({ method, host: to, path, headers }) => ({
        request: `${method} https://${to}${path}`,
        headers: Object.fromEntries(
          Object.keys(signedIn).map((name) => [name, headers[name]])
        ),
      })),
    }).toStrictEqual({
      first: { items: projects, next: "2" },
      last: { items: [], next: null },
      sent: [
        "companies",
        "projects?limit=50&last_update_date_from=01-12-2026",
        "projects?current_page=2",
      ].map((path) => ({
        request: `GET https://${host}/api/v1/${path}`,
        headers: signedIn,
      })),
    });
  });

  it("connects at one name under the vendor's domain only", async () => {
    const addresses = [
      "bouwmakers.nl",
      "a.b.bouwmakers.nl",
      "acme.evil.test",
      "evil.test/.bouwmakers.nl",
      "acme",
    ];
    const ends = await Promise.all(
      addresses.map(async (at) => await outcome(connect({ at })))
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: addresses.map(() => "connection.host_invalid"),
      sent: [],
    });
  });

  it("sends nothing to another customer's address, or any other host", async () => {
    const { id } = await connect();
    internet.sent.length = 0;
    const { credential, connectionHosts } = await connectorCredentialFor(
      env,
      id
    );
    const egress = exports.ConnectorEgress({
      props: egressProps({
        connector: "bouwmakers",
        connectionId: id,
        hosts: [template],
        credentialHosts: [template],
        connectionHosts,
        routes: [{ method: "GET", host: template, path: "/api/v1/projects" }],
        credential,
      }),
    });
    const statuses = await Promise.all(
      ["globex.bouwmakers.nl", "apidocs.bouwmakers.nl", "evil.test"].map(
        async (name) => {
          const { status } = await egress.fetch(
            `https://${name}/api/v1/projects`
          );
          return status;
        }
      )
    );
    expect({ statuses, sent: internet.sent }).toStrictEqual({
      statuses: [403, 403, 403],
      sent: [],
    });
  });

  it("says the key was refused, or to try again once the vendor's limit has passed", async () => {
    const connection = await connect({ companyId: "4" });
    const list = async () =>
      await toolError(callTool(connection, "projects.list", {}));
    const refused = await refusingWith(401, list);
    const limited = await refusingWith(
      429,
      async () => await callTool(connection, "projects.list", {}).catch(String)
    );
    expect(JSON.stringify(refused)).toContain("Bouwmakers refused access");
    expect(limited).toContain("Try again later");
  });

  it("reads sales and purchase invoices, purchase orders and their lines, receipts, matching and approvals, each at its own path", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const answers = await Promise.all(
      paymentLists.map(
        async (action) => await outputOf(callTool(connection, action, {}))
      )
    );
    expect({
      answers,
      sent: internet.sent.map(
        ({ method, host: to, path }) => `${method} https://${to}${path}`
      ),
    }).toStrictEqual({
      answers: paymentLists.map(() => ({ items: projects, next: "2" })),
      sent: paymentLists.map(
        (action) =>
          `GET https://${host}/api/v1/${action.slice(0, -".list".length)}`
      ),
    });
  });

  it("reads one sales or purchase invoice by its ID, at the vendor's own path for it", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    const answers = await Promise.all(
      invoiceReads.map(
        async (action) =>
          await outputOf(callTool(connection, action, { id: "7" }))
      )
    );
    expect({
      answers,
      sent: internet.sent.map(
        ({ method, host: to, path }) => `${method} https://${to}${path}`
      ),
    }).toStrictEqual({
      answers: invoiceReads.map(() => ({ answer: { result: { id: 7 } } })),
      sent: ["salesinvoices", "purchaseinvoices"].map(
        (collection) => `GET https://${host}/api/v1/${collection}/id/7`
      ),
    });
  });

  it("refuses a tool it doesn't declare, and sends nothing for it", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    // It makes no tool that writes, and one that would touch an invoice
    // Grasp refuses by its name before it looks.
    const ends = Object.fromEntries(
      await Promise.all(
        ["projects.create", "salesinvoices.delete"].map(
          async (action): Promise<[string, string]> => [
            action,
            await outcome(callTool(connection, action, { id: "1" })),
          ]
        )
      )
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: {
        "projects.create": "connect.action_not_found",
        "salesinvoices.delete": "connect.never",
      },
      sent: [],
    });
  });

  it("has tools that read and none that write", async () => {
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "bouwmakers",
    });
    const names = tools.map(({ name }) => name);
    expect({
      count: tools.length,
      payments: [...paymentLists, ...invoiceReads].filter((name) =>
        names.includes(name)
      ),
      named: names.filter((name) => !/\.(?:get|list)$/u.test(name)),
      notRead: tools
        .filter(({ readOnly }) => !readOnly)
        .map(({ name }) => name),
    }).toStrictEqual({
      count: 43,
      payments: [...paymentLists, ...invoiceReads],
      named: [],
      notRead: [],
    });
  });
});
