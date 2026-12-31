import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { vendorServers } from "../../../packages/connectors/testing.ts";
import { outcome } from "./connect.ts";

// The catalog: the native providers of this release, then its connectors
// that serve their vendors' MCP servers, each marked with who carries out
// its actions, and the tools of each.

describe("the catalog", () => {
  it("lists the native providers by how many tools each has, then by ID, then the release's connectors", async () => {
    const { entries } = await exports.default.catalog();
    const natives = entries.filter(({ source }) => source === "native");
    const servers = entries.slice(natives.length);
    const ofTestsFirst = servers.findIndex(({ id }) =>
      id.startsWith("sample-")
    );

    expect(natives.map(({ id }) => id)).toStrictEqual(
      natives
        .toSorted(
          (a, b) =>
            (b.toolCount ?? 0) - (a.toolCount ?? 0) || a.id.localeCompare(b.id)
        )
        .map(({ id }) => id)
    );
    expect(new Set(servers.map(({ source }) => source))).toStrictEqual(
      new Set(["connector"])
    );
    expect(
      servers.slice(0, ofTestsFirst).map(({ id, name }) => [id, name])
    ).toStrictEqual(vendorServers.map(({ name, title }) => [name, title]));
    // The suites, as their connectors say they are: no other entry.
    expect(
      entries.filter(({ suite }) => suite === true).map(({ id }) => id)
    ).toStrictEqual(["microsoft", "google", "sample-tenant"]);
  });

  it("leaves the words of the release's connectors to the web with the products they reach, and places each in one of Grasp's groups, a built-in serving its vendor's MCP server where its manifest says", async () => {
    const { entries } = await exports.default.catalog();
    const shown = new Map(
      entries.map(({ id, products, group, categories }) => [
        id,
        { products, group, categories },
      ])
    );

    expect({
      microsoft: shown.get("microsoft"),
      bouwmakers: shown.get("bouwmakers"),
      // Built-ins of the tests: one says how the catalog shows it, one doesn't.
      "sample-chat": shown.get("sample-chat"),
      "sample-tracker": shown.get("sample-tracker"),
      servers: vendorServers.map(({ name }) => shown.get(name)),
    }).toStrictEqual({
      microsoft: {
        products: ["Outlook", "OneDrive", "SharePoint", "Microsoft Teams"],
        group: "Email and calendar",
        categories: ["Productivity"],
      },
      bouwmakers: {
        products: [],
        group: "Finance and accounting",
        categories: ["Construction"],
      },
      "sample-chat": { products: [], group: "Chat", categories: [] },
      "sample-tracker": { products: undefined, group: "Other", categories: [] },
      servers: vendorServers.map(
        ({ catalog: { products, group, categories } }) => ({
          products,
          group,
          categories,
        })
      ),
    });
  });

  it("names the host of each native suite's sign-in page, as its connector's sign-in declares it, and none for an app that signs in with a login, which has no page", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries.flatMap(({ source, id, signInHost }) =>
        source === "native" && signInHost !== undefined
          ? [[id, signInHost]]
          : []
      )
    ).toStrictEqual([
      ["microsoft", "login.microsoftonline.com"],
      ["google", "accounts.google.com"],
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
    expect(counts).not.toHaveLength(0);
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
