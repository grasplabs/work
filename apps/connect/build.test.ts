import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { recordedFixtures } from "@grasp-os/runtime/connector";
import type {
  Captured,
  Exchange,
  FixtureCall,
  Fixtures,
} from "@grasp-os/runtime/connector";
import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  buildConnectors,
  connectorEntries,
  importRefusal,
  oldKitBundle,
  refuseUnwordedEvents,
} from "./build.ts";

// Connect's build holds a connector to its recorded vendor answers
// (fixtures.json beside its entry): each case replayed on workerd, in the
// bundle connect ships, with the recordings as its only network.

const scratch = path.join(import.meta.dirname, "dist/test");
const folders: string[] = [];

/** Removes the folders the tests built connectors in. */
const removeFolders = (): void => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
};

/** A connector of one API's items: a list that pages, an item, and a check it reads twice. */
const connector = `import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

const Item = v.object({ id: v.string() });

/** What tags.list reads once and keeps, for as long as its isolate lives. */
let labels: unknown;

export default defineConnector({
  name: "replayed",
  title: "Replayed",
  hosts: ["api.replayed.test"],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: { url: "https://api.replayed.test/v1/me", id: "/id" },
  }),
  tools: {
    "items.list": tool({
      description: "Lists the items",
      readOnly: true,
      reach: "company",
      routes: ["GET /items"],
      args: { cursor: v.string().optional() },
      returns: page(Item),
      handler: async ({ cursor }, api) => {
        const answer = await api.get("/items", {
          query: { cursor },
          returns: v.object({ items: v.array(Item), next: v.string().nullable() }),
        });
        return { items: answer.items, next: answer.next };
      },
    }),
    "items.get": tool({
      description: "Gets an item",
      readOnly: true,
      reach: "company",
      routes: ["GET /items/{id}"],
      args: { id: v.string().segment() },
      returns: Item,
      handler: async ({ id }, api) =>
        await api.get("/items/{id}", { path: { id }, returns: Item }),
    }),
    "tags.list": tool({
      description: "Lists the tags, reading the labels once",
      readOnly: true,
      reach: "company",
      routes: ["GET /tags", "GET /labels"],
      args: { cursor: v.string().optional() },
      returns: page(Item),
      handler: async ({ cursor }, api) => {
        labels ??= await api.get("/labels");
        const answer = await api.get("/tags", {
          query: { cursor },
          returns: v.object({ items: v.array(Item), next: v.string().nullable() }),
        });
        return { items: answer.items, next: answer.next };
      },
    }),
    "checks.get": tool({
      description: "Gets a check twice, to be sure",
      readOnly: true,
      reach: "company",
      routes: ["GET /checks/{id}"],
      args: { id: v.string().segment() },
      returns: Item,
      handler: async ({ id }, api) => {
        await api.get("/checks/{id}", { path: { id } });
        return await api.get("/checks/{id}", { path: { id }, returns: Item });
      },
    }),
  },
});
`;

const api = "https://api.replayed.test/v1";

const exchange = (
  url: string,
  status: number,
  body: Exchange["answer"]["body"]
): Exchange => ({
  request: { method: "GET", url: `${api}${url}` },
  answer: { status, headers: { "content-type": "application/json" }, body },
});

/** Two pages of items, the second the last. */
const pages: FixtureCall[] = [
  {
    exchanges: [
      exchange("/items", 200, { items: [{ id: "1" }], next: "page-2" }),
    ],
    output: { items: [{ id: "1" }], next: "page-2" },
  },
  {
    exchanges: [
      exchange("/items?cursor=page-2", 200, {
        items: [{ id: "2" }],
        next: null,
      }),
    ],
    output: { items: [{ id: "2" }], next: null },
  },
];

const missing = exchange("/items/9", 404, { message: "No such item" });

/** Fixtures a connector that keeps to its vendor replays, and `cases`. */
const recorded = (cases: Fixtures["cases"] = []): Fixtures => ({
  personal: [],
  cases: [
    { tool: "items.list", args: {}, cursor: "cursor", calls: pages },
    {
      tool: "items.get",
      args: { id: "9" },
      error: "not_found",
      calls: [{ exchanges: [missing] }],
    },
    ...cases,
  ],
});

