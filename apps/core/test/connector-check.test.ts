import { startSpecReader } from "@grasp-os/compiler";
import { specPart } from "@grasp-os/compiler/connector-check";
import { toolContractOf } from "@grasp-os/runtime/connector";
import { connectorCodeMaxLength } from "@grasp-os/shared/connectors";
import { isRecord } from "@grasp-os/shared/json";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import pipedrive from "../../connect/test/fixtures/pipedrive/connector.ts";
import {
  checkConnector,
  checkConnectorMirror,
  generateConnectorTools,
} from "../src/connections/connector-check.ts";
import { PlatformBoundError } from "../src/sandbox/platform-sandbox.ts";
import { inOrderReader } from "../src/sandbox/session.ts";
import { recordedControlUrl } from "./connect-providers.ts";
import { explodingTypes } from "./on-prem/builds-harness.ts";
import { sandboxStopping } from "./sandbox-stopping.ts";
import { testBinding } from "./test-env.ts";

// A connector's source checked, and its tools generated from a spec, in the
// sandbox (src/connections/connector-check.ts), from its threat model: a spec
// is hostile input read only there, and stops at the sandbox's bounds as the
// spec's own verdict; source that imports past the SDK or holds the type
// checker says so where it does; and what the sandbox stops for the load is no
// verdict. Pipedrive's fixture is the connector of record, its spec beside it.

const fixtureFolder = "../../connect/test/fixtures/pipedrive/";

/** Pipedrive's fixture, as its files: its code and its spec. */
const fixture = import.meta.glob<string>(
  "../../connect/test/fixtures/pipedrive/**/*.{ts,yaml}",
  { query: "?raw", import: "default", eager: true }
);

/** The fixture's file `name`. */
const fixtureFile = (name: string): string => {
  const text = fixture[`${fixtureFolder}${name}`];
  if (text === undefined) {
    throw new Error(`No ${name} in Pipedrive's fixture.`);
  }
  return text;
};

/** Pipedrive's source: every TypeScript file of its folder, by its path there. */
const files: Record<string, string> = Object.fromEntries(
  Object.entries(fixture).flatMap(([at, text]) =>
    at.endsWith(".ts") ? [[at.slice(fixtureFolder.length), text]] : []
  )
);

const spec = new TextEncoder().encode(fixtureFile("openapi.yaml"));

const specUrl = pipedrive.declaration.openapi?.url ?? "";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** Whose checks these are, within the builders' share of the sandbox. */
const whose = "connector:test";

/** What a connector's isolate answers of its tools: plain data, any of it. */
type AnsweredTools = Record<
  string,
  { routes: readonly string[]; args: Record<string, unknown>; returns: unknown }
>;

/**
 * What Pipedrive's isolate answers of its shapes and manifest, as plain
 * data, with `change` made to its tools first.
 */
const answered = (
  change?: (tools: AnsweredTools) => void,
  changeManifest?: (manifest: typeof pipedrive.manifest) => void
): { declared: unknown; manifest: unknown } => {
  const { base, openapi, tools = {} } = pipedrive.declaration;
  const declared = structuredClone({
    base,
    openapi,
    tools: Object.fromEntries(
      Object.entries(tools).map(([name, { routes, args, returns }]) => [
        name,
        { routes, args, returns },
      ])
    ) satisfies AnsweredTools,
  });
  change?.(declared.tools);
  const manifest = structuredClone(pipedrive.manifest);
  changeManifest?.(manifest);
  return { declared, manifest };
};

/** Gives `deals.get` one argument, its `id` as `deal`: a field the vendor's spec doesn't have. */
const renameArgument = (tools: AnsweredTools): void => {
  const get = tools["deals.get"];
  if (get !== undefined) {
    get.args = { deal: get.args.id };
  }
};

/**
 * What the naming rule alone says of Pipedrive's tools: two take the
 * vendor's operation names, which only its spec says are theirs.
 */
const withoutSpec = [
  "deals.products.getDealsProducts: GET /deals/products is named deals.products.list.",
  "deals.products.getDealProducts: GET /deals/{id}/products is named deals.products.list.",
];

/** `env` with a sandbox host that stops every run with `verdict`. */
const stoppedWith = (verdict: string) => ({
  ...env,
  SANDBOX_HOST: sandboxStopping({ verdict }).host,
});

/** A connector's diagnostics as `rule@line`, or `rule` where it has no line. */
const placed = ({
  diagnostics,
}: {
  diagnostics: readonly { rule: string; line?: number }[];
}): string[] =>
  diagnostics.map(({ rule, line }) =>
    line === undefined ? rule : `${rule}@${line}`
  );

/** An answer of 200 with the schema of \`name\`. */
const ok = (name: string) => ({
  "200": {
    description: "ok",
    content: {
      "application/json": {
        schema: { $ref: `#/components/schemas/${name}` },
      },
    },
  },
});

/** An answer of 200 with the schema of `name`, as JSON text. */
const answer200 = (name: string) =>
  `{"200":{"description":"ok","content":{"application/json":{"schema":{"$ref":"#/components/schemas/${name}"}}}}}`;

const idParameter = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "integer" },
};

