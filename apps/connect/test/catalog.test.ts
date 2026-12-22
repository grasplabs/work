import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { vendorServers } from "../../../packages/connectors/testing.ts";
import { outcome } from "./connect.ts";

// The catalog: the native providers of this release, then its connectors
// that serve their vendors' MCP servers, each marked with who carries out
// its actions, and the tools of each.

describe("the catalog", () => {
  it("lists the native providers, then the release's connectors, each marked", async () => {
    const listed = await exports.default.catalog();
    expect(
      listed.entries.map(({ source, id, name }) => [source, id, name])
    ).toStrictEqual([
      // The tests' apps that sign in with a key or a login, among the
      // suites, by how many tools each has, then by name.
      ["native", "sample-pipedrive", "Pipedrive"],
      ["native", "bouwmakers", "Bouwmakers"],
      ["native", "microsoft", "Microsoft 365"],
      ["native", "google", "Google Workspace"],
      ["native", "e-boekhouden", "e-Boekhouden.nl"],
      ["native", "sample-login", "Sample login app"],
      ["native", "sample-deals", "Sample deals"],
      ["native", "sample-places", "Sample places"],
      ["native", "sample-relay", "Sample relay"],
      ["native", "sample-key", "Sample key app"],
      ["native", "sample-tally", "Sample tally"],
      ["native", "sample-erp", "Sample ERP"],
      ["native", "sample-hire", "Sample hire"],
      ["native", "sample-host", "Sample host app"],
      ["native", "sample-paid", "Sample paid app"],
      ["native", "sample-books", "Sample books app"],
      ["native", "sample-cookie", "Sample cookie ERP"],
      ["native", "sample-cookie-expiry", "Sample cookie ERP with an expiry"],
      ["native", "sample-login-host", "Sample login app on a host of its own"],
      // The tests' sample app whose sign-in pins a tenant is a suite too.
      ["native", "sample-tenant", "Sample tenant app"],
      ...vendorServers.map(({ name, title }) => ["connector", name, title]),
      ["connector", "sample-tracker", "Sample tracker"],
      ["connector", "sample-chat", "Sample chat"],
      ["connector", "sample-forms", "Sample forms"],
      ["connector", "sample-notes", "Sample notes"],
      ["connector", "sample-ledger", "Sample ledger"],
      ["connector", "sample-almanac", "Sample almanac"],
      ["connector", "sample-register", "Sample register"],
      [
        "connector",
        "sample-register-client",
        "Sample register with a company's client",
      ],
      [
        "connector",
        "sample-register-grasp",
        "Sample register with Grasp's app",
      ],
      ["connector", "sample-wiki", "Sample wiki"],
      ["connector", "sample-lookup", "Sample lookup"],
      ["connector", "sample-outreach", "Sample outreach"],
    ]);
    // The suites, as their connectors say they are: no other entry.
    expect(
      listed.entries.filter(({ suite }) => suite === true).map(({ id }) => id)
    ).toStrictEqual(["microsoft", "google", "sample-tenant"]);
  });

  it("leaves the words of the release's connectors to the web with the products they reach, and places each in one of Grasp's groups, a built-in serving its vendor's MCP server where its manifest says", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries.map(({ id, products, group, categories }) => [
        id,
        products,
        group,
        ...(categories.length === 0 ? [] : [categories]),
      ])
    ).toStrictEqual([
      ["sample-pipedrive", undefined, "Other"],
      ["bouwmakers", [], "Finance and accounting", ["Construction"]],
      [
        "microsoft",
        ["Outlook", "OneDrive", "SharePoint"],
        "Email and calendar",
        ["Productivity"],
      ],
      [
        "google",
        ["Gmail", "Google Calendar", "Google Drive"],
        "Email and calendar",
        ["Productivity"],
      ],
      ["e-boekhouden", [], "Finance and accounting", ["Accounting"]],
      ["sample-login", undefined, "Other"],
      ["sample-deals", undefined, "Other"],
      ["sample-places", undefined, "Other"],
      ["sample-relay", undefined, "Other"],
      ["sample-key", undefined, "Other"],
      ["sample-tally", undefined, "Other"],
      ["sample-erp", undefined, "Other"],
      ["sample-hire", undefined, "Other"],
      ["sample-host", undefined, "Other"],
      ["sample-paid", undefined, "Other"],
      ["sample-books", undefined, "Other"],
      ["sample-cookie", undefined, "Other"],
      ["sample-cookie-expiry", undefined, "Other"],
      ["sample-login-host", undefined, "Other"],
      ["sample-tenant", undefined, "Other"],
      ...vendorServers.map(
        ({ name, catalog: { products, group, categories } }) => [
          name,
          products,
          group,
          ...(categories.length === 0 ? [] : [categories]),
        ]
      ),
      // The tests' built-in that says nothing of how the catalog shows it.
      ["sample-tracker", undefined, "Other"],
      ["sample-chat", [], "Chat"],
      ["sample-forms", [], "Files and documents"],
      ["sample-notes", [], "Files and documents"],
      ["sample-ledger", undefined, "Other"],
      ["sample-almanac", undefined, "Other"],
      ["sample-register", undefined, "Other"],
      ["sample-register-client", undefined, "Other"],
      ["sample-register-grasp", undefined, "Other"],
      ["sample-wiki", [], "Files and documents"],
      ["sample-lookup", undefined, "Other"],
      ["sample-outreach", undefined, "Other"],
    ]);
  });

  it("names the host of each native suite's sign-in page, as its connector's sign-in declares it, and none for an app that signs in with a login, which has no page", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries
        .filter(({ source }) => source === "native")
        .map(({ id, signInHost }) => [id, signInHost])
    ).toStrictEqual([
      ["sample-pipedrive", undefined],
      ["bouwmakers", undefined],
      ["microsoft", "login.microsoftonline.com"],
      ["google", "accounts.google.com"],
      ["e-boekhouden", undefined],
      ["sample-login", undefined],
      ["sample-deals", undefined],
      ["sample-places", undefined],
      ["sample-relay", undefined],
      ["sample-key", undefined],
      ["sample-tally", undefined],
      ["sample-erp", undefined],
      ["sample-hire", undefined],
      ["sample-host", undefined],
      ["sample-paid", undefined],
      ["sample-books", undefined],
      ["sample-cookie", undefined],
      ["sample-cookie-expiry", undefined],
      ["sample-login-host", undefined],
      ["sample-tenant", "login.sample-tenant.test"],
    ]);
  });

  it("lists an app that signs in with a login by the names of its fields and the one that names the account, for an admin to type, for the company alone", async () => {
    const { entries } = await exports.default.catalog();
    expect(entries.find(({ id }) => id === "sample-login")).toStrictEqual({
      source: "native",
      id: "sample-login",
      name: "Sample login app",
      categories: [],
      group: "Other",
      toolCount: 7,
      logo: null,
      auth: "key",
      login: { fields: ["userName", "password"], account: "userName" },
      sharedOnly: true,
    });
  });

  it("lists an app that signs in with fields sent in headers as one that signs in with a login: the names of its fields, and the one that names the account", async () => {
    const { entries } = await exports.default.catalog();
    expect(entries.find(({ id }) => id === "sample-hire")).toMatchObject({
      auth: "key",
      login: { fields: ["branch", "key", "secret"], account: "branch" },
      hosts: [
        { template: "{company}.sample-hire.test", under: "sample-hire.test" },
      ],
      sharedOnly: true,
      toolCount: 3,
    });
  });

  it("lists an app that signs in with a key or a login with each of its host templates, one at a whole host for the company alone, and none that signs in with OAuth and is no suite", async () => {
    const { entries } = await exports.default.catalog();
    const typed = new Set([
      "sample-key",
      "sample-books",
      "sample-host",
      "sample-login-host",
    ]);
    expect(
      entries
        .filter(({ id }) => typed.has(id))
        .map(({ id, auth, login, hosts, sharedOnly }) => ({
          id,
          auth,
          login: login !== undefined,
          hosts,
          sharedOnly,
        }))
        .toSorted((one, other) => one.id.localeCompare(other.id))
    ).toStrictEqual([
      // Its account names no address to prove someone's own: the
      // company's alone, as a login's.
      {
        id: "sample-books",
        auth: "key",
        login: false,
        hosts: [
          {
            template: "{company}.sample-books.test",
            under: "sample-books.test",
          },
        ],
        sharedOnly: true,
      },
      {
        id: "sample-host",
        auth: "key",
        login: false,
        hosts: [{ template: "{host}", under: null }],
        sharedOnly: true,
      },
      {
        id: "sample-key",
        auth: "key",
        login: false,
        hosts: undefined,
        sharedOnly: undefined,
      },
      {
        id: "sample-login-host",
        auth: "key",
        login: true,
        hosts: [{ template: "{host}", under: null }],
        sharedOnly: true,
      },
    ]);
    expect(
      ["sample-oauth", "sample-company"].filter((left) =>
        entries.some(({ source, id }) => source === "native" && id === left)
      )
    ).toStrictEqual([]);
  });

  it("gives each native provider's tool count as its tools list them", async () => {
    const { entries } = await exports.default.catalog();
    const counts = await Promise.all(
      entries
        .filter(({ source }) => source === "native")
        .map(async ({ source, id, toolCount }) => {
          const tools = await exports.default.catalogTools({ source, id });
          return (toolCount ?? 0) > 0 && tools.length === toolCount;
        })
    );
    expect(counts).toHaveLength(19);
    expect(counts.every(Boolean)).toBeTruthy();
  });
});