/** Builds the connector with `fixtures` beside it. */
const buildWith = async (fixtures: Fixtures): Promise<void> => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "replayed-"));
  folders.push(folder);
  writeFileSync(path.join(folder, "connector.ts"), connector);
  writeFileSync(path.join(folder, "fixtures.json"), JSON.stringify(fixtures));
  await buildConnectors(
    [path.join(folder, "connector.ts")],
    path.join(folder, "connectors.js")
  );
};

const refusal = "replayed doesn't replay its recorded vendor answers:\n";

describe(
  "connect's build, replaying a connector's recorded vendor answers",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("builds a connector whose every case replays as recorded", async () => {
      await expect(buildWith(recorded())).resolves.toBeUndefined();
    });

    it("replays each call in an isolate of its own, as connect calls it", async () => {
      const labelled = exchange("/labels", 200, { labels: [] });
      await expect(
        buildWith(
          recorded([
            {
              tool: "tags.list",
              args: {},
              cursor: "cursor",
              calls: [
                {
                  exchanges: [
                    labelled,
                    exchange("/tags", 200, { items: [{ id: "1" }], next: "2" }),
                  ],
                  output: { items: [{ id: "1" }], next: "2" },
                },
                {
                  exchanges: [
                    labelled,
                    exchange("/tags?cursor=2", 200, {
                      items: [{ id: "2" }],
                      next: null,
                    }),
                  ],
                  output: { items: [{ id: "2" }], next: null },
                },
              ],
            },
          ])
        )
      ).resolves.toBeUndefined();
    });

    it("replays what a recording keeps, its personal values replaced", async () => {
      const ada = "ada@acme.test";
      const captured = (url: string, answer: unknown): Captured => ({
        method: "GET",
        url: `${api}${url}`,
        body: "",
        status: 200,
        headers: { "content-type": "application/json" },
        answer: JSON.stringify(answer),
      });
      const { fixtures: kept } = recordedFixtures(
        {
          cases: [
            {
              tool: "items.list",
              args: {},
              cursor: "cursor",
              calls: [
                {
                  exchanges: [
                    captured("/items", {
                      items: [{ id: ada }],
                      next: `after-${ada}`,
                    }),
                  ],
                },
                {
                  exchanges: [
                    captured(
                      `/items?cursor=${encodeURIComponent(`after-${ada}`)}`,
                      { items: [{ id: "2" }], next: null }
                    ),
                  ],
                },
              ],
            },
          ],
        },
        { credentials: ["test-key-0123456789"], personal: [], secret: [] }
      );
      // The outputs a recording run makes of what is kept, as the tool
      // answers from it.
      // `after-ada@acme.test` is an address of its own, by the grammar.
      const outputs = [
        {
          items: [{ id: "person-1@example.com" }],
          next: "person-2@example.com",
        },
        { items: [{ id: "2" }], next: null },
      ];
      const recording: Fixtures = {
        ...kept,
        cases: kept.cases.map((each) => ({
          ...each,
          calls: each.calls.map((call, index) => ({
            ...call,
            output: outputs[index],
          })),
        })),
      };
      expect(JSON.stringify(recording)).not.toContain(ada);
      await expect(buildWith(recording)).resolves.toBeUndefined();
    });

    it("refuses output that doesn't match its recordings", async () => {
      // The vendor answered a number where the connector says a string.
      const numbered = exchange("/items/7", 200, { id: 7 });
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.get",
              args: { id: "7" },
              calls: [{ exchanges: [numbered], output: { id: "7" } }],
            },
          ])
        )
      ).rejects.toThrow(
        `${refusal}items.get (case 3): output doesn't match its recordings`
      );
      // The call answers, but not what it was recorded answering.
      const seven = exchange("/items/7", 200, { id: "7" });
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.get",
              args: { id: "7" },
              calls: [{ exchanges: [seven], output: { id: "8" } }],
            },
          ])
        )
      ).rejects.toThrow(
        `${refusal}items.get (case 3): output doesn't match its recordings: it answered {"id":"7"} on call 1`
      );
    });

    it("refuses a connector that sends a request its recording doesn't have, or sends one again", async () => {
      const elsewhere = exchange("/items/7?expand=all", 200, { id: "7" });
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.get",
              args: { id: "7" },
              calls: [{ exchanges: [elsewhere], output: { id: "7" } }],
            },
          ])
        )
      ).rejects.toThrow(
        /items\.get \(case 3\): output doesn't match its recordings: it sent GET https:\/\/api\.replayed\.test\/v1\/items\/7, which isn't recorded/u
      );
      const once = exchange("/checks/7", 200, { id: "7" });
      await expect(
        buildWith(
          recorded([
            {
              tool: "checks.get",
              args: { id: "7" },
              calls: [{ exchanges: [once], output: { id: "7" } }],
            },
          ])
        )
      ).rejects.toThrow(
        `${refusal}checks.get (case 3): output doesn't match its recordings: it sent GET ${api}/checks/7 again`
      );
    });

    it("refuses paging that never ends, or a list recorded on one page", async () => {
      // Its next comes back: the vendor pages in a circle.
      const again: FixtureCall = {
        exchanges: [
          exchange("/items?cursor=page-2", 200, {
            items: [{ id: "2" }],
            next: "page-2",
          }),
        ],
        output: { items: [{ id: "2" }], next: "page-2" },
      };
      const [first = again] = pages;
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.list",
              args: {},
              cursor: "cursor",
              calls: [first, again, again],
            },
          ])
        )
      ).rejects.toThrow(
        `items.list (case 3): paging never ends: its next "page-2" comes back`
      );
      // Past the vendor's last recorded page it still answers a next.
      const endless: FixtureCall = {
        exchanges: [
          exchange("/items?cursor=page-2", 200, {
            items: [{ id: "2" }],
            next: "page-3",
          }),
        ],
        output: { items: [{ id: "2" }], next: "page-3" },
      };
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.list",
              args: {},
              cursor: "cursor",
              calls: [first, endless],
            },
          ])
        )
      ).rejects.toThrow(
        `items.list (case 3): paging never ends: after the vendor's last recorded page it answers next "page-3"`
      );
      // One page proves nothing of the cursor: a list that drops it passes.
      await expect(
        buildWith(
          recorded([
            { tool: "items.list", args: {}, cursor: "cursor", calls: [first] },
          ])
        )
      ).rejects.toThrow(
        `items.list (case 3): only one page is recorded: record it with arguments that list more than a page`
      );
    });

    it("refuses an error mapped to the wrong kind", async () => {
      // The vendor's 403 is its rate limit, as its docs say and the
      // recording keeps: the connector declares nothing that says so.
      const limited = exchange("/items/8", 403, {
        error: { code: "rateLimitExceeded" },
      });
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.get",
              args: { id: "8" },
              error: "throttled",
              calls: [{ exchanges: [limited] }],
            },
          ])
        )
      ).rejects.toThrow(
        "items.get (case 3): errors map to the wrong kind: the vendor's 403 is recorded as throttled, and the call failed as access_denied"
      );
      // An error case the vendor answered: the call succeeding is wrong too.
      const found = exchange("/items/8", 200, { id: "8" });
      await expect(
        buildWith(
          recorded([
            {
              tool: "items.get",
              args: { id: "8" },
              error: "not_found",
              calls: [{ exchanges: [found] }],
            },
          ])
        )
      ).rejects.toThrow(
        "items.get (case 3): errors map to the wrong kind: the vendor's 200 is recorded as not_found, and the call succeeded"
      );
    });
  }
);