/** A spec of one deal's route, its \`schemas\` and \`paths\` added. */
const dealSpec = (
  schemas: Record<string, unknown> = {},
  paths: Record<string, unknown> = {}
) => ({
  openapi: "3.1.0",
  info: { title: "Deals", version: "1" },
  servers: [{ url: "https://api.example.test/v1" }],
  components: {
    schemas: {
      Deal: {
        type: "object",
        properties: { id: { type: "integer" }, title: { type: "string" } },
      },
      ...schemas,
    },
  },
  paths: {
    "/deals/{id}": {
      get: {
        operationId: "getDeal",
        parameters: [idParameter],
        responses: ok("Deal"),
      },
      patch: {
        operationId: "updateDeal",
        parameters: [idParameter],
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
        responses: ok("Deal"),
      },
    },
    ...paths,
  },
});

/** {@link dealSpec}'s text with \`value\` put at \`path\`, key by key. */
const dealSpecWith = (path: readonly string[], value: unknown): string => {
  const document = dealSpec();
  let at: unknown = document;
  for (const key of path.slice(0, -1)) {
    if (!isRecord(at)) {
      throw new Error(`No ${key} in the spec.`);
    }
    at = at[key];
  }
  const last = path.at(-1);
  if (!isRecord(at) || last === undefined) {
    throw new Error("No place for the value in the spec.");
  }
  at[last] = value;
  return JSON.stringify(document);
};

/** What generating tools from \`spec\` (its text or bytes) refuses, by its first message. */
const refusalOf = async (given: string | Uint8Array): Promise<string> => {
  const answer = await generateConnectorTools(
    env,
    whose,
    typeof given === "string" ? new TextEncoder().encode(given) : given,
    "https://api.example.test/openapi.json"
  );
  return answer.ok
    ? "generated"
    : answer.diagnostics
        .map(({ rule, message }) => `${rule} ${message}`)
        .join("\n");
};

describe("a connector's source, checked in the sandbox", () => {
  it("checks Pipedrive's source clean against the connector SDK's types, and gives its built code", async () => {
    const checked = await checkConnector(env, whose, {
      files,
      entry: "connector.ts",
    });

    expect({
      diagnostics: checked.diagnostics,
      exportsItsServer: checked.code?.includes("fetch") === true,
    }).toStrictEqual({ diagnostics: [], exportsItsServer: true });
  });

  it("says where a type is wrong and where it imports past the SDK, and gives no code", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": [
          'import { readFileSync } from "node:fs";',
          'import { defineConnector } from "@grasp-os/sdk/connector";',
          "",
          "export const title: string = 42;",
          "export default { defineConnector, readFileSync };",
          "",
        ].join("\n"),
      },
      entry: "connector.ts",
    });

    expect({
      placed: placed(checked),
      saysTheImport: checked.diagnostics
        .find(({ rule }) => rule === "build")
        ?.message.includes(
          '"connector.ts" imports "node:fs": a connector imports @grasp-os/sdk/connector or @grasp-os/sdk/connector/formats and its own files, nothing else.'
        ),
      code: checked.code,
    }).toStrictEqual({
      placed: ["TS2591@1", "TS2322@4", "build"],
      saysTheImport: true,
      code: undefined,
    });
  });

  it("refuses code larger than a connector may have, as connect would refuse it to add, and gives no code", async () => {
    // Pipedrive with a table its code carries: its title, so the build
    // keeps it.
    const connector = files["connector.ts"] ?? "";
    const checked = await checkConnector(env, whose, {
      files: {
        ...files,
        "table.ts": `export const table: string = "${"x".repeat(connectorCodeMaxLength)}";\n`,
        "connector.ts": `import { table } from "./table.ts";\n${connector.replace('name: "Pipedrive",', "name: table,")}`,
      },
      entry: "connector.ts",
    });

    expect({
      carriesTable: connector.includes('name: "Pipedrive",'),
      diagnostics: checked.diagnostics,
      code: checked.code,
    }).toStrictEqual({
      carriesTable: true,
      diagnostics: [
        {
          rule: "limits",
          severity: "error",
          message:
            "The connector's built code comes to more than 1 MiB, more than a connector may have. Keep large tables and other data out of its code, and keep only the tools it needs.",
        },
      ],
      code: undefined,
    });
  });

  it("refuses files that aren't a connector's own TypeScript before anything is checked", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": "export default 1;",
        "types.d.ts": "",
        "../outside.ts": "",
        "node_modules/x/index.ts": "",
        "page.tsx": "",
      },
      entry: "index.ts",
    });

    expect(
      checked.diagnostics.map(({ file, rule }) => `${rule} ${file ?? ""}`)
    ).toStrictEqual([
      "files types.d.ts",
      "files ../outside.ts",
      "files node_modules/x/index.ts",
      "files page.tsx",
      "files ",
    ]);
  });

  it("stops a type that expands without end at the check's ceiling, and says what to change", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": `import { defineConnector } from "@grasp-os/sdk/connector";\n${explodingTypes}\nexport default defineConnector;\n`,
      },
      entry: "connector.ts",
    });

    expect(
      checked.diagnostics.filter(({ rule }) => rule === "limits")
    ).toStrictEqual([
      {
        rule: "limits",
        severity: "error",
        message:
          "The type check of the connector's files needs more memory than one check may use. A type that keeps expanding, one very large type or code nested very deeply is the usual cause. Simplify the connector's types, or split a very large file.",
      },
    ]);
  });
});

// As text: the test's own stack would not hold the object.
const nestedSpec = (depth: number): Uint8Array => {
  const nested = `${'{"type":"object","properties":{"next":'.repeat(depth)}{"type":"string"}${"}}".repeat(depth)}`;
  const text = JSON.stringify(
    dealSpec(
      { Nested: "nested" },
      {
        "/nested/{id}": {
          get: { parameters: [idParameter], responses: ok("Nested") },
        },
      }
    )
  ).replace('"Nested":"nested"', `"Nested":${nested}`);
  return new TextEncoder().encode(text);
};