describe("a catalog entry's tools", () => {
  it("lists a native provider's tools from its connector's manifest", async () => {
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "microsoft",
    });
    expect(tools.length).toBeGreaterThan(0);
    // Each described, as its connector's tool says.
    expect(
      tools.every(({ description }) => (description ?? "").length > 0)
    ).toBeTruthy();
    // Its input properties, as its manifest declares them.
    expect(tools.some(({ inputs }) => inputs.length > 0)).toBeTruthy();
    // Read-only as its manifest says: its reads, and not its writes.
    const readOnlyOf = Object.fromEntries(
      tools.map(({ name, readOnly }) => [name, readOnly])
    );
    expect(readOnlyOf).toMatchObject({
      "users.messages.list": true,
      "users.sendMail": false,
    });
  });

  it("lists the tools of an app that signs in with a login from its connector's manifest", async () => {
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "sample-login",
    });
    // Each as read-only or not.
    expect(
      ["orders.list", "orders.create"].map(
        (name) => tools.find((tool) => tool.name === name)?.readOnly
      )
    ).toStrictEqual([true, false]);
  });

  it("finds no entry that isn't in the catalog", async () => {
    const requests = [
      { source: "connector", id: "nobody" },
      { source: "connector", id: "../linear" },
      { source: "native", id: "hubspot" },
      // Apps of the release the catalog leaves out: ones that sign in with
      // OAuth and are no suite, one of them on a host set per connection.
      { source: "native", id: "sample-oauth" },
      { source: "native", id: "sample-company" },
    ] as const;
    const ends = await Promise.all(
      requests.map(
        async (request) => await outcome(exports.default.catalogTools(request))
      )
    );
    expect(ends).toStrictEqual(
      requests.map(() => "connect.catalog_entry_not_found")
    );
  });

  it("refuses a request it can't read", async () => {
    await expect(
      outcome(
        exports.default.catalogTools({
          source: "elsewhere",
          id: "hubspot",
        })
      )
    ).resolves.toBe("connect.invalid");
  });
});