/** A release connector serving the MCP server `mcp` declares, as `name`. */
const served = (name: string, mcp: string): string =>
  `import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "${name}",
  title: "Tracker",
  mcp: ${mcp},
});
`;

/** Builds the release connector `source`, alone. */
const buildServed = async (source: string): Promise<void> => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "served-"));
  folders.push(folder);
  writeFileSync(path.join(folder, "connector.ts"), source);
  await buildConnectors(
    [path.join(folder, "connector.ts")],
    path.join(folder, "connectors.js")
  );
};

describe(
  "connect's build, of a release connector serving an MCP server",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("refuses one named, signing in or reached as only a connector made from a URL or built by a client is", async () => {
      const url = '"https://mcp.tracker.test/mcp"';
      const urlOnly =
        "is named or signs in as only a connector made from a URL or built by a client does";
      const [dcr, idNamed, client, inside, clientNamed] =
        await Promise.allSettled([
          buildServed(
            served("tracker", `{ url: ${url}, registration: "dcr" }`)
          ),
          buildServed(
            served(
              `mcp_${"a".repeat(32)}`,
              `{ url: ${url}, registration: "dcr" }`
            )
          ),
          buildServed(
            served("tracker", `{ url: ${url}, registration: "client" }`)
          ),
          buildServed(
            served(
              "tracker",
              '{ url: "http://10.0.0.8:8080/mcp", registration: { header: "x-api-key" }, network: "company" }'
            )
          ),
          // A client's connector serves no MCP server: one of its own, named
          // by a client connector's ID.
          buildServed(`import { auth, defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "cc_${"a".repeat(32)}",
  title: "Tracker",
  hosts: ["api.tracker.test"],
  auth: auth.apiKey({
    hosts: ["api.tracker.test"],
    header: "x-api-key",
    account: { url: "https://api.tracker.test/me", id: "/id" },
  }),
  tools: {},
});
`),
        ]);
      const refusedWith = (result: PromiseSettledResult<void>) =>
        result.status === "rejected" && result.reason instanceof Error
          ? result.reason.message.includes(urlOnly)
          : result.status;
      expect({
        dcr: dcr.status,
        idNamed: refusedWith(idNamed),
        client: refusedWith(client),
        inside: refusedWith(inside),
        clientNamed: refusedWith(clientNamed),
      }).toStrictEqual({
        dcr: "fulfilled",
        idNamed: true,
        client: true,
        inside: true,
        clientNamed: true,
      });
    });
  }
);

