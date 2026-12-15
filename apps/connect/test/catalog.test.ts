import { mcpServerKey } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { catalog } from "../src/catalog.ts";
import { builtIn } from "../src/connector-providers.ts";
import { connectors } from "../src/db/schema.ts";
import { fakeComposioApi, hugeAnswerBytes } from "./composio-api.ts";
import type { FakeToolkit } from "./composio-api.ts";
import { outcome } from "./connect.ts";
import { testComposioKey } from "./provider-config.ts";

// The catalog: the native providers of this release and its connectors
// that serve their vendors' MCP servers, then Composio's toolkits, each
// marked with who carries out its actions. Composio's are listed only
// while connect has its key, and Composio failing leaves the release's
// own listed.

const toolkits: FakeToolkit[] = [
  {
    slug: "hubspot",
    name: "HubSpot",
    categories: ["CRM", "Marketing"],
    // It takes a key too, but Composio holds an app for it: signed in to.
    keyAuth: { scheme: "API_KEY", fields: [], accepts: {} },
    description:
      "HubSpot is a  CRM platform\nfor marketing, sales and service. It brings teams together.",
    tools: [
      {
        slug: "HUBSPOT_LIST_CONTACTS",
        description: "List contacts",
        inputs: ["limit", "after"],
        tags: ["important", "readOnlyHint"],
      },
      {
        slug: "HUBSPOT_CREATE_CONTACT",
        description: "Create a contact",
        tags: ["createHint"],
      },
      // On its way out: neither listed nor allowed.
      {
        slug: "HUBSPOT_EXPORT_CONTACTS",
        description: "Export contacts",
        tags: ["readOnlyHint"],
        isDeprecated: true,
      },
      // Tagged with nothing: not taken for a read.
      { slug: "HUBSPOT_UPDATE_CONTACT" },
    ],
  },
  {
    slug: "asana",
    name: "Asana",
    // Composio holds no app for it, but it takes a username and password.
    managed: false,
    keyAuth: { scheme: "BASIC", fields: [], accepts: {} },
    // Its main category fits no group; the next one does.
    categories: ["News & lifestyle", "Project management"],
    description: null,
    tools: [{ slug: "ASANA_LIST_TASKS" }],
  },
  // Composio holds no app for it: listed, as needing the organization's own.
  {
    slug: "acme_erp",
    name: "Acme ERP",
    managed: false,
    tools: [{ slug: "ACME_LIST" }],
  },

  // No tools: connecting it couldn't do anything.
  { slug: "empty_kit", name: "Empty", tools: [] },
  {
    slug: "airtable",
    name: "Airtable",
    // A category none of Grasp's groups fits.
    categories: ["Fitness"],
    // A description connect can't read leaves it listed, with none.
    description: 42,
    tools: [
      { slug: "AIRTABLE_SEARCH", tags: ["readOnlyHint"] },
      // Tags connect can't read, each beside the read-only tag.
      { slug: "AIRTABLE_NOT_STRINGS", tags: ["readOnlyHint", 7] },
      { slug: "AIRTABLE_TOO_LONG", tags: ["readOnlyHint", "t".repeat(129)] },
      {
        slug: "AIRTABLE_TOO_MANY",
        tags: Array.from({ length: 65 }, () => "readOnlyHint"),
      },
      { slug: "AIRTABLE_NOT_A_LIST", tags: "readOnlyHint" },
      // A deprecation mark connect can't read: taken for none.
      {
        slug: "AIRTABLE_UNCLEAR",
        tags: ["readOnlyHint"],
        isDeprecated: "soon",
      },
    ],
  },
];

const { state: composio } = fakeComposioApi(toolkits, {
  // Items connect can't read, among the rest.
  extra: [
    { slug: "Not A Slug", name: "Broken" },
    { name: "No slug" },
    42,
    // Managed, but saying nothing of its tools.
    {
      slug: "no_count",
      name: "No count",
      composio_managed_auth_schemes: ["OAUTH2"],
    },
    // Tools, but no account to connect: none of its own, nor Composio's.
    {
      slug: "no_account",
      name: "No account",
      no_auth: true,
      meta: { tools_count: 2 },
    },
  ],
});

