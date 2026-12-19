import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  connectorManifestSchema,
  manifestMethod,
} from "@grasp-os/runtime/connector";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { buildConnectorSdk, connectorBuilder } from "./build-connectors.ts";
import { releaseEgress } from "./src/connector.ts";
import type { ConnectorFiles } from "./src/connector.ts";
import { generateConnector } from "./src/openapi-source.ts";

// The compiler's `connector` target, as connect's build runs it in Node
// and core in the bundler's isolate: a connector's own files in,
// one ES module out. The ways it can go wrong first: a connector importing
// a package, Node's or the runtime's own modules, the runtime past the
// SDK, a file outside its folder, or code from a URL, any of which would
// run in its isolate unreviewed.

const entry = "src/index.ts";

const connector = `import { defineConnector } from "@grasp-os/sdk/connector";
import { title } from "./title.ts";

export default defineConnector({
  id: "tracker",
  name: title,
  mcp: { url: "https://mcp.tracker.test/mcp", registration: "dcr" },
});
`;

/** A connector's folder of `files`, by path, with `src/index.ts` its entry. */
const folder = (files: Record<string, string>): ConnectorFiles => ({
  entry,
  read: (file) => (Object.hasOwn(files, file) ? files[file] : undefined),
});

const ownFiles = {
  "src/title.ts": 'export const title: string = "Tracker";\n',
  "outside.ts": "export {};\n",
};

/** A declared connector whose one tool reads `html` with `read`. */
const reading = (imports: string, read: string): string =>
  `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";
${imports}
export default defineConnector({
  id: "pages",
  name: "Pages",
  hosts: ["api.pages.test"],
  auth: auth.apiKey({
    header: "x-api-key",
    account: { url: "https://api.pages.test/me", id: "/id" },
  }),
  tools: {
    "pages.read": tool({
      description: "Reads a page's HTML",
      readOnly: true,
      reach: "company",
      routes: ["GET /pages/{id}"],
      args: { html: v.string() },
      returns: v.object({ elements: v.number() }),
      handler: async (_ctx, { html }) => ({ elements: ${read} }),
    }),
  },
});
`;

const isModule = (
  value: unknown
): value is {
  default: {
    fetch: (request: Request, env?: object, ctx?: object) => Promise<Response>;
  };
} => typeof value === "object" && value !== null && "default" in value;

/** A vendor's spec of three operations, as the OpenAPI generator reads it. */
const dealsSpec = JSON.stringify({
  openapi: "3.0.1",
  info: { title: "Deals", version: "1.0.0" },
  servers: [{ url: "https://api.deals.test/v1" }],
  components: {
    securitySchemes: {
      api_key: { type: "apiKey", name: "x-api-key", in: "header" },
    },
  },
  security: [{ api_key: [] }],
  paths: {
    "/deals": {
      get: {
        operationId: "getDeals",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { id: { type: "integer" } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/deals/{id}": {
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer" } },
      ],
      get: {
        operationId: "getDeal",
        responses: { "200": { description: "ok" } },
      },
      patch: {
        operationId: "updateDeal",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { title: { type: "string" } },
              },
            },
          },
        },
        responses: { "200": { description: "ok" } },
      },
    },
  },
});

/**
 * A connector of generated tools whose entry notes in `globalThis.built`
 * each tool as it is built: a getter when it first runs, a plain value
 * when its module is evaluated.
 */
const generatedConnector = `import { auth, defineConnector } from "@grasp-os/sdk/connector";
import type { ConnectorTool } from "@grasp-os/sdk/connector";
import { base, hosts, signIn, tools } from "./tools.gen.ts";

const built = new Set<string>();
Reflect.set(globalThis, "built", built);
const noted: Record<string, ConnectorTool> = {};
for (const [name, own] of Object.entries(Object.getOwnPropertyDescriptors(tools))) {
  if (own.get === undefined) {
    built.add(name);
  }
  Object.defineProperty(noted, name, {
    enumerable: true,
    get: () => {
      built.add(name);
      return own.get === undefined ? own.value : own.get.call(tools);
    },
  });
}

export default defineConnector({
  id: "deals",
  name: "Deals",
  hosts,
  base,
  auth: auth.apiKey({
    ...signIn,
    account: { url: "https://api.deals.test/v1/me", id: "/id" },
  }),
  tools: noted,
});
`;