const connectors = path.join(import.meta.dirname, "../../packages/connectors");

/** Where the connector `name`'s own file `file` is. */
const fileOf = (name: string, file: string): string =>
  path.join(connectors, name, "src", file);

/**
 * Whether `file` of the connector `name` may import `source` while it is
 * bundled on the old kit: true, or the refusal's reason.
 */
const mayImport = (name: string, file: string, source: string) => {
  const why = importRefusal(
    path.join(connectors, name),
    source,
    fileOf(name, file)
  );
  return why === undefined || why.slice(why.indexOf(": ") + 2);
};

/** A declared connector whose one tool runs `load` first. */
const loading = (load: string): string =>
  `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "loading",
  title: "Loading",
  hosts: ["api.loading.test"],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: { url: "https://api.loading.test/v1/me", id: "/id" },
  }),
  tools: {
    "items.get": tool({
      description: "Gets an item",
      readOnly: true,
      reach: "company",
      routes: ["GET /items/{id}"],
      args: { id: v.string().segment() },
      returns: v.object({ id: v.string() }),
      handler: async ({ id }) => {
        ${load}
        return { id };
      },
    }),
  },
});
`;

/** Bundles `source` as the old kit bundles a connector, `declared` or not. */
const bundled = async (source: string, declared: boolean): Promise<string> => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "loading-"));
  folders.push(folder);
  writeFileSync(path.join(folder, "connector.ts"), source);
  try {
    await oldKitBundle(path.join(folder, "connector.ts"), declared);
    return "built";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe(
  "connect's build, of a declared connector its native syncs keep on the old kit",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("lets a declared tool's file import the SDK, its readers of formats and its own files, never a file of the old kit's or a parser of its own", () => {
      const oldKitOnly =
        "only the old kit's own files import it, so a declared tool brings none of the runtime.";
      const sdkOnly =
        "a connector imports @grasp-os/sdk/connector or @grasp-os/sdk/connector/formats and its own files, nothing else.";
      expect({
        sdk: mayImport(
          "google-workspace",
          "sheets.ts",
          "@grasp-os/sdk/connector"
        ),
        formats: mayImport(
          "microsoft-365",
          "word.ts",
          "@grasp-os/sdk/connector/formats"
        ),
        own: mayImport("google-workspace", "sheets.ts", "./drive.ts"),
        googleSyncs: mayImport(
          "google-workspace",
          "sheets.ts",
          "./google-sync.ts"
        ),
        googleEntry: mayImport("google-workspace", "gmail.ts", "./index.ts"),
        graphSyncs: mayImport("microsoft-365", "mail.ts", "./graph-sync.ts"),
        upAndBack: mayImport("microsoft-365", "mail.ts", "../src/mail-sync.ts"),
        runtime: mayImport(
          "microsoft-365",
          "mail.ts",
          "@grasp-os/runtime/connector"
        ),
        socket: mayImport(
          "google-workspace",
          "sheets.ts",
          "cloudflare:sockets"
        ),
        toolParser: mayImport("microsoft-365", "mail.ts", "parse5"),
        textReader: mayImport("microsoft-365", "onenote.ts", "./text.ts"),
        wordReader: mayImport("microsoft-365", "files.ts", "./word.ts"),
        textParser: mayImport("microsoft-365", "text.ts", "parse5"),
        wordParsers: [
          mayImport("microsoft-365", "word.ts", "fflate"),
          mayImport("microsoft-365", "word.ts", "saxes"),
        ],
        runtimeFormats: mayImport(
          "microsoft-365",
          "text.ts",
          "@grasp-os/runtime/connector/formats"
        ),
        readerZod: mayImport("microsoft-365", "text.ts", "zod"),
        readerSyncs: mayImport("microsoft-365", "word.ts", "./graph-sync.ts"),
        syncsEachOther: mayImport(
          "microsoft-365",
          "mail-sync.ts",
          "./graph-sync.ts"
        ),
        syncRuntime: mayImport(
          "google-workspace",
          "gmail-sync.ts",
          "@grasp-os/runtime/connector"
        ),
      }).toStrictEqual({
        sdk: true,
        formats: true,
        own: true,
        googleSyncs: oldKitOnly,
        googleEntry: oldKitOnly,
        graphSyncs: oldKitOnly,
        upAndBack: oldKitOnly,
        runtime: sdkOnly,
        socket: sdkOnly,
        toolParser: sdkOnly,
        textReader: true,
        wordReader: true,
        textParser: sdkOnly,
        wordParsers: [sdkOnly, sdkOnly],
        runtimeFormats: sdkOnly,
        readerZod: sdkOnly,
        readerSyncs: oldKitOnly,
        syncsEachOther: true,
        syncRuntime: true,
      });
    });

    it("refuses a declared connector whose bundle imports a module as it runs, as the connector target does", async () => {
      const asItRuns =
        "It imports a module as it runs: a connector imports nothing but the SDK and its own files, as it is built.";
      const computed =
        'const name = ["cloudflare", "sockets"].join(":");\n        await import(name);';
      const [plain, socket, computedDeclared, computedKit] = await Promise.all([
        bundled(loading(""), true),
        bundled(loading('await import("cloudflare:sockets");'), true),
        bundled(loading(computed), true),
        bundled(loading(computed), false),
      ]);
      expect({
        plain,
        // Left out of the bundle as the runtime's are, before any resolver
        // sees it: refused as it is left in.
        socket: socket.endsWith(asItRuns),
        computedDeclared: computedDeclared.endsWith(asItRuns),
        computedKit,
      }).toStrictEqual({
        plain: "built",
        socket: true,
        computedDeclared: true,
        computedKit: "built",
      });
    });
  }
);