describe("the catalog", () => {
  it("lists the native providers, then Composio's toolkits, each marked", async () => {
    const listed = await exports.default.catalog();
    expect(listed.composio).toBe("listed");
    expect(
      listed.entries.map(({ source, id, name }) => [source, id, name])
    ).toStrictEqual([
      // The tests' apps that sign in with a key or a login, among the
      // suites, by how many tools each has, then by name.
      ["native", "pipedrive", "Pipedrive"],
      ["native", "microsoft", "Microsoft 365"],
      ["native", "google", "Google Workspace"],
      ["native", "sample-login", "Sample login app"],
      ["native", "sample-deals", "Sample deals"],
      ["native", "sample-places", "Sample places"],
      ["native", "sample-relay", "Sample relay"],
      ["native", "sample-key", "Sample key app"],
      ["native", "sample-erp", "Sample ERP"],
      ["native", "sample-host", "Sample host app"],
      ["native", "sample-books", "Sample books app"],
      ["native", "sample-cookie", "Sample cookie ERP"],
      ["native", "sample-cookie-expiry", "Sample cookie ERP with an expiry"],
      ["native", "sample-login-host", "Sample login app on a host of its own"],
      // The tests' sample app whose sign-in pins a tenant is a suite too.
      ["native", "sample-tenant", "Sample tenant app"],
      ["connector", "canva", "Canva"],
      ["connector", "linear", "Linear"],
      ["connector", "notion", "Notion"],
      ["connector", "sentry", "Sentry"],
      ["connector", "sample-tracker", "Sample tracker"],
      ["connector", "sample-chat", "Sample chat"],
      ["composio", "hubspot", "HubSpot"],
      ["composio", "asana", "Asana"],
      ["composio", "acme_erp", "Acme ERP"],
      ["composio", "airtable", "Airtable"],
    ]);
    // The suites, as their connectors say they are: no other entry.
    expect(
      listed.entries.filter(({ suite }) => suite === true).map(({ id }) => id)
    ).toStrictEqual(["microsoft", "google", "sample-tenant"]);
    expect(listed.entries.find(({ id }) => id === "hubspot")).toStrictEqual({
      source: "composio",
      id: "hubspot",
      name: "HubSpot",
      categories: ["CRM", "Marketing"],
      // Composio's own count, its deprecated tool among them.
      toolCount: 4,
      // Served from the deployment's origin: a browser showing Composio's
      // would tell it who looks (catalog-logos.test.ts).
      logo: "/api/catalog/logos/composio/hubspot",
      description:
        "HubSpot is a CRM platform for marketing, sales and service.",
      group: "CRM",
      auth: "managed",
    });
  });

  it("describes each Composio toolkit in one sentence, leaves the words of the release's connectors to the web with the products they reach, and places each in one of Grasp's groups, a built-in serving its vendor's MCP server where its manifest says", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries.map(({ id, description, products, group, categories }) => [
        id,
        description,
        products,
        group,
        ...(categories.length === 0 ? [] : [categories]),
      ])
    ).toStrictEqual([
      ["pipedrive", null, undefined, "Other"],
      [
        "microsoft",
        null,
        ["Outlook", "OneDrive", "SharePoint"],
        "Email and calendar",
        ["Productivity"],
      ],
      [
        "google",
        null,
        ["Gmail", "Google Calendar", "Google Drive"],
        "Email and calendar",
        ["Productivity"],
      ],
      ["sample-login", null, undefined, "Other"],
      ["sample-deals", null, undefined, "Other"],
      ["sample-places", null, undefined, "Other"],
      ["sample-relay", null, undefined, "Other"],
      ["sample-key", null, undefined, "Other"],
      ["sample-erp", null, undefined, "Other"],
      ["sample-host", null, undefined, "Other"],
      ["sample-books", null, undefined, "Other"],
      ["sample-cookie", null, undefined, "Other"],
      ["sample-cookie-expiry", null, undefined, "Other"],
      ["sample-login-host", null, undefined, "Other"],
      ["sample-tenant", null, undefined, "Other"],
      ["canva", null, [], "Design and media", ["Design"]],
      ["linear", null, [], "Projects and tasks", ["Issue tracking"]],
      ["notion", null, [], "Files and documents", ["Documents", "Wiki"]],
      ["sentry", null, [], "Developer tools", ["Error monitoring"]],
      // The tests' built-in that says nothing of how the catalog shows it.
      ["sample-tracker", null, undefined, "Other"],
      ["sample-chat", null, [], "Chat"],
      [
        "hubspot",
        "HubSpot is a CRM platform for marketing, sales and service.",
        undefined,
        "CRM",
        ["CRM", "Marketing"],
      ],
      [
        "asana",
        null,
        undefined,
        "Projects and tasks",
        ["News & lifestyle", "Project management"],
      ],
      ["acme_erp", "Acme ERP toolkit", undefined, "Other"],
      ["airtable", null, undefined, "Other", ["Fitness"]],
    ]);
  });

  it("names the host of each native suite's sign-in page, as its connector's sign-in declares it, and none for an app that signs in with a login, which has no page", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries
        .filter(({ source }) => source === "native")
        .map(({ id, signInHost }) => [id, signInHost])
    ).toStrictEqual([
      ["pipedrive", undefined],
      ["microsoft", "login.microsoftonline.com"],
      ["google", "accounts.google.com"],
      ["sample-login", undefined],
      ["sample-deals", undefined],
      ["sample-places", undefined],
      ["sample-relay", undefined],
      ["sample-key", undefined],
      ["sample-erp", undefined],
      ["sample-host", undefined],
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
      description: null,
      auth: "key",
      login: { fields: ["userName", "password"], account: "userName" },
      sharedOnly: true,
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

  it("reads every page of Composio's list, with connect's key, following no redirect", async () => {
    await exports.default.catalog();
    // Five toolkits and five other items, two to a page.
    expect(composio.requests).toHaveLength(5);
    expect(
      composio.requests.every(
        ({ method, keyed, followsRedirects }) =>
          method === "GET" && keyed && !followsRedirects
      )
    ).toBeTruthy();
  });

  it("lists toolkits Composio holds no app for as taking a key where they take one, else as needing the organization's own, and leaves out those without tools or an account, and items it can't read", async () => {
    const { entries } = await exports.default.catalog();
    expect(entries.map(({ id, auth }) => [id, auth])).toStrictEqual([
      ["pipedrive", "key"],
      ["microsoft", "managed"],
      ["google", "managed"],
      ["sample-login", "key"],
      ["sample-deals", "key"],
      ["sample-places", "key"],
      ["sample-relay", "key"],
      ["sample-key", "key"],
      ["sample-erp", "key"],
      ["sample-host", "key"],
      ["sample-books", "key"],
      ["sample-cookie", "key"],
      ["sample-cookie-expiry", "key"],
      ["sample-login-host", "key"],
      ["sample-tenant", "managed"],
      ["canva", "managed"],
      ["linear", "managed"],
      ["notion", "managed"],
      ["sentry", "managed"],
      ["sample-tracker", "key"],
      ["sample-chat", "managed"],
      ["hubspot", "managed"],
      ["asana", "key"],
      ["acme_erp", "own"],
      ["airtable", "managed"],
    ]);
  });

  it("says Composio is unavailable when its list goes on past what connect reads, and keeps none of it", async () => {
    composio.endless = true;
    const endless = await exports.default.catalog();
    composio.endless = false;
    const after = await exports.default.catalog();
    expect([endless.composio, after.composio]).toStrictEqual([
      "unavailable",
      "listed",
    ]);
  });

  it("keeps what Composio listed for ten minutes, and asks again after", async () => {
    const first = await exports.default.catalog();
    const asked = composio.requests.length;
    const again = await exports.default.catalog();
    expect(again).toStrictEqual(first);
    expect(composio.requests).toHaveLength(asked);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60 * 1000);
    await exports.default.catalog();
    expect(composio.requests).toHaveLength(asked * 2);
  });

  it("doesn't keep a failure: the next look asks Composio again", async () => {
    composio.health = "down";
    await expect(exports.default.catalog()).resolves.toMatchObject({
      composio: "unavailable",
    });
    composio.health = "up";
    await expect(exports.default.catalog()).resolves.toMatchObject({
      composio: "listed",
    });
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
    expect(counts).toHaveLength(15);
    expect(counts.every(Boolean)).toBeTruthy();
  });

  it("lists only the native providers while connect has no Composio key", async () => {
    const results = await Promise.all(
      [undefined, ""].map(
        async (key) => await catalog({ ...env, COMPOSIO_API_KEY: key })
      )
    );
    expect(results.map(({ composio: state }) => state)).toStrictEqual([
      "off",
      "off",
    ]);
    expect(composio.requests).toStrictEqual([]);
  });

  it("still lists the release's own entries when Composio fails", async () => {
    // `stuck`: even a body that fails to cancel ends as unavailable.
    const failures = ["down", "redirect", "garbled", "stuck"] as const;
    const results = [];
    for (const failure of failures) {
      composio.health = failure;
      // oxlint-disable-next-line no-await-in-loop -- one failure at a time
      results.push(await exports.default.catalog());
    }
    expect(
      results.map(({ composio: state, entries }) => [state, entries.length])
    ).toStrictEqual(failures.map(() => ["unavailable", 21]));
  });

  it("reads no more of an answer than its size cap, however valid it is", async () => {
    composio.health = "huge";
    const listed = await exports.default.catalog();
    expect({
      state: listed.composio,
      entries: listed.entries.length,
      readPastCap: composio.hugeSent.bytes > 5 * 1024 * 1024,
      readAll: composio.hugeSent.bytes >= hugeAnswerBytes,
    }).toStrictEqual({
      state: "unavailable",
      entries: 21,
      readPastCap: false,
      readAll: false,
    });
  });

  it("never logs connect's Composio key", async () => {
    const lines: unknown[] = [];
    for (const method of ["info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      });
    }
    await exports.default.catalog();
    composio.health = "down";
    await exports.default.catalog();
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify(lines)).not.toContain(testComposioKey);
  });
});