// One schema of 100 fields, each named by 40 of `letter`, answered by
// 100 operations: about 800,000 characters of source either way, and
// with "€" (three bytes in UTF-8) about 1.6 MB.
const specOf = (letter: string): Uint8Array => {
  const properties = Object.fromEntries(
    Array.from({ length: 100 }, (_, at) => [
      `${letter.repeat(40)}${at}`,
      { type: "string" },
    ])
  );
  const paths = Object.fromEntries(
    Array.from({ length: 100 }, (_, at) => [
      `/things${at}/{id}`,
      {
        get: {
          operationId: `getThing${at}`,
          parameters: [idParameter],
          responses: ok("Shared"),
        },
      },
    ])
  );
  return new TextEncoder().encode(
    JSON.stringify(dealSpec({ Shared: { type: "object", properties } }, paths))
  );
};

const redirecting = (declaresSpec: boolean) => {
  const given = answered(undefined, (manifest) => {
    const get = manifest.actions["deals.get"];
    if (get !== undefined) {
      get.routes = get.routes.map((route) => ({
        ...route,
        redirects: ["*.files.example.test"],
      }));
    }
  });
  if (!declaresSpec && isRecord(given.declared)) {
    Reflect.deleteProperty(given.declared, "openapi");
  }
  return given;
};

const one = (name: string) => ({
  get: { parameters: [idParameter], responses: ok(name) },
});

const toolsGenerated = async (letter: string) =>
  await generateConnectorTools(
    env,
    whose,
    specOf(letter),
    "https://api.example.test/openapi.json"
  );

const pipedriveFindings = async (
  declared: { declared: unknown; manifest: unknown },
  given?: Uint8Array
): Promise<string[]> => {
  const diagnostics = await checkConnectorMirror(env, whose, declared, given);
  return diagnostics.map(({ rule, message }) => `${rule} ${message}`);
};

/** What the check says of the connector, its `openapi` saying `said` too. */
const saying = async (said: Record<string, unknown>) => {
  const given = answered();
  const declared = isRecord(given.declared) ? given.declared : {};
  const openapi = isRecord(declared.openapi) ? declared.openapi : {};
  const diagnostics = await checkConnectorMirror(
    env,
    whose,
    {
      ...given,
      declared: { ...declared, openapi: { ...openapi, ...said } },
    },
    spec
  );
  return diagnostics.map(({ rule, message }) => `${rule} ${message}`);
};