/** A suite's connector: its sign-in pins the organization's tenant, for the provider `suite`. */
const suiteApp = `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "suite-app",
  provider: "suite",
  title: "Suite",
  hosts: ["api.suite.test"],
  auth: auth.oauth2({
    authorizeUrl: "https://login.suite.test/{tenant}/oauth2/authorize",
    tokenUrl: "https://login.suite.test/{tenant}/oauth2/token",
    scopes: { openid: "Sign you in", "Items.Read": "Read your items" },
    tenant: "guid",
    idToken: {
      issuer: "https://login.suite.test/{tenant}/v2.0",
      subject: "oid",
      email: ["email"],
      claims: { tid: "{tenant}" },
    },
  }),
  tools: {
    "items.get": tool({
      description: "Gets an item",
      readOnly: true,
      reach: "own",
      scopes: ["Items.Read"],
      routes: ["GET /v1/items/{id}"],
      args: { id: v.string().segment() },
      returns: v.object({ id: v.string() }),
      handler: async ({ id }) => ({ id }),
    }),
  },
});
`;

/** Builds the connectors at `entries` and `sources`, each written to a file of its own, as one release. */
const buildRelease = async (
  entries: readonly string[],
  sources: readonly string[]
): Promise<void> => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "release-"));
  folders.push(folder);
  const written = sources.map((source, at) => {
    const own = path.join(folder, `connector-${at}`);
    mkdirSync(own);
    writeFileSync(path.join(own, "connector.ts"), source);
    return path.join(own, "connector.ts");
  });
  await buildConnectors(
    [...entries, ...written],
    path.join(folder, "connectors.js")
  );
};