/** The entries of `apps`, by source and ID, in the catalog's order. */
const listedOf = async (...apps: string[]): Promise<string[]> => {
  const { entries } = await exports.default.catalog();
  return entries
    .filter(({ id }) => apps.includes(id))
    .map(({ source, id }) => `${source}:${id}`);
};

describe("an app both the release and Composio connect to", () => {
  fakeComposioApi([
    { slug: "canva", name: "Canva", tools: [{ slug: "CANVA_LIST" }] },
    { slug: "hubspot", name: "HubSpot", tools: [{ slug: "HUBSPOT_LIST" }] },
    { slug: "linear", name: "Linear", tools: [{ slug: "LINEAR_LIST" }] },
    { slug: "notion", name: "Notion", tools: [{ slug: "NOTION_LIST" }] },
    { slug: "pipedrive", name: "Pipedrive", tools: [{ slug: "PIPE_LIST" }] },
    { slug: "sentry", name: "Sentry", tools: [{ slug: "SENTRY_LIST" }] },
  ]);

  it("is listed once, as the release's own", async () => {
    await expect(
      listedOf("hubspot", "linear", "notion", "pipedrive", "sentry")
    ).resolves.toStrictEqual([
      "native:pipedrive",
      "connector:linear",
      "connector:notion",
      "connector:sentry",
      "composio:hubspot",
    ]);
  });

  it("stays listed as Composio's too while the release's own needs the company's client, until an admin entered it", async () => {
    const db = drizzle(env.DB);
    const url = builtIn("canva")?.mcp.url ?? "";
    const needed = await listedOf("canva");
    // Canva's row as an admin's client leaves it (mcp-built-ins.test.ts
    // enters one).
    await db.insert(connectors).values({
      id: "canva",
      url,
      server: mcpServerKey(url),
      auth: "oauth",
      registration: "preregistered",
      clientId: "acme-grasp",
      createdBy: "release",
      createdAt: new Date(),
    });
    const entered = await listedOf("canva");
    await db.delete(connectors).where(eq(connectors.id, "canva"));
    expect({ needed, entered }).toStrictEqual({
      needed: ["connector:canva", "composio:canva"],
      entered: ["connector:canva"],
    });
  });

  it("keeps its Composio tools readable, for the connections already made there", async () => {
    const tools = await exports.default.catalogTools({
      source: "composio",
      id: "linear",
    });
    expect(tools.map(({ name }) => name)).toStrictEqual(["LINEAR_LIST"]);
  });
});