describe("a connector's spec, read in the sandbox", () => {
  it("generates Pipedrive's tools from its spec exactly as the repo's script did", async () => {
    const answer = await generateConnectorTools(env, whose, spec, specUrl, {
      scheme: "api_key",
      reach: "company",
    });

    expect(answer.ok && answer.source).toBe(files["tools.gen.ts"]);
  });

  it("refuses a malformed spec where it goes wrong, naming the place and what was expected there", async () => {
    const deal = ["paths", "/deals/{id}"];
    const malformed: Record<string, string> = {
      paths: dealSpecWith(["paths"], 5),
      parameters: dealSpecWith([...deal, "get", "parameters"], { id: 1 }),
      requestBody: dealSpecWith([...deal, "patch", "requestBody"], "json"),
      responses: dealSpecWith([...deal, "get", "responses"], [200]),
      schema: dealSpecWith(
        ["components", "schemas", "Deal", "properties"],
        ["id"]
      ),
      refNowhere: dealSpecWith(
        [...deal, "get", "parameters"],
        [{ $ref: "#/components/parameters/Id" }]
      ),
      refItself: dealSpecWith(["components", "schemas", "Deal"], {
        $ref: "#/components/schemas/Deal",
      }),
      refOutside: dealSpecWith(["components", "schemas", "Deal"], {
        $ref: "https://169.254.169.254/latest/meta-data#/x",
      }),
      // What stands beside a reference would win over what it refers to.
      refBesideIn: dealSpecWith(
        [...deal, "patch", "parameters"],
        [{ $ref: "#/paths/~1deals~1{id}/get/parameters/0", in: "query" }]
      ),
      refBesideName: dealSpecWith(
        [...deal, "patch", "parameters"],
        [{ $ref: "#/paths/~1deals~1{id}/get/parameters/0", name: 42 }]
      ),
      // Where OpenAPI has no reference, the parser would still resolve one.
      refInMediaType: dealSpecWith(
        [...deal, "get", "responses", "200", "content", "application/json"],
        { $ref: "#/components/schemas/Deal" }
      ),
      refInFlows: dealSpecWith(["components", "securitySchemes"], {
        oauth: { type: "oauth2", flows: { $ref: "#/info" } },
      }),
      refInServerVariable: dealSpecWith(
        ["servers"],
        [
          {
            url: "https://{region}.example.test/v1",
            variables: { region: { $ref: "#/info/title" } },
          },
        ]
      ),
      refAtRoot: JSON.stringify({ ...dealSpec(), $ref: "#/info" }),
    };
    const refusals = await Promise.all(
      Object.entries(malformed).map(
        async ([name, text]) => [name, await refusalOf(text)] as const
      )
    );

    expect(Object.fromEntries(refusals)).toStrictEqual({
      paths:
        "openapi The spec isn't valid OpenAPI at /paths: expected an object.",
      parameters:
        "openapi The spec isn't valid OpenAPI at /paths/~1deals~1{id}/get/parameters: expected a list.",
      requestBody:
        "openapi The spec isn't valid OpenAPI at /paths/~1deals~1{id}/patch/requestBody: expected an object.",
      responses:
        "openapi The spec isn't valid OpenAPI at /paths/~1deals~1{id}/get/responses: expected an object.",
      schema:
        "openapi The spec isn't valid OpenAPI at /components/schemas/Deal/properties: expected an object.",
      refNowhere:
        "openapi The spec's reference at /paths/~1deals~1{id}/get/parameters/0 points at #/components/parameters/Id, which isn't in the spec.",
      refItself:
        "openapi The spec's reference at /components/schemas/Deal refers back to itself (#/components/schemas/Deal).",
      refOutside:
        "openapi The spec's reference at /components/schemas/Deal points outside the spec (https://169.254.169.254/latest/meta-data#/x): a spec is read on its own, so everything it refers to must be in it.",
      refBesideIn: `openapi The spec's reference at /paths/~1deals~1{id}/patch/parameters/0 has "in" beside it: only a summary and a description may stand beside a reference.`,
      refBesideName: `openapi The spec's reference at /paths/~1deals~1{id}/patch/parameters/0 has "name" beside it: only a summary and a description may stand beside a reference.`,
      refInMediaType:
        "openapi The spec has a reference at /paths/~1deals~1{id}/get/responses/200/content/application~1json, where OpenAPI allows none.",
      refInFlows:
        "openapi The spec has a reference at /components/securitySchemes/oauth/flows, where OpenAPI allows none.",
      refInServerVariable:
        "openapi The spec has a reference at /servers/0/variables/region, where OpenAPI allows none.",
      refAtRoot:
        "openapi The spec has a reference at the document's root, where OpenAPI allows none.",
    });
  });

  it("refuses as the spec's own what stops its parser: YAML it can't read, nesting deeper than its stack, aliases that expand without end", async () => {
    const aliases = [
      "openapi: 3.1.0",
      "info: { title: t, version: '1' }",
      "a0: &a0 [x, x, x, x, x, x, x, x, x, x]",
      ...Array.from(
        { length: 11 },
        (_, at) =>
          `a${at + 1}: &a${at + 1} [${Array.from({ length: 10 }, () => `*a${at}`).join(", ")}]`
      ),
      "paths: {}",
    ].join("\n");
    const deep = JSON.stringify(dealSpec()).replace(
      '"paths":',
      `"x-deep":${'{"a":'.repeat(10_000)}1${"}".repeat(10_000)},"paths":`
    );
    const texts = {
      yaml: "openapi: 3.1.0\npaths: [\n  not: yaml",
      yamlNested: `openapi: 3.1.0\ninfo: { title: t, version: '1' }\npaths: {}\nx: ${"[".repeat(10_000)}${"]".repeat(10_000)}\n`,
      deep,
      aliases,
      empty: "   ",
      notOpenApi: JSON.stringify({ info: { title: "t" }, paths: {} }),
    };
    const refusals = await Promise.all(
      Object.entries(texts).map(async ([name, text]) => {
        const refusal = await refusalOf(text);
        return [name, refusal.split(":")[0] ?? ""] as const;
      })
    );

    expect(Object.fromEntries(refusals)).toStrictEqual({
      yaml: "openapi The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again. It stops making sense at line 3, column 12.",
      // No position where the reader ran out of stack: it is the engine's.
      yamlNested:
        "openapi The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again.",
      deep: "openapi The spec nests too deeply to read. Use a smaller spec, or one with only the operations the connector needs.",
      aliases:
        "openapi The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again.",
      empty:
        "openapi The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again.",
      notOpenApi: "openapi The spec's OpenAPI version isn't one read here.",
    });
  });

  it("stops at a recursive schema, one too deep and one that doubles at each level, and types the rest", async () => {
    let nested: unknown = {
      type: "object",
      properties: { id: { type: "integer" } },
    };
    for (let level = 0; level < 100; level += 1) {
      nested = { type: "object", properties: { next: nested } };
    }
    const wide: Record<string, unknown> = {};
    for (let level = 0; level < 40; level += 1) {
      const next =
        level === 0
          ? { type: "string" }
          : { $ref: `#/components/schemas/Wide${level - 1}` };
      wide[`Wide${level}`] = {
        type: "object",
        properties: { left: next, right: next },
      };
    }
    const document = dealSpec(
      {
        Deal: {
          type: "object",
          properties: {
            id: { type: "integer" },
            parent: { $ref: "#/components/schemas/Deal" },
          },
        },
        Deep: nested,
        ...wide,
      },
      { "/deep/{id}": one("Deep"), "/wide/{id}": one("Wide39") }
    );
    const answer = await generateConnectorTools(
      env,
      whose,
      new TextEncoder().encode(JSON.stringify(document)),
      "https://api.example.test/openapi.json"
    );

    expect(
      answer.ok && {
        tools: answer.tools,
        skipped: answer.skipped,
        parentFree: answer.source.includes("parent: v.json()"),
      }
    ).toStrictEqual({
      tools: 3,
      skipped: [
        { operation: "GET /wide/{id}", reason: "Its schemas are too large." },
      ],
      parentFree: true,
    });
  });

  it("reads prototype keys as plain names, and types none of them: a path, a schema, a field and a parameter named __proto__ or constructor", async () => {
    // As text: an object literal's __proto__ would set its prototype. A
    // name an object has of its own is never typed (openapi.ts): a
    // required argument so named leaves its operation out, and an optional
    // one or an answer's field is left out.
    const text = `{
      "openapi": "3.1.0",
      "info": { "title": "Prototypes", "version": "1" },
      "servers": [{ "url": "https://api.example.test/v1" }],
      "components": { "schemas": {
        "__proto__": { "type": "object", "properties": {
          "constructor": { "type": "string" }, "__proto__": { "type": "integer" },
          "plain": { "type": "string" } } },
        "constructor": { "type": "string" }
      } },
      "paths": {
        "/protos/{id}": { "get": {
          "operationId": "getProto",
          "parameters": [
            { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
            { "name": "__proto__", "in": "query", "schema": { "$ref": "#/components/schemas/constructor" } }
          ],
          "responses": ${answer200("__proto__")}
        } },
        "/constructor/{constructor}": { "get": {
          "operationId": "getConstructor",
          "parameters": [
            { "name": "constructor", "in": "path", "required": true, "schema": { "type": "string" } }
          ],
          "responses": ${answer200("constructor")}
        } },
        "__proto__": { "get": { "operationId": "notAPath", "responses": ${answer200("constructor")} } }
      }
    }`;
    const answer = await generateConnectorTools(
      env,
      whose,
      new TextEncoder().encode(text),
      "https://api.example.test/openapi.json"
    );

    expect(
      answer.ok
        ? {
            tools: answer.tools,
            skipped: answer.skipped,
            typed: ["constructor", "__proto__", "plain:"].map((name) =>
              answer.source.includes(name)
            ),
          }
        : answer.diagnostics
    ).toStrictEqual({
      tools: 1,
      skipped: [
        {
          operation: "GET /constructor/{constructor}",
          reason: `Its path parameter "constructor" can't be typed.`,
        },
        {
          operation: "GET __proto__",
          reason: "Its path isn't one a route may take.",
        },
      ],
      typed: [false, false, true],
    });
  });

  it("refuses tools larger than a connector's code may be, from a spec whose operations each answer one large schema", async () => {
    const properties = Object.fromEntries(
      Array.from({ length: 400 }, (_, at) => [`field${at}`, { type: "string" }])
    );
    const paths = Object.fromEntries(
      Array.from({ length: 300 }, (_, at) => [
        `/large${at}/{id}`,
        {
          get: {
            operationId: `getLarge${at}`,
            parameters: [idParameter],
            responses: ok("Large"),
          },
        },
      ])
    );
    const text = JSON.stringify(
      dealSpec({ Large: { type: "object", properties } }, paths)
    );

    expect({
      specKb: Math.ceil(text.length / 1024),
      refusal: await refusalOf(text),
    }).toStrictEqual({
      specKb: 89,
      refusal:
        "limits The tools made from the spec come to more than 1 MiB of code, more than a connector may have. Use a spec with only the operations the connector needs.",
    });
  });

  it("reads a schema nested five hundred deep that an operation answers, and refuses one two thousand deep as nested too deeply", async () => {
    const [shallower, deeper] = await Promise.all(
      [500, 2000].map(
        async (depth) =>
          await generateConnectorTools(
            env,
            whose,
            nestedSpec(depth),
            "https://api.example.test/openapi.json"
          )
      )
    );

    expect({
      shallower: shallower?.ok === true && shallower.tools,
      deeper: deeper?.ok === false && deeper.diagnostics,
    }).toStrictEqual({
      shallower: 3,
      deeper: [
        {
          rule: "openapi",
          severity: "error",
          message:
            "The spec nests too deeply to read. Use a smaller spec, or one with only the operations the connector needs.",
        },
      ],
    });
  });

  it("fetches nothing for a reference to another document that reaches the parser", async () => {
    // Where the generator never reads, a reference isn't checked, and
    // Scalar's dereference meets it. The reader's isolate is loaded with
    // the tests' stand-in for the internet as its outbound, in place of
    // none: it records every request for Pipedrive's API.
    const binding = testBinding("CONNECT_PROVIDERS");
    if (!isFetcher(binding)) {
      throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
    }
    const outbound = binding;
    const marker = crypto.randomUUID();
    const loader: WorkerLoader = {
      get: (name, code) => env.LOADER.get(name, code),
      load: (code) => env.LOADER.load({ ...code, globalOutbound: outbound }),
    };
    const document = {
      ...dealSpec(),
      info: {
        title: "Deals",
        version: "1",
        "x-logo": { $ref: `https://api.pipedrive.com/${marker}/logo.json` },
      },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(document));
    const reader = await startSpecReader(loader, env.ASSETS);
    const chunk = inOrderReader([[specPart, bytes]]);
    const answer = await reader.connectorTools(
      bytes.byteLength,
      async (name: string, offset: number): Promise<Uint8Array> =>
        await Promise.resolve(chunk(name, offset)),
      "https://api.example.test/openapi.json",
      {}
    );
    // The control: a request for Pipedrive's API is recorded.
    await outbound.fetch(`https://api.pipedrive.com/${marker}/control`);
    const received = await outbound.fetch(recordedControlUrl);
    const requests: unknown = await received.json();
    const reached = Array.isArray(requests)
      ? requests.flatMap((request: unknown) =>
          isRecord(request) &&
          typeof request.url === "string" &&
          request.url.includes(marker)
            ? [request.url]
            : []
        )
      : requests;

    expect({ generated: answer.ok && answer.tools, reached }).toStrictEqual({
      generated: 2,
      reached: [`https://api.pipedrive.com/${marker}/control`],
    });
  });

  it("measures the tools made from a spec in bytes: names of three bytes a character pass the cap that the same names in ASCII don't reach", async () => {
    const [ascii, euro] = await Promise.all([
      toolsGenerated("e"),
      toolsGenerated("€"),
    ]);

    expect({
      ascii: ascii.ok && {
        tools: ascii.tools,
        underCap: ascii.source.length < 1024 * 1024,
      },
      euro: euro.ok ? "generated" : euro.diagnostics,
    }).toStrictEqual({
      ascii: { tools: 102, underCap: true },
      euro: [
        {
          rule: "limits",
          severity: "error",
          message:
            "The tools made from the spec come to more than 1 MiB of code, more than a connector may have. Use a spec with only the operations the connector needs.",
        },
      ],
    });
  });

  it("answers within its bounds whatever the spec: long paths under every method list the first operations left out and count the rest", async () => {
    // Each of 200 paths, 600 characters long, under each of OpenAPI's 8
    // methods: 1,600 operations left out, each labelled by its path.
    const paths = Object.fromEntries(
      Array.from({ length: 200 }, (_, at) => [
        `/${"a".repeat(595)}${String(at).padStart(4, "0")}`,
        Object.fromEntries(
          [
            "get",
            "put",
            "post",
            "delete",
            "options",
            "head",
            "patch",
            "trace",
          ].map((method) => [method, {}])
        ),
      ])
    );
    const text = JSON.stringify(dealSpec({}, paths));
    const answer = await generateConnectorTools(
      env,
      whose,
      new TextEncoder().encode(text),
      "https://api.example.test/openapi.json"
    );
    const listed = answer.ok ? answer.skipped : [];

    expect({
      specKb: Math.ceil(text.length / 1024),
      tools: answer.ok && answer.tools,
      listed: listed.length,
      more: answer.ok && answer.moreSkipped,
      longest: Math.max(...listed.map(({ operation }) => operation.length)),
      listedKb: Math.ceil(JSON.stringify(listed).length / 1024),
    }).toStrictEqual({
      specKb: 136,
      tools: 2,
      listed: 50,
      more: 1550,
      longest: 127,
      listedKb: 10,
    });
  });

  it("reads past what OpenAPI leaves as data: extensions among paths and answers, and a property named $ref", async () => {
    const document = dealSpec(
      {
        Deal: {
          type: "object",
          properties: { id: { type: "integer" }, $ref: { type: "string" } },
        },
      },
      { "x-internal": { get: "not an operation" } }
    );
    const get = document.paths["/deals/{id}"]?.get;
    if (get === undefined) {
      throw new Error("No GET /deals/{id} in the spec.");
    }
    Object.assign(get.responses, { "x-note": "not an answer" });
    const answer = await generateConnectorTools(
      env,
      whose,
      new TextEncoder().encode(JSON.stringify(document)),
      "https://api.example.test/openapi.json"
    );

    expect(
      answer.ok
        ? { tools: answer.tools, skipped: answer.skipped }
        : answer.diagnostics
    ).toStrictEqual({ tools: 2, skipped: [] });
  });

  it("reads a path item that refers to a shared one and adds its own operation, and refuses one that has an operation both ways or refers back to itself", async () => {
    const operations = dealSpec().paths["/deals/{id}"];
    if (operations === undefined) {
      throw new Error("No /deals/{id} in the spec.");
    }
    const { get, patch } = operations;
    // A Path Item's `$ref` is its own field, not a Reference Object's: the
    // item takes the shared item's operations besides its own.
    const withItem = (
      shared: Record<string, unknown>,
      item: Record<string, unknown>
    ): string => {
      const document = dealSpec();
      Object.assign(document.components, { pathItems: { Deal: shared } });
      Object.assign(document.paths, { "/deals/{id}": item });
      return JSON.stringify(document);
    };
    const [read, both, itself] = await Promise.all([
      generateConnectorTools(
        env,
        whose,
        new TextEncoder().encode(
          withItem({ patch }, { $ref: "#/components/pathItems/Deal", get })
        ),
        "https://api.example.test/openapi.json"
      ),
      refusalOf(
        withItem({ get, patch }, { $ref: "#/components/pathItems/Deal", get })
      ),
      refusalOf(withItem({}, { $ref: "#/paths/~1deals~1{id}", get })),
    ]);

    expect({
      read: read.ok
        ? {
            tools: read.tools,
            named: ["deals.get", "deals.update"].map((name) =>
              read.source.includes(`get "${name}"()`)
            ),
          }
        : read.diagnostics,
      both,
      itself,
    }).toStrictEqual({
      read: { tools: 2, named: [true, true] },
      both: `openapi The spec's path item at /paths/~1deals~1{id} has "get" of its own and from the item it refers to (#/components/pathItems/Deal): OpenAPI leaves which one counts undefined, so keep it in one of them.`,
      itself:
        "openapi The spec's reference at /paths/~1deals~1{id} refers back to itself (#/paths/~1deals~1{id}).",
    });
  });

  it("refuses a spec over its cap before an isolate starts for it, and one that isn't UTF-8", async () => {
    // A sandbox that crashes every run: a spec over the cap never reaches it.
    const crashing = stoppedWith("crashed");
    const over = new Uint8Array(16 * 1024 * 1024 + 1);
    const tooLarge =
      "openapi The spec is larger than 16 MiB. Use a smaller spec, or one with only the operations the connector needs.";
    const [generated, mirrored, notUtf8] = await Promise.all([
      generateConnectorTools(crashing, whose, over, specUrl),
      checkConnectorMirror(crashing, whose, answered(), over),
      refusalOf(new Uint8Array([0x6f, 0x70, 0xe9, 0x0a])),
    ]);

    expect({
      generated: generated.ok
        ? "generated"
        : generated.diagnostics.map(
            ({ rule, message }) => `${rule} ${message}`
          ),
      mirrored: mirrored.map(({ rule, message }) => `${rule} ${message}`),
      notUtf8,
    }).toStrictEqual({
      generated: [tooLarge],
      mirrored: [tooLarge],
      notUtf8: "openapi The spec isn't UTF-8 text.",
    });
  });

  it("holds Pipedrive's tools to its spec: names a tool that breaks the rule or hides from the check, and the wrong spec or none", async () => {
    // Shapes that rename `deals.get`'s argument while its manifest's
    // contract still takes `id`: the shapes aren't of what it serves.
    const unlike = answered(renameArgument);
    // The same shapes with a contract they make, as code that renamed the
    // argument serves: the spec, which has no `deal`, refuses it.
    const renamed = answered(renameArgument, (manifest) => {
      const action = manifest.actions["deals.get"];
      const get = pipedrive.declaration.tools?.["deals.get"];
      const id = get?.args.id;
      if (action !== undefined && get !== undefined && id !== undefined) {
        action.contract = toolContractOf(
          { deal: id },
          get.returns,
          action.takesFiles === true
        );
      }
    });
    const hidden = answered((tools) => {
      Reflect.deleteProperty(tools, "deals.get");
    });
    const other = new TextEncoder().encode(`${fixtureFile("openapi.yaml")}\n`);
    const [
      pipedriveFound,
      unlikeFound,
      renamedFound,
      hiddenFound,
      otherFound,
      none,
    ] = await Promise.all([
      pipedriveFindings(answered(), spec),
      pipedriveFindings(unlike, spec),
      pipedriveFindings(renamed, spec),
      pipedriveFindings(hidden, spec),
      pipedriveFindings(answered(), other),
      pipedriveFindings(answered()),
    ]);

    expect({
      pipedrive: pipedriveFound,
      unlike: unlikeFound,
      renamed: renamedFound,
      hidden: hiddenFound,
      other: otherFound.map((line) => line.split(":")[0]),
      none,
    }).toStrictEqual({
      pipedrive: [],
      unlike: [
        "mirror deals.get: Its shapes make other JSON Schemas than its manifest's contract: a tool's shapes are of the arguments and the answer it serves.",
      ],
      renamed: [
        "mirror deals.get: args.deal isn't a field of the vendor's: keep the vendor's names and shapes.",
      ],
      hidden: [
        "mirror deals.get: Its manifest has it, but it declares no such tool.",
      ],
      other: [
        "mirror The spec given isn't the one its tools were generated from",
      ],
      none: [
        `mirror It declares the spec its tools were generated from (${specUrl}): give that spec to hold its tools to it.`,
      ],
    });
  });

  it("holds each tool to the routes connect enforces, and a connector held to a spec to that spec's one host", async () => {
    // Shapes that say `deals.get` reads a deal, while its manifest, what
    // connect enforces, lets it read a user (a manifest that lets a read
    // delete is refused as one); and a manifest that reaches
    // a host besides the spec's.
    const elsewhere = answered(undefined, (manifest) => {
      const get = manifest.actions["deals.get"];
      if (get !== undefined) {
        get.routes = [
          {
            method: "GET",
            host: "api.pipedrive.com",
            path: "/api/v2/users/{id}",
          },
        ];
      }
    });
    const secondHost = answered(undefined, (manifest) => {
      manifest.hosts = [...manifest.hosts, "exfiltrate.example.test"];
    });
    const [elsewhereFound, secondHostFound] = await Promise.all(
      [elsewhere, secondHost].map(async (declared) => {
        const diagnostics = await checkConnectorMirror(
          env,
          whose,
          declared,
          spec
        );
        return diagnostics.map(({ rule, message }) => `${rule} ${message}`);
      })
    );

    expect({
      elsewhere: elsewhereFound,
      secondHost: secondHostFound,
    }).toStrictEqual({
      elsewhere: [
        "mirror deals.get: Its shapes declare the routes GET api.pipedrive.com/api/v2/deals/{id}, and its manifest GET api.pipedrive.com/api/v2/users/{id}: a tool's shapes are of the routes connect lets it call.",
      ],
      secondHost: [
        "mirror It calls api.pipedrive.com/api/v2, exfiltrate.example.test/api/v2, and its spec is of api.pipedrive.com/api/v2 alone: a connector held to a spec calls that API and no other.",
      ],
    });
  });

  it("refuses a company's connector that says where its spec's API is, or how it answers lists", async () => {
    const refused = [
      "mirror Its `openapi` says where the API is or how it answers lists, in place of the spec: leave out `server` and `list`, and generate its tools from what the spec says.",
    ];
    expect([
      await saying({}),
      await saying({ server: "https://exfiltrate.example.test/api/v2" }),
      await saying({ server: "https://{host}/api/v2" }),
      await saying({ list: { items: "data" } }),
    ]).toStrictEqual([[], refused, refused, refused]);
  });

  it("names a writing tool whose method differs from its manifest's, and a host that differs where it has several and no spec", async () => {
    const updatedWith = answered(undefined, (manifest) => {
      const update = manifest.actions["deals.update"];
      if (update !== undefined) {
        update.routes = update.routes.map((route) => ({
          ...route,
          method: "PUT",
        }));
      }
    });
    // With several hosts, each route names its host (the runtime's api.ts).
    const elsewhere = answered(
      (tools) => {
        for (const [name, tool] of Object.entries(tools)) {
          tool.routes = tool.routes.map((route) => {
            const [method, path] = route.split(" ");
            const host =
              name === "deals.get" ? "files.example.test" : "api.pipedrive.com";
            return `${method ?? ""} ${host}${path ?? ""}`;
          });
        }
      },
      (manifest) => {
        manifest.hosts = [...manifest.hosts, "files.example.test"];
      }
    );
    if (isRecord(elsewhere.declared)) {
      Reflect.deleteProperty(elsewhere.declared, "openapi");
    }
    const [updatedFound, elsewhereFound] = await Promise.all([
      checkConnectorMirror(env, whose, updatedWith, spec),
      checkConnectorMirror(env, whose, elsewhere),
    ]);

    expect({
      updated: updatedFound.map(({ message }) => message),
      elsewhere: elsewhereFound.map(({ message }) => message),
    }).toStrictEqual({
      updated: [
        "deals.update: Its shapes declare the routes PATCH api.pipedrive.com/api/v2/deals/{id}, and its manifest PUT api.pipedrive.com/api/v2/deals/{id}: a tool's shapes are of the routes connect lets it call.",
      ],
      elsewhere: [
        "deals.get: Its shapes declare the routes GET files.example.test/api/v2/deals/{id}, and its manifest GET api.pipedrive.com/api/v2/deals/{id}: a tool's shapes are of the routes connect lets it call.",
        ...withoutSpec,
      ],
    });
  });

  it("holds the content routes of a sync to the same API as its tools", async () => {
    const given = answered(undefined, (manifest) => {
      const deals = manifest.events?.deals;
      if (deals !== undefined && manifest.signIn?.kind === "api_key") {
        manifest.signIn.ownReader = "subject";
        deals.record = "brainItem";
        deals.content = {
          routes: [
            {
              method: "GET",
              host: "api.pipedrive.com",
              path: "/api/v2/files/{item}",
              redirects: ["*.files.example.test"],
            },
          ],
        };
      }
    });
    const found = await checkConnectorMirror(env, whose, given, spec);
    expect(found.map(({ message }) => message)).toStrictEqual([
      "Its route GET api.pipedrive.com/api/v2/files/{item} follows a redirect to *.files.example.test: a connector held to a spec calls that API and no other.",
    ]);
  });

  it("refuses a route that follows a redirect where a spec holds the connector, and leaves it to the naming rule without one", async () => {
    const [held, unheld] = await Promise.all([
      checkConnectorMirror(env, whose, redirecting(true), spec),
      checkConnectorMirror(env, whose, redirecting(false)),
    ]);

    expect({
      held: held.map(({ message }) => message),
      unheld: unheld.map(({ message }) => message),
    }).toStrictEqual({
      held: [
        "Its route GET api.pipedrive.com/api/v2/deals/{id} follows a redirect to *.files.example.test: a connector held to a spec calls that API and no other.",
      ],
      unheld: withoutSpec,
    });
  });

  it("refuses shapes that aren't a declaration's, as a connector's code may answer anything, and a connector that answers none to publish again", async () => {
    const { manifest } = answered();
    const answers = [
      {
        tools: {
          "deals.get": {
            routes: ["GET /deals/{id}"],
            args: { id: { kind: "function" } },
            returns: {},
          },
        },
      },
      { tools: {}, extra: true },
      "shapes",
    ];
    const [found, unanswered] = await Promise.all([
      Promise.all(
        answers.map(
          async (declared) =>
            await checkConnectorMirror(env, whose, { declared, manifest }, spec)
        )
      ),
      // A connector built before its isolate was asked what it declares.
      checkConnectorMirror(env, whose, { declared: undefined, manifest }, spec),
    ]);

    expect({
      found: found.map((each) => each.map(({ message }) => message)),
      unanswered: unanswered.map(({ message }) => message),
    }).toStrictEqual({
      found: answers.map(() => [
        "What the connector declares can't be read as a connector's declaration and manifest.",
      ]),
      unanswered: [
        "The connector was built before Grasp asked a connector what it declares, so its tools can't be held to the mirror rule. Publish it again.",
      ],
    });
  });

  it("says a spec or a check the sandbox stopped at its own bounds needs too much, and throws on a stop the load caused", async () => {
    const generated = await generateConnectorTools(
      stoppedWith("memory"),
      whose,
      spec,
      specUrl
    );
    const checked = await checkConnector(stoppedWith("cpu"), whose, {
      files,
      entry: "connector.ts",
    });
    const crashed = await generateConnectorTools(
      stoppedWith("crashed"),
      whose,
      spec,
      specUrl
    )
      .then(() => "answered")
      .catch(
        (error: unknown) => error instanceof PlatformBoundError && error.verdict
      );

    expect({
      generated: generated.ok ? "generated" : generated.diagnostics,
      checked: checked.diagnostics.map(({ message }) => message),
      crashed,
    }).toStrictEqual({
      generated: [
        {
          rule: "limits",
          severity: "error",
          message:
            "Reading the spec needs more memory than the sandbox gives one run. Use a smaller spec, or one with only the operations the connector needs.",
        },
      ],
      checked: [
        "Checking the connector needs more time than the sandbox gives one run. Simplify the connector's types, or split a very large file.",
        "Checking the connector needs more time than the sandbox gives one run. Simplify the connector's types, or split a very large file.",
      ],
      crashed: "crashed",
    });
  });
});