describe(
  "connect's build, of a release as a whole",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("refuses a connector without a provider record that no suite's record signs in for", async () => {
      // Connect's sample connector of the old kit runs on Microsoft 365's
      // connections: a release without that suite has nothing it signs in with.
      await expect(
        buildRelease(
          [path.join(import.meta.dirname, "test/fixtures/sample-connector.ts")],
          [suiteApp]
        )
      ).rejects.toThrow(
        "sample carries no provider record, and no suite's signs in for it"
      );
    });

    it("refuses a connector serving an MCP server under a suite's name, beside the suite's connector", async () => {
      await expect(buildRelease([], [suiteApp])).resolves.toBeUndefined();
      await expect(
        buildRelease(
          [],
          [
            suiteApp,
            served(
              "suite",
              '{ url: "https://mcp.suite.test/mcp", registration: "dcr" }'
            ),
          ]
        )
      ).rejects.toThrow(
        "suite serves an MCP server under another connector's provider"
      );
    });

    it("refuses a connector the release ships that declares an event the web doesn't word, and builds the same connector for a test", async () => {
      // Connect's sample CRM declares two events, neither one of the
      // release's own types, and a sync, which is no event to word.
      const deals = path.join(
        import.meta.dirname,
        "test/fixtures/sample-deals/connector.ts"
      );
      await expect(refuseUnwordedEvents([deals])).rejects.toThrow(
        "declares the event sample-deals/deal.won, which isn't one of ownEventTypes"
      );
      await expect(buildRelease([deals], [])).resolves.toBeUndefined();
      await expect(
        refuseUnwordedEvents(connectorEntries())
      ).resolves.toBeUndefined();
    });
  }
);

describe("connect's build, holding a connector to the mirror rule", () => {
  afterAll(() => {
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("refuses a connector held to its vendor's spec that keeps the vendor's operation names beside it too", async () => {
    mkdirSync(scratch, { recursive: true });
    const folder = mkdtempSync(path.join(scratch, "named-"));
    folders.push(folder);
    const pipedrive = path.join(import.meta.dirname, "test/fixtures/pipedrive");
    writeFileSync(
      path.join(folder, "connector.ts"),
      `export { default } from ${JSON.stringify(path.join(pipedrive, "connector.ts"))};\n`
    );
    copyFileSync(
      path.join(pipedrive, "openapi.yaml"),
      path.join(folder, "openapi.yaml")
    );
    writeFileSync(
      path.join(folder, "operations.json"),
      JSON.stringify({
        sources: [
          {
            url: "https://developers.example.test/openapi.yaml",
            sha256: "0".repeat(64),
          },
        ],
        operations: {},
      })
    );
    await expect(
      buildConnectors(
        [path.join(folder, "connector.ts")],
        path.join(folder, "connectors.js")
      )
    ).rejects.toThrow("keep no operations.json beside it");
  });
});