/** The tool lists connect asked Composio for, by path. */
const toolRequests = (): string[] =>
  composio.requests
    .map(({ path }) => path)
    .filter((path) => path.startsWith("/tools"));

describe("a catalog entry's tools", () => {
  it("lists a Composio toolkit's tools by the names its server gives them, read-only only where Composio tags them so, but for those it marks deprecated", async () => {
    await expect(
      exports.default.catalogTools({
        source: "composio",
        id: "hubspot",
      })
    ).resolves.toStrictEqual([
      {
        name: "HUBSPOT_LIST_CONTACTS",
        description: "List contacts",
        inputs: ["limit", "after"],
        readOnly: true,
      },
      {
        name: "HUBSPOT_CREATE_CONTACT",
        description: "Create a contact",
        inputs: [],
        readOnly: false,
      },
      {
        name: "HUBSPOT_UPDATE_CONTACT",
        description: null,
        inputs: [],
        readOnly: false,
      },
    ]);
    expect(toolRequests()).toStrictEqual([
      "/tools?toolkit_slug=hubspot&limit=200",
      "/tools?toolkit_slug=hubspot&limit=200&cursor=2",
    ]);
  });

  it("lists the tools of a toolkit that needs the organization's own app, so people see what connecting it would do", async () => {
    const tools = await exports.default.catalogTools({
      source: "composio",
      id: "acme_erp",
    });
    expect(tools.map(({ name }) => name)).toStrictEqual(["ACME_LIST"]);
  });

  it("lists a tool whose tags it can't read as one that changes things", async () => {
    const tools = await exports.default.catalogTools({
      source: "composio",
      id: "airtable",
    });
    expect(tools.map(({ name, readOnly }) => [name, readOnly])).toStrictEqual([
      ["AIRTABLE_SEARCH", true],
      ["AIRTABLE_NOT_STRINGS", false],
      ["AIRTABLE_TOO_LONG", false],
      ["AIRTABLE_TOO_MANY", false],
      ["AIRTABLE_NOT_A_LIST", false],
      ["AIRTABLE_UNCLEAR", true],
    ]);
  });

  it("lists a tool whose deprecation mark it can't read, and logs it", async () => {
    const lines: unknown[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      lines.push(args);
    });
    const tools = await exports.default.catalogTools({
      source: "composio",
      id: "airtable",
    });
    expect(tools.map(({ name }) => name)).toContain("AIRTABLE_UNCLEAR");
    const logged = JSON.stringify(lines);
    expect(logged).toContain("catalog.tool_deprecation_unreadable");
    expect(logged).toContain("AIRTABLE_UNCLEAR");
    expect(logged).not.toContain("AIRTABLE_SEARCH");
  });

  it("keeps a toolkit's tools for ten minutes, for that toolkit only", async () => {
    const hubspot = {
      source: "composio",
      id: "hubspot",
    } as const;
    const first = await exports.default.catalogTools(hubspot);
    await expect(exports.default.catalogTools(hubspot)).resolves.toStrictEqual(
      first
    );
    await exports.default.catalogTools({ ...hubspot, id: "asana" });
    expect(toolRequests()).toStrictEqual([
      "/tools?toolkit_slug=hubspot&limit=200",
      "/tools?toolkit_slug=hubspot&limit=200&cursor=2",
      "/tools?toolkit_slug=asana&limit=200",
    ]);
  });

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
    expect(composio.requests).toStrictEqual([]);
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
      { source: "composio", id: "nobody" },
      { source: "composio", id: "../toolkits" },
      // Toolkits Composio lists, but the catalog doesn't.
      { source: "composio", id: "empty_kit" },
      { source: "composio", id: "no_count" },
      { source: "composio", id: "no_account" },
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
    // None of them has its tools asked for.
    expect(toolRequests()).toStrictEqual([]);
  });

  it("says Composio is unavailable when it refuses to list a listed toolkit's tools", async () => {
    const ends = [];
    for (const status of [400, 404]) {
      composio.toolsStatus = status;
      ends.push(
        // oxlint-disable-next-line no-await-in-loop -- one answer at a time
        await outcome(
          exports.default.catalogTools({
            source: "composio",
            id: "hubspot",
          })
        )
      );
    }
    expect(ends).toStrictEqual([
      "connect.catalog_unavailable",
      "connect.catalog_unavailable",
    ]);
  });

  it("says Composio is unavailable when it fails", async () => {
    composio.health = "down";
    const failed = await exports.default
      .catalogTools({ source: "composio", id: "hubspot" })
      .catch((error: unknown) => error);
    expect(connectErrors.codeOf(failed)).toBe("connect.catalog_unavailable");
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