/** The tools `generatedConnector` has built so far, in the order it built them. */
const builtNow = (): string[] => {
  const built: unknown = Reflect.get(globalThis, "built");
  return built instanceof Set ? [...built].map(String) : [];
};

const byText = (one: string, other: string): number => one.localeCompare(other);

const importing = (source: string): string =>
  connector
    .replace('import { title } from "./title.ts";\n', "")
    .replace(
      "export default",
      `import { title } from ${JSON.stringify(source)};\nexport default`
    );

// Each builder bundles the SDK and starts esbuild's WebAssembly, which
// took past the default 5 seconds cold.
describe("a connector's build", { timeout: 120_000 }, () => {
  it("passes only the request unless a release build opts in and the call supplies egress", async () => {
    const build = await connectorBuilder();
    const request = new Request("https://connector.internal/mcp");
    const files = folder({
      [entry]: `export default {
        fetch: (request, ...extra) => Response.json([request.url, ...extra]),
      };`,
      releaseEgress: "true",
    });
    const load = async (input: ConnectorFiles) => {
      const built = await build(input);
      if (!built.ok) {
        throw new Error(built.refusals.join("\n"));
      }
      const loaded: unknown = await import(
        `data:text/javascript,${encodeURIComponent(built.code)}`
      );
      if (!isModule(loaded)) {
        throw new Error("Expected a connector module");
      }
      return async (env?: object, ctx?: object) => {
        const answer = await loaded.default.fetch(request, env, ctx);
        return await answer.json();
      };
    };
    const client = await load(files);
    const retained = await load({ ...files, [releaseEgress]: true });
    const env = { egress: "environment" };
    const props = { egress: "call", expiresAt: 123 };
    const ctx = { props, other: "context" };
    await expect(client(env, ctx)).resolves.toStrictEqual([request.url]);
    await expect(retained()).resolves.toStrictEqual([request.url]);
    await expect(
      retained(env, { props: { expiresAt: 123 } })
    ).resolves.toStrictEqual([request.url]);
    await expect(retained(env, ctx)).resolves.toStrictEqual([
      request.url,
      props,
    ]);
  });

  it("is one module of the SDK and its own files, whose server answers its manifest, and refuses every other import", async () => {
    const build = await connectorBuilder();
    const built = await build(folder({ [entry]: connector, ...ownFiles }));
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "connector-")),
      "connector.mjs"
    );
    writeFileSync(file, built.ok ? built.code : "");
    const loaded: unknown = await import(pathToFileURL(file).href);
    const answer = isModule(loaded)
      ? await loaded.default.fetch(
          new Request("https://connector.internal/mcp", {
            method: "POST",
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "grasp-os/manifest",
              params: {},
            }),
          })
        )
      : undefined;
    const imports = [
      "zod",
      "node:fs",
      "cloudflare:workers",
      "@grasp-os/runtime/connector",
      "@grasp-os/runtime/connector/formats",
      "parse5",
      "../../outside.ts",
      "/outside.ts",
      "https://code.example.test/code.js",
      "./missing.ts",
    ];
    const refused: Record<string, boolean | "built"> = {};
    for (const source of imports) {
      // oxlint-disable-next-line no-await-in-loop -- one build at a time
      const each = await build(
        folder({ [entry]: `import "${source}";\n${connector}`, ...ownFiles })
      );
      refused[source] = each.ok
        ? "built"
        : each.refusals.some((text) => text.includes("nothing else"));
    }
    expect({
      built: built.ok,
      manifest: await answer?.json(),
      refused,
    }).toMatchObject({
      built: true,
      manifest: {
        result: {
          name: "tracker",
          title: "Tracker",
          mcp: { url: "https://mcp.tracker.test/mcp", registration: "dcr" },
          actions: {},
        },
      },
      refused: Object.fromEntries(imports.map((source) => [source, true])),
    });
  });

  it("carries the SDK's readers of formats only into a connector that imports them, whose refusals are the SDK's tool errors", async () => {
    const build = await connectorBuilder();
    const [withFormats, without] = await Promise.all([
      build(
        folder({
          [entry]: reading(
            'import { readHtml } from "@grasp-os/sdk/connector/formats";',
            "readHtml(html).childNodes.length"
          ),
        })
      ),
      build(folder({ [entry]: reading("", "html.length") })),
    ]);
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "connector-")),
      "connector.mjs"
    );
    writeFileSync(file, withFormats.ok ? withFormats.code : "");
    const loaded: unknown = await import(pathToFileURL(file).href);
    const call = async (html: string): Promise<unknown> => {
      if (!isModule(loaded)) {
        return undefined;
      }
      const answer = await loaded.default.fetch(
        new Request("https://connector.internal/mcp", {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "pages.read", arguments: { html } },
          }),
        })
      );
      return await answer.json();
    };
    // parse5's own words, which only its code carries.
    const parser = "unexpected-question-mark-instead-of-tag-name";
    expect({
      withFormats: withFormats.ok && withFormats.code.includes(parser),
      without: without.ok && without.code.includes(parser),
      read: await call("<p>One</p>"),
      tooDeep: await call("<div>".repeat(600)),
    }).toMatchObject({
      withFormats: true,
      without: false,
      read: { result: { structuredContent: { elements: 1 } } },
      tooDeep: {
        result: {
          isError: true,
          structuredContent: { error: { code: "too_large" } },
        },
      },
    });
  });

  it("refuses the SDK's modules by their file names, and reads a file of the connector's own of that name as its own", async () => {
    const [build, { entries, files }] = await Promise.all([
      connectorBuilder(),
      buildConnectorSdk(),
    ]);
    const entryFiles = Object.values(entries);
    const shared = Object.keys(files).find(
      (file) => !entryFiles.includes(file)
    );
    const [entryFile] = entryFiles;
    const refused = async (source: string): Promise<boolean | "built"> => {
      const built = await build(
        folder({ [entry]: importing(source), ...ownFiles })
      );
      return built.ok
        ? "built"
        : built.refusals.some((text) => text.includes("nothing else"));
    };
    const own = await build(
      folder({
        [entry]: importing(`./${shared}`),
        [`src/${shared}`]: 'export const title = "Own";\n',
      })
    );
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "connector-")),
      "connector.mjs"
    );
    writeFileSync(file, own.ok ? own.code : "");
    const loaded: unknown = await import(pathToFileURL(file).href);
    const manifest = isModule(loaded)
      ? await loaded.default.fetch(
          new Request("https://connector.internal/mcp", {
            method: "POST",
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "grasp-os/manifest",
              params: {},
            }),
          })
        )
      : undefined;

    expect({
      sharedNamed: shared?.endsWith(".js"),
      shared: await refused(`./${shared}`),
      bareShared: await refused(`${shared}`),
      entry: await refused(`./${entryFile}`),
      own: await manifest?.json(),
    }).toMatchObject({
      sharedNamed: true,
      shared: true,
      bareShared: true,
      entry: true,
      own: { result: { name: "tracker", title: "Own" } },
    });
  });

  it("refuses a module that imports what it computes as it runs, or that esbuild only warns of", async () => {
    const build = await connectorBuilder();
    const computed = await build(
      folder({
        [entry]: `${connector}Reflect.set(globalThis, "load", (name: string) => import(name));\n`,
        ...ownFiles,
      })
    );
    const warned = await build(
      folder({
        [entry]: `${connector}export const twice = { key: 1, key: 2 };\n`,
        ...ownFiles,
      })
    );
    expect({
      computed: computed.ok ? "built" : computed.refusals,
      warned: warned.ok ? "built" : warned.refusals,
    }).toStrictEqual({
      computed: [
        "It imports a module as it runs: a connector imports nothing but the SDK and its own files, as it is built.",
      ],
      warned: ['Duplicate key "key" in object literal'],
    });
  });

  it("generates a connector whose manifest connect takes, whomever its tools are said to reach", async () => {
    const responses = {
      "200": {
        description: "ok",
        content: { "application/json": { schema: { type: "object" } } },
      },
    };
    const invoicesSpec = JSON.stringify({
      openapi: "3.0.1",
      info: { title: "Invoices", version: "1.0.0" },
      servers: [{ url: "https://api.deals.test/v1" }],
      components: {
        securitySchemes: {
          api_key: { type: "apiKey", name: "x-api-key", in: "header" },
        },
      },
      security: [{ api_key: [] }],
      paths: {
        "/deals": { get: { operationId: "getDeals", responses } },
        "/invoices": {
          get: { operationId: "getInvoices", responses },
        },
      },
    });
    const build = await connectorBuilder();
    const toolsWith = async (options?: { reach: "company" }) => {
      const { source } = await generateConnector(
        invoicesSpec,
        "https://developers.deals.test/openapi.json",
        options
      );
      const built = await build(
        folder({ [entry]: generatedConnector, "src/tools.gen.ts": source })
      );
      const file = path.join(
        mkdtempSync(path.join(tmpdir(), "connector-")),
        "connector.mjs"
      );
      writeFileSync(file, built.ok ? built.code : "");
      const loaded: unknown = await import(pathToFileURL(file).href);
      const answer = isModule(loaded)
        ? await loaded.default.fetch(
            new Request("https://connector.internal/mcp", {
              method: "POST",
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: manifestMethod,
                params: {},
              }),
            })
          )
        : undefined;
      const { result } = z
        .object({ result: connectorManifestSchema })
        .parse(await answer?.json());
      return Object.keys(result.actions).toSorted(byText);
    };

    expect({
      unsaid: await toolsWith(),
      company: await toolsWith({ reach: "company" }),
    }).toStrictEqual({
      unsaid: ["deals.getDeals"],
      company: ["deals.getDeals", "invoices.getInvoices"],
    });
  });

  it("builds a generated connector's tool in its isolate only when a call or the list reads it", async () => {
    const { source, spec } = await generateConnector(
      dealsSpec,
      "https://developers.deals.test/openapi.json"
    );
    const build = await connectorBuilder();
    const built = await build(
      folder({ [entry]: generatedConnector, "src/tools.gen.ts": source })
    );
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "connector-")),
      "connector.mjs"
    );
    writeFileSync(file, built.ok ? built.code : "");
    const loaded: unknown = await import(pathToFileURL(file).href);
    const ask = async (method: string, params: object): Promise<unknown> => {
      if (!isModule(loaded)) {
        return undefined;
      }
      const answer = await loaded.default.fetch(
        new Request("https://connector.internal/mcp", {
          method: "POST",
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        })
      );
      return await answer.json();
    };
    const names = spec.operations.map(({ name }) => name);
    const [called] = names;
    const atLoad = builtNow();
    // An argument it doesn't declare: refused by its own schema, sending
    // nothing to the vendor.
    const call = await ask("tools/call", {
      name: called,
      arguments: { unknown: true },
    });
    const afterCall = builtNow();
    const list = await ask("tools/list", {});
    expect({
      atLoad,
      call,
      afterCall,
      afterList: builtNow().toSorted(byText),
      listed: names.length,
    }).toMatchObject({
      atLoad: [],
      call: { result: { isError: true } },
      afterCall: [called],
      afterList: names.toSorted(byText),
      listed: 3,
    });
    expect(list).toMatchObject({
      result: { tools: names.map((name) => ({ name })) },
    });
  });
});
