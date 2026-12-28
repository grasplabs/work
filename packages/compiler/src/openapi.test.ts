import { v } from "@grasp-os/runtime/app";
import { specListSchema } from "@grasp-os/shared/connector-specs";
import type { SpecList } from "@grasp-os/shared/connector-specs";
import { parseSync } from "oxc-parser";
import { describe, expect, it } from "vite-plus/test";

import { SpecError } from "./openapi-document.ts";
import { generateConnector } from "./openapi-source.ts";
import { readSpec } from "./openapi.ts";

// The OpenAPI generator, as pure logic: a spec in, tools and source out.
// The specs are small stand-ins written as Pipedrive's v2 spec is (its
// envelopes, its cursor), plus the hostile ones a vendor, or someone
// posing as one, could hand the generator.

const url = "https://developers.example.test/openapi.json";

const Deal = {
  type: "object",
  properties: {
    id: { type: "integer" },
    title: { type: "string" },
    pipeline_id: { type: "integer" },
    status: { type: "string", enum: ["open", "won", "lost", "deleted"] },
    update_time: { type: "string", nullable: true },
  },
};

const ok = (schema: unknown) => ({
  "200": { description: "ok", content: { "application/json": { schema } } },
});

const envelope = (data: unknown) =>
  ok({
    allOf: [
      { type: "object", properties: { success: { type: "boolean" } } },
      {
        type: "object",
        properties: {
          data,
          additional_data: {
            type: "object",
            properties: { next_cursor: { type: "string", nullable: true } },
          },
        },
      },
    ],
  });

const idParameter = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "integer" },
};

const pipedrivePaths = {
  "/deals": {
    get: {
      operationId: "getDeals",
      summary: "Get all deals",
      security: [{ api_key: [] }, { oauth2: ["deals:read"] }],
      parameters: [
        { name: "pipeline_id", in: "query", schema: { type: "integer" } },
        {
          name: "ids",
          in: "query",
          style: "form",
          explode: false,
          schema: { type: "array", items: { type: "integer" } },
        },
        { name: "cursor", in: "query", schema: { type: "string" } },
      ],
      responses: envelope({ type: "array", items: Deal }),
    },
    post: {
      operationId: "addDeal",
      security: [{ oauth2: ["deals:full"] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["title"],
              properties: {
                title: { type: "string" },
                value: { type: "number" },
              },
            },
          },
        },
      },
      responses: ok({ type: "object", properties: { data: Deal } }),
    },
  },
  "/deals/{id}": {
    parameters: [idParameter],
    get: {
      operationId: "getDeal",
      responses: ok({ type: "object", properties: { data: Deal } }),
    },
    patch: {
      operationId: "updateDeal",
      requestBody: {
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                title: { type: "string" },
                stage_id: { type: "integer" },
              },
            },
          },
        },
      },
      responses: ok({ type: "object", properties: { data: Deal } }),
    },
    delete: {
      operationId: "deleteDeal",
      responses: { "204": { description: "gone" } },
    },
  },
  "/deals/{id}/followers": {
    parameters: [idParameter],
    get: {
      operationId: "getDealFollowers",
      responses: envelope({
        type: "array",
        items: { type: "object", properties: { user_id: { type: "integer" } } },
      }),
    },
  },
  "/deals/{id}/products": {
    parameters: [idParameter],
    put: {
      operationId: "updateManyDealProducts",
      responses: { "200": { description: "ok" } },
    },
  },
};

const specText = (
  paths: unknown,
  extra: Record<string, unknown> = {}
): string =>
  JSON.stringify({
    openapi: "3.0.1",
    info: { title: "Deals", version: "2.0.0" },
    servers: [{ url: "https://api.example.test/api/v2" }],
    components: {
      securitySchemes: {
        api_key: { type: "apiKey", name: "x-api-token", in: "header" },
        oauth2: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: "https://oauth.example.test/oauth/authorize",
              tokenUrl: "https://oauth.example.test/oauth/token",
              scopes: {
                "deals:read": "Read deals",
                "deals:full": "Change deals",
              },
            },
          },
        },
      },
    },
    security: [{ oauth2: [] }],
    paths,
    ...extra,
  });

/** A schema that builds on `Base` with a field `name` of its own. */
const onBase = (name: string) => ({
  allOf: [
    { $ref: "#/components/schemas/Base" },
    {
      type: "object",
      required: [name],
      properties: { [name]: { type: "string" } },
    },
  ],
});

const operation = (
  summary: unknown,
  path: string,
  extra: Record<string, unknown> = {}
) => ({
  [path]: {
    get: {
      operationId: "listThings",
      summary,
      responses: ok({ type: "array", items: { type: "string" } }),
      ...extra,
    },
  },
});

/** The module's top-level statements, as oxc parses the generated source. */
const statements = (source: string) => {
  const parsed = parseSync("tools.gen.ts", source);
  expect(parsed.errors).toStrictEqual([]);
  return parsed.program.body.map((statement) => statement.type);
};

/** What generated source holds: imports, the spec's exports, schemas, tools. */
const sourceStatements = [
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportNamedDeclaration",
  "ExportNamedDeclaration",
  "ExportNamedDeclaration",
  "VariableDeclaration",
  "VariableDeclaration",
  "ExportNamedDeclaration",
];

const free = (schema: unknown) => ({
  post: {
    requestBody: {
      content: {
        "application/json": {
          schema: { type: "object", properties: { meta: schema } },
        },
      },
    },
    responses: ok({ type: "object", properties: {} }),
  },
});

/** A page's `next`, in a number or text. */
const nextAs = (number: boolean) =>
  (number ? v.number().integer() : v.string()).nullable().descriptor;

/** Lists of `rows`, read by an offset and a limit of at most 500 items. */
const offsetReading = (everyList?: true) => ({
  list: {
    items: "rows",
    offset: "offset",
    limit: "limit",
    most: 500,
    ...(everyList && { everyList }),
  },
});

const queryParameter = (name: string, description?: string) => ({
  name,
  in: "query",
  description,
  schema: { type: "string" },
});

/** A query parameter of the schema given. */
const typedQuery = (name: string, schema: unknown) => ({
  name,
  in: "query",
  schema,
});

const schemeSigningIn = async (scheme: unknown, scopes: string[] = []) => {
  const spec = await readSpec(
    specText(
      {
        "/deals": {
          get: {
            security: [{ chosen: scopes }],
            responses: ok({ type: "array", items: Deal }),
          },
        },
      },
      { components: { securitySchemes: { chosen: scheme } } }
    ),
    url
  );
  return spec.auth;
};

/** How many tools a one-operation spec makes under `security`, and what it skips. */
const skippedFor = async (security: unknown[], scheme: string) => {
  const spec = await readSpec(
    specText(operation("List things", "/things", { security })),
    url,
    { scheme }
  );
  return { tools: spec.operations.length, skipped: spec.skipped };
};

describe("a spec as tools", () => {
  it("makes one tool per operation, named from its route", async () => {
    const spec = await readSpec(specText(pipedrivePaths), url);
    expect(spec.operations.map((tool) => tool.name)).toStrictEqual([
      "deals.list",
      "deals.create",
      "deals.get",
      "deals.update",
      "deals.followers.list",
      "deals.products.updateManyDealProducts",
    ]);
    expect(spec.skipped).toStrictEqual([
      {
        method: "DELETE",
        path: "/deals/{id}",
        reason: "Its method isn't one a connector may call.",
      },
    ]);
    expect(spec.base).toBe("/api/v2");
    expect(spec.host).toBe("api.example.test");
  });

  it("skips what Grasp never does, and declares no less than the class rules find", async () => {
    const answer = ok({ type: "object", properties: {} });
    const { source, spec } = await generateConnector(
      specText({
        "/deals/{id}/share": {
          parameters: [idParameter],
          post: { operationId: "shareDeal", responses: answer },
        },
        "/deals/{id}/followers": {
          parameters: [idParameter],
          post: {
            operationId: "addDealFollower",
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { user_id: { type: "integer" } },
                  },
                },
              },
            },
            responses: answer,
          },
        },
      }),
      url,
      { reach: "company" }
    );
    expect({
      tools: spec.operations.map((tool) => tool.name),
      skipped: spec.skipped,
      reach: [...source.matchAll(/reach: "(?<reach>\w+)"/gu)].map(
        (match) => match.groups?.reach
      ),
    }).toStrictEqual({
      tools: ["deals.followers.create"],
      skipped: [
        {
          method: "POST",
          path: "/deals/{id}/share",
          reason:
            "Its tool, deals.share.create, is named for what Grasp never does.",
        },
      ],
      reach: ["others"],
    });
  });

  it("makes a tool of a GET of payment records only where its tools reach no one else, and none of any other request for them", async () => {
    const answer = ok({ type: "object", properties: {} });
    const spec = specText({
      "/invoices": {
        get: { operationId: "findInvoices", responses: answer },
        post: { operationId: "addInvoice", responses: answer },
      },
      "/invoices/{id}/pay": {
        parameters: [idParameter],
        get: { operationId: "payInvoice", responses: answer },
      },
      "/payments": {
        get: {
          operationId: "findPayments",
          parameters: [
            { name: "recipients", in: "query", schema: { type: "string" } },
          ],
          responses: answer,
        },
      },
      "/deals": { get: { operationId: "getDeals", responses: answer } },
    });
    const namesWith = async (options?: { reach: "company" }) => {
      const { spec: read } = await generateConnector(spec, url, options);
      return read.operations.map(({ name }) => name);
    };

    expect({
      unsaid: await namesWith(),
      company: await namesWith({ reach: "company" }),
    }).toStrictEqual({
      unsaid: ["deals.getDeals"],
      company: ["invoices.findInvoices", "deals.getDeals"],
    });
  });

  it("holds the path under the spec's base to the class rules, which no tool's name holds", async () => {
    const answer = ok({ type: "object", properties: {} });
    const paths = {
      "/deals": { post: { operationId: "addDeal", responses: answer } },
    };
    const served = async (server: string) =>
      await generateConnector(
        specText(paths, { servers: [{ url: server }] }),
        url,
        { reach: "company" }
      );
    const trashed = await served("https://api.example.test/trash/v1");
    const sending = await served("https://api.example.test/send/v1");
    expect({
      skipped: trashed.spec.skipped,
      reach: [...sending.source.matchAll(/reach: "(?<reach>\w+)"/gu)].map(
        (match) => match.groups?.reach
      ),
    }).toStrictEqual({
      skipped: [
        {
          method: "POST",
          path: "/deals",
          reason: "Its path names what Grasp never does.",
        },
      ],
      reach: ["others"],
    });
  });

  it("reads a parameter after a literal prefix that ends in a colon", async () => {
    const spec = await readSpec(
      specText({
        "/chats/19:{chat}/messages": {
          get: {
            parameters: [
              {
                name: "chat",
                in: "path",
                required: true,
                schema: { type: "string" },
              },
            ],
            responses: ok({ type: "array", items: { type: "string" } }),
          },
        },
      }),
      url
    );
    const [list] = spec.operations;
    expect([list?.name, list?.path, list?.parameters]).toStrictEqual([
      "chats.messages.list",
      "/chats/19:{chat}/messages",
      [{ name: "chat", in: "path" }],
    ]);
  });

  it("keeps the vendor's names and pages a list as { items, next }", async () => {
    const spec = await readSpec(specText(pipedrivePaths), url);
    const list = spec.operations.find((tool) => tool.name === "deals.list");
    expect({
      path: list?.path,
      args: list?.args.kind === "object" && Object.keys(list.args.fields),
      ids: list?.parameters.find((parameter) => parameter.name === "ids"),
      items: list?.page?.items,
      next: list?.page?.next,
      item:
        list?.page?.item.kind === "object" &&
        Object.keys(list.page.item.fields),
      returns:
        list?.returns.kind === "object" && Object.keys(list.returns.fields),
    }).toStrictEqual({
      path: "/deals",
      args: ["pipeline_id", "ids", "cursor"],
      ids: { name: "ids", in: "query", separator: "," },
      items: ["data"],
      next: ["additional_data", "next_cursor"],
      item: ["id", "title", "pipeline_id", "status", "update_time"],
      returns: ["items", "next"],
    });
  });

  it("takes a body's fields as arguments beside the path's, and its scopes from the chosen sign-in", async () => {
    const spec = await readSpec(specText(pipedrivePaths), url);
    const create = spec.operations.find((tool) => tool.name === "deals.create");
    const update = spec.operations.find((tool) => tool.name === "deals.update");
    const unanswered = spec.operations.find(
      (tool) => tool.name === "deals.products.updateManyDealProducts"
    );
    expect({
      title:
        create?.args.kind === "object" && create.args.fields.title?.presence,
      args: update?.args.kind === "object" && Object.keys(update.args.fields),
      body: update?.body,
      auth: spec.auth?.kind,
      scopes: spec.operations.find((tool) => tool.name === "deals.list")
        ?.scopes,
      unanswered: [unanswered?.answer, unanswered?.returns],
    }).toStrictEqual({
      title: "required",
      args: ["id", "title", "stage_id"],
      body: ["title", "stage_id"],
      auth: "oauth2",
      scopes: ["deals:read"],
      unanswered: [undefined, v.object({}).descriptor],
    });
  });

  it("takes text in a path as one segment, whatever format the spec gives it", async () => {
    const read = await Promise.all(
      [{}, { format: "date-time" }].map(async (format) => {
        const parameters = [
          {
            name: "key",
            in: "path",
            required: true,
            schema: { type: "string", ...format },
          },
        ];
        const text = specText(
          operation("Things", "/things/{key}", {
            parameters,
            responses: ok({ type: "object", properties: {} }),
          })
        );
        const [spec, { source }] = await Promise.all([
          readSpec(text, url),
          generateConnector(text, url),
        ]);
        const args = spec.operations[0]?.args;
        return {
          key: args?.kind === "object" ? args.fields.key : undefined,
          written: source.includes("key: v.string().segment()"),
        };
      })
    );
    expect(read).toStrictEqual(
      Array.from({ length: 2 }, () => ({
        key: v.string().segment().descriptor,
        written: true,
      }))
    );
  });

  it("takes a number-or-string parameter as the whole number its integer format makes it, else as text, and leaves any other union as it is", async () => {
    const wholeOrText = {
      type: ["integer", "string"],
      pattern: "^-?(?:0|[1-9]\\d*)$",
      format: "int32",
    };
    const text = specText(
      operation("Things", "/things/{id}", {
        parameters: [
          { name: "id", in: "path", required: true, schema: wholeOrText },
          { name: "parentId", in: "query", schema: wholeOrText },
          { name: "code", in: "query", schema: { type: ["number", "string"] } },
          {
            name: "nullable",
            in: "query",
            schema: { type: ["integer", "string", "null"], format: "int64" },
          },
          {
            name: "amount",
            in: "query",
            schema: { type: ["integer", "number"] },
          },
          {
            name: "size",
            in: "query",
            schema: { oneOf: [{ type: "integer" }, { type: "number" }] },
          },
        ],
        responses: ok({ type: "object", properties: {} }),
      })
    );
    const [spec, { source }] = await Promise.all([
      readSpec(text, url),
      generateConnector(text, url),
    ]);
    const args = spec.operations[0]?.args;
    expect({
      fields: args?.kind === "object" ? args.fields : undefined,
      skipped: spec.skipped,
      written: source.includes("id: v.number().integer(),"),
    }).toStrictEqual({
      fields: {
        id: v.number().integer().descriptor,
        parentId: v.number().integer().optional().descriptor,
        code: v.string().optional().descriptor,
      },
      skipped: [],
      written: true,
    });
  });

  it("reads a number-or-string parameter the same however the reader reaches its members, by the format its number is read with, and keeps the string's", async () => {
    const int32 = { type: "integer", format: "int32" };
    const text = specText(
      operation("Things", "/things/{id}", {
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { oneOf: [int32, { type: "string" }] },
          },
          typedQuery("anyOf", {
            anyOf: [{ type: "string" }, { type: "integer", format: "int64" }],
          }),
          typedQuery("allOf", {
            allOf: [{ type: ["integer", "string"] }, { format: "int32" }],
          }),
          // A description hung on the integer, as a `$ref` would be.
          typedQuery("described", {
            oneOf: [
              { allOf: [int32], description: "The record's number." },
              { type: "string" },
            ],
          }),
          typedQuery("wrapped", {
            oneOf: [{ anyOf: [int32] }, { type: "string" }],
          }),
          typedQuery("wrappedUnion", {
            anyOf: [{ type: ["integer", "string"], format: "int64" }],
          }),
          typedQuery("referred", {
            oneOf: [{ $ref: "#/components/schemas/Id" }, { type: "string" }],
          }),
          // Beside the alternatives, which the reader doesn't read: text.
          typedQuery("beside", {
            format: "int32",
            oneOf: [{ type: "integer" }, { type: "string" }],
          }),
          typedQuery("dated", {
            oneOf: [{ type: "integer" }, { type: "string", format: "date" }],
          }),
          typedQuery("fraction", {
            oneOf: [{ type: "number", format: "int32" }, { type: "string" }],
          }),
          typedQuery("three", {
            oneOf: [int32, { type: "number" }, { type: "string" }],
          }),
          typedQuery("threeTypes", {
            type: ["integer", "number", "string"],
            format: "int32",
          }),
        ],
        responses: ok({ type: "object", properties: {} }),
      }),
      {
        components: {
          schemas: { Id: int32 },
          securitySchemes: {
            api_key: { type: "apiKey", name: "x-api-token", in: "header" },
          },
        },
        security: [{ api_key: [] }],
      }
    );
    const spec = await readSpec(text, url);
    const args = spec.operations[0]?.args;
    const whole = v.number().integer().optional().descriptor;
    expect({
      fields: args?.kind === "object" ? args.fields : undefined,
      skipped: spec.skipped,
    }).toStrictEqual({
      fields: {
        id: v.number().integer().descriptor,
        anyOf: whole,
        allOf: whole,
        described: whole,
        wrapped: whole,
        wrappedUnion: whole,
        referred: whole,
        beside: v.string().optional().descriptor,
        dated: v.string().date().optional().descriptor,
        fraction: v.string().optional().descriptor,
      },
      skipped: [],
    });
  });

  it("asks for no scope a requirement lists under a scheme that isn't OAuth 2.0, which names roles", async () => {
    const spec = await readSpec(
      specText(
        operation("List things", "/things", {
          security: [{ api_key: ["Vendor.Attributes.AuthAttribute"] }],
        })
      ),
      url,
      { scheme: "api_key" }
    );
    expect({
      tools: spec.operations.map(({ name, scopes }) => [name, scopes]),
      skipped: spec.skipped,
      auth: spec.auth,
    }).toStrictEqual({
      tools: [["things.list", []]],
      skipped: [],
      auth: { kind: "apiKey", header: "x-api-token" },
    });
  });

  it("still skips an operation that needs an OAuth 2.0 scope its sign-in doesn't declare, or two sign-ins at once", async () => {
    expect([
      await skippedFor([{ oauth2: ["things:everything"] }], "oauth2"),
      await skippedFor([{ api_key: [], oauth2: [] }], "api_key"),
    ]).toStrictEqual([
      {
        tools: 0,
        skipped: [
          {
            method: "GET",
            path: "/things",
            reason: "It needs a scope its sign-in doesn't declare.",
          },
        ],
      },
      {
        tools: 0,
        skipped: [
          {
            method: "GET",
            path: "/things",
            reason: "It needs a sign-in the connector doesn't use.",
          },
        ],
      },
    ]);
  });

  it("signs in with the scheme the connector picks, and refuses one it can't", async () => {
    const text = specText(pipedrivePaths, {
      security: [{ oauth2: [] }, { api_key: [] }],
    });
    const spec = await readSpec(text, url, { scheme: "api_key" });
    expect({
      auth: spec.auth,
      scopes: [...new Set(spec.operations.flatMap((tool) => tool.scopes))],
    }).toStrictEqual({
      auth: { kind: "apiKey", header: "x-api-token" },
      scopes: [],
    });
    await expect(readSpec(text, url, { scheme: "basic" })).rejects.toThrow(
      SpecError
    );
  });

  it("reads what a spec leaves out as the connector says it: the API's address, its sign-in, and how it answers its lists", async () => {
    const shapeless = ok({ type: "object" });
    const text = specText(
      {
        "/v2/machines": {
          get: {
            summary: "Lists machines",
            parameters: [
              queryParameter("sheet"),
              queryParameter("since", "Changed after\n this day (yyyy.mm.dd)"),
            ],
            responses: shapeless,
          },
          post: { responses: shapeless },
        },
        "/v2/machines/{id}": {
          parameters: [idParameter],
          get: { responses: ok({}) },
        },
        // A list whose items the spec does type, and whose pages it has none.
        "/v2/depots": {
          get: {
            responses: ok({
              type: "object",
              required: ["entries"],
              properties: { entries: { type: "array", items: Deal } },
            }),
          },
        },
      },
      {
        servers: [{ url: "http://{{address}}" }],
        components: {
          securitySchemes: { words: { type: "http", scheme: "house-key" } },
        },
        security: [{ words: [] }],
      }
    );
    await expect(readSpec(text, url)).rejects.toThrow(SpecError);
    const reading = {
      scheme: "words",
      server: "https://{company}.example.test/v2",
      list: { items: "entries", page: "sheet" },
    };
    const { source, spec } = await generateConnector(text, url, {
      ...reading,
      methods: ["GET"],
    });
    // Read again as it was read, whatever methods tools were made of.
    const again = await readSpec(text, url, reading);
    const open = v.object({ answer: v.json() }).descriptor;
    expect({
      host: spec.host,
      base: spec.base,
      auth: spec.auth,
      tools: spec.operations.map(({ name, path, page, returns }) => [
        `${name} ${path}`,
        page?.counted,
        page === undefined ? returns : page.item.kind,
      ]),
      described: spec.operations[0]?.description,
      skipped: spec.skipped,
      again: again.operations
        .filter(({ method }) => method === "GET")
        .map(({ name }) => name),
    }).toStrictEqual({
      host: "{company}.example.test",
      base: "/v2",
      auth: undefined,
      tools: [
        ["machines.list /machines", { name: "sheet", number: false }, "json"],
        ["machines.get /machines/{id}", undefined, open],
        ["depots.list /depots", undefined, "object"],
      ],
      described:
        "Lists machines\nFor the next page, give `next` as `sheet`.\nArguments: since: Changed after this day (yyyy.mm.dd)",
      skipped: [
        {
          method: "POST",
          path: "/machines",
          reason: "Only GET operations were asked for.",
        },
      ],
      again: ["machines.list", "machines.get", "depots.list"],
    });
    expect(source).not.toContain("signIn");
    expect(source).toContain(
      `scheme: "words", server: ${JSON.stringify(reading.server)}, list: ${JSON.stringify(reading.list)} } as const;`
    );
    // Its statements are any connector's, but for the sign-in it has none
    // of, and the page after one, as its lists count theirs.
    expect(statements(source)).toStrictEqual(
      sourceStatements.toSpliced(4, 1, "VariableDeclaration")
    );
  });

  it("requires the list in an answer it reads as one, and not null, whatever the spec says, for pages counted and read by offset alike, and reads it as it is", async () => {
    const text = specText({
      "/deals": {
        get: {
          parameters: [
            queryParameter("sheet"),
            { name: "offset", in: "query", schema: { type: "integer" } },
            { name: "limit", in: "query", schema: { type: "integer" } },
          ],
          responses: ok({
            type: "object",
            properties: {
              entries: { type: ["array", "null"], items: Deal },
              total: { type: "integer" },
            },
          }),
        },
      },
      // Paged by its own cursor, not by what the connector says of its
      // lists: a list it may leave out is read as none.
      "/notes": {
        get: {
          responses: ok({
            type: "object",
            properties: {
              notes: { type: "array", items: { type: "string" } },
              next_cursor: { type: "string" },
            },
          }),
        },
      },
    });
    const read = async (list: SpecList) => {
      const { spec, source } = await generateConnector(text, url, { list });
      const answer = spec.operations[0]?.answer;
      return {
        fields:
          answer?.kind === "object"
            ? Object.entries(answer.fields).map(
                ([name, { presence, nullable }]) => [name, presence, nullable]
              )
            : undefined,
        written: [
          'entries: v.array(items["deals.list"]),',
          "items: answer.notes ?? [],",
        ].map((line) => source.includes(line)),
        fallbacks: source.split("?? []").length - 1,
      };
    };
    const expected = {
      fields: [
        ["entries", "required", false],
        ["total", "optional", false],
      ],
      written: [true, true],
      fallbacks: 1,
    };
    const [pages, offsets] = await Promise.all([
      read({ items: "entries", page: "sheet" }),
      read({ items: "entries", offset: "offset", limit: "limit", most: 50 }),
    ]);
    expect({ pages, offsets }).toStrictEqual({
      pages: expected,
      offsets: expected,
    });
  });

  it("counts pages in text or a number, and in nothing that only names one or turns one on", async () => {
    const schemas = {
      text: { type: "string" },
      whole: { type: "integer", minimum: 1 },
      number: { type: "number" },
      flag: { type: "boolean" },
      choice: { type: "string", enum: ["first", "last"] },
      several: { type: "array", items: { type: "integer" } },
      day: { type: "string", format: "date" },
      moment: { type: "string", format: "date-time" },
      address: { type: "string", format: "email" },
    };
    const { source, spec } = await generateConnector(
      specText(
        Object.fromEntries(
          Object.entries(schemas).map(([name, schema]) => [
            `/${name}`,
            {
              get: {
                parameters: [{ name: "sheet", in: "query", schema }],
                responses: ok({ type: "object" }),
              },
            },
          ])
        )
      ),
      url,
      { list: { items: "entries", page: "sheet" } }
    );
    expect(
      spec.operations.map(({ path, page, returns, description }) => [
        path,
        page?.counted?.number,
        returns.kind === "object" ? returns.fields.next : returns,
        description.includes("give `next` as `sheet`"),
      ])
    ).toStrictEqual([
      ["/text", false, nextAs(false), true],
      ["/whole", true, nextAs(true), true],
      ["/number", true, nextAs(true), true],
      ["/flag", undefined, nextAs(false), false],
      ["/choice", undefined, nextAs(false), false],
      ["/several", undefined, nextAs(false), false],
      ["/day", undefined, nextAs(false), false],
      ["/moment", undefined, nextAs(false), false],
      ["/address", undefined, nextAs(false), false],
    ]);
    expect(source).toContain(
      'import { countedPage, page, tool, v } from "@grasp-os/sdk/connector";'
    );
  });

  it("reads a list by offset where its operation declares the offset and the limit, or where the API takes them on every list, and nothing else", async () => {
    const rows = ok({
      type: "object",
      properties: { rows: { type: "array", items: Deal } },
    });
    const declared = (offset: unknown, limit: unknown) => ({
      get: {
        parameters: [
          { name: "offset", in: "query", schema: offset },
          { name: "limit", in: "query", schema: limit },
          queryParameter("status"),
        ],
        responses: rows,
      },
    });
    const text = specText({
      // Declares neither: paged only where the API takes them on every list.
      "/deals": { get: { responses: rows } },
      // Declares both, as a number and as text.
      "/stages": declared({ type: "integer" }, { type: "string" }),
      // Declares one as what counts nothing.
      "/flags": declared({ type: "boolean" }, { type: "integer" }),
      // One record, a list's answer though it holds: no list.
      "/deals/{id}": { parameters: [idParameter], get: { responses: rows } },
      // A list that names its cursor: paged by it.
      "/notes": {
        get: {
          responses: ok({
            type: "object",
            properties: {
              rows: { type: "array", items: Deal },
              next_cursor: { type: "string" },
            },
          }),
        },
      },
      // An answer that holds no list.
      "/totals": {
        get: {
          operationId: "getTotals",
          responses: ok({
            type: "object",
            properties: { total: { type: "integer" } },
          }),
        },
      },
    });
    const pagedBy = async (everyList?: true) => {
      const read = await readSpec(text, url, offsetReading(everyList));
      return read.operations.map(
        ({ name, page, args, parameters, description }) => ({
          name,
          offset: page?.offset,
          args:
            args.kind === "object"
              ? [args.fields.offset, args.fields.limit]
              : undefined,
          sent: parameters.map((parameter) => parameter.name),
          described: description,
        })
      );
    };
    const bounded = [
      v.number().integer().min(0).optional().descriptor,
      v.number().integer().min(1).max(500).optional().descriptor,
    ];
    const asOffset = { offset: "offset", limit: "limit", most: 500 };
    const nextAsOffset = "For the next page, give `next` as `offset`.";
    const unpaged = [undefined, undefined];
    await expect(pagedBy(true)).resolves.toStrictEqual([
      {
        name: "deals.list",
        offset: asOffset,
        args: bounded,
        sent: ["offset", "limit"],
        described: `GET /deals\n${nextAsOffset}\nArguments: offset: how many items to skip; limit: how many items a page holds, at most 500, and 500 unless given`,
      },
      {
        name: "stages.list",
        offset: asOffset,
        args: bounded,
        sent: ["offset", "limit", "status"],
        described: `GET /stages\n${nextAsOffset}`,
      },
      {
        name: "flags.list",
        offset: undefined,
        args: [
          v.boolean().optional().descriptor,
          v.number().integer().optional().descriptor,
        ],
        sent: ["offset", "limit", "status"],
        described: "GET /flags",
      },
      {
        name: "deals.get",
        offset: undefined,
        args: unpaged,
        sent: ["id"],
        described: "GET /deals/{id}",
      },
      {
        name: "notes.list",
        offset: undefined,
        args: unpaged,
        sent: [],
        described: "GET /notes",
      },
      {
        name: "totals.getTotals",
        offset: undefined,
        args: unpaged,
        sent: [],
        described: "GET /totals",
      },
    ]);
    // Without it, a list that declares neither is one page as it comes.
    const [deals, stages] = await pagedBy();
    expect([deals?.offset, deals?.sent, stages?.offset]).toStrictEqual([
      undefined,
      [],
      asOffset,
    ]);
    const { source } = await generateConnector(text, url, offsetReading(true));
    expect(statements(source)).toStrictEqual(
      sourceStatements.toSpliced(5, 0, "VariableDeclaration")
    );
    expect([
      source.includes(
        'import { countedPage, http, page, tool, v } from "@grasp-os/sdk/connector";'
      ),
      source.includes(
        "offset: v.number().integer().min(0).optional(),\n        limit: v.number().integer().min(1).max(500).optional(),"
      ),
      source.includes(
        "query: { offset: args.offset ?? 0, limit: args.limit ?? 500 }"
      ),
      source.includes(
        "next: offsetAfter(args.offset ?? 0, args.limit ?? 500, listed.length)"
      ),
    ]).toStrictEqual([true, true, true, true]);
  });

  it("gives no list the offset and the limit where its operation declares either otherwise than as a count in its query, or declares only one", async () => {
    const rows = ok({
      type: "object",
      properties: { rows: { type: "array", items: Deal } },
    });
    const declaring = (...parameters: unknown[]) => ({
      get: { parameters, responses: rows },
    });
    const count = { type: "integer" };
    const text = specText({
      "/boards/{offset}/items": declaring({
        name: "offset",
        in: "path",
        required: true,
        schema: count,
      }),
      "/headers": declaring({ name: "limit", in: "header", schema: count }),
      "/cookies": declaring({ name: "offset", in: "cookie", schema: count }),
      "/objects": declaring({
        name: "offset",
        in: "query",
        schema: { type: "object" },
      }),
      "/anything": declaring({ name: "limit", in: "query", schema: {} }),
      "/contents": declaring({
        name: "limit",
        in: "query",
        content: { "application/json": { schema: count } },
      }),
      // A query count of one name, and the other in a header.
      "/mixed": declaring(
        { name: "offset", in: "query", schema: count },
        { name: "limit", in: "header", schema: count }
      ),
      // Both in the query, one also in a header.
      "/twice": declaring(
        { name: "offset", in: "query", schema: count },
        { name: "limit", in: "query", schema: count },
        { name: "limit", in: "header", schema: count }
      ),
      "/halves": declaring({ name: "limit", in: "query", schema: count }),
      "/bodies": {
        get: {
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { offset: count } },
              },
            },
          },
          responses: rows,
        },
      },
      // A write whose answer holds the list: no list.
      "/searches": { post: { responses: rows } },
    });
    const everyList = await readSpec(text, url, offsetReading(true));
    const declaredOnly = await readSpec(text, url, offsetReading());
    // Each reads as it does where the API takes them on no list it doesn't
    // declare them on: nothing added, nothing paged by offset.
    expect(everyList).toStrictEqual(declaredOnly);
    expect(
      everyList.operations.map(({ name, page, parameters }) => [
        name,
        page !== undefined,
        page?.offset,
        parameters.map((parameter) => `${parameter.in} ${parameter.name}`),
      ])
    ).toStrictEqual([
      ["boards.items.list", true, undefined, ["path offset"]],
      ["headers.list", true, undefined, []],
      ["cookies.list", true, undefined, []],
      ["objects.list", true, undefined, []],
      ["anything.list", true, undefined, []],
      ["contents.list", true, undefined, []],
      ["mixed.list", true, undefined, ["query offset"]],
      ["twice.list", true, undefined, ["query offset", "query limit"]],
      ["halves.list", true, undefined, ["query limit"]],
      ["bodies.list", true, undefined, []],
      ["searches.create", false, undefined, []],
    ]);
  });

  it("refuses to read lists by an offset and a limit that are one parameter, or by both a page and an offset", async () => {
    const text = specText(pipedrivePaths);
    const refused = [
      { items: "data", offset: "at", limit: "at", most: 10 },
      { items: "data", page: "page", offset: "at", limit: "size", most: 10 },
      { items: "data", offset: "at", limit: "size", most: 0 },
      { items: "data", offset: "at", limit: "size", most: 10_001 },
      { items: "data", offset: "at", limit: "size" },
      ...[
        "toString",
        "valueOf",
        "constructor",
        "__proto__",
        "prototype",
        "hasOwnProperty",
      ].flatMap((name) => [
        { items: "data", offset: name, limit: "size", most: 10 },
        { items: "data", offset: "at", limit: name, most: 10 },
        { items: name, offset: "at", limit: "size", most: 10 },
        { items: "data", page: name },
      ]),
    ];
    expect(
      refused.map((list) => specListSchema.safeParse(list).success)
    ).toStrictEqual(refused.map(() => false));
    // What the schema takes, the generator reads.
    const taken = specListSchema.parse({
      items: "data",
      offset: "at",
      limit: "size",
      most: 10_000,
      everyList: true,
    });
    const read = await readSpec(text, url, { list: taken });
    expect(read.operations.length).toBeGreaterThan(0);
  });

  it("refuses an API's address no connector may call, whoever gives it", async () => {
    const text = specText(pipedrivePaths);
    const servers = [
      "api.example.test",
      "http://{company}.example.test",
      "https://{company}.{region}.example.test",
      "https://user@{company}.example.test",
      "https://{company}.example.test:8443",
      "https://{company}.example.test/{version}",
      "https://{company}.example.test/v2?key=1",
      "https://127.0.0.1",
      // A whole host: nothing of it would be the vendor's.
      "https://{host}",
      "https://{host}/v2",
    ];
    const ends = await Promise.allSettled(
      servers.map(async (server) => await readSpec(text, url, { server }))
    );
    expect(
      ends.map((end) =>
        end.status === "rejected" && end.reason instanceof SpecError
          ? "refused"
          : end
      )
    ).toStrictEqual(servers.map(() => "refused"));
  });

  it("makes no tool of an operation whose arguments take keys no one names", async () => {
    const spec = await readSpec(
      specText({
        "/labels": free({
          type: "object",
          additionalProperties: { type: "string" },
        }),
        "/notes": free({
          type: "array",
          items: { type: "object", additionalProperties: { type: "integer" } },
        }),
      }),
      url
    );
    expect(
      spec.skipped.map(({ method, path }) => `${method} ${path}`)
    ).toStrictEqual(["POST /labels", "POST /notes"]);
  });

  it("makes no tool of an operation a connector can't call or send as the spec has it", async () => {
    const answered = { responses: ok({ type: "object", properties: {} }) };
    const body = (schema: unknown) => ({
      requestBody: {
        required: true,
        content: { "application/json": { schema } },
      },
      ...answered,
    });
    const spec = await readSpec(
      specText({
        "/deals": { options: answered, trace: answered },
        "/deals/{deal-id}": {
          get: {
            parameters: [{ ...idParameter, name: "deal-id" }],
            ...answered,
          },
        },
        "/things/batch": { post: answered },
        "/notes": { post: body({ type: "array", items: { type: "string" } }) },
        "/labels": { post: body({ type: "object" }) },
        "/stages": {
          get: {
            responses: ok({
              type: "object",
              nullable: true,
              properties: { data: { type: "array", items: Deal } },
            }),
          },
        },
      }),
      url
    );
    expect(spec.operations).toStrictEqual([]);
    expect(spec.skipped).toStrictEqual([
      {
        method: "OPTIONS",
        path: "/deals",
        reason: "Its method isn't one a connector may call.",
      },
      {
        method: "TRACE",
        path: "/deals",
        reason: "Its method isn't one a connector may call.",
      },
      {
        method: "GET",
        path: "/deals/{deal-id}",
        reason: "Its path isn't one a route may take.",
      },
      {
        method: "POST",
        path: "/things/batch",
        reason: "Its path isn't one a route may take.",
      },
      {
        method: "POST",
        path: "/notes",
        reason: "Its body can't be typed as an object.",
      },
      {
        method: "POST",
        path: "/labels",
        reason: "Its body can't be typed as an object.",
      },
      { method: "GET", path: "/stages", reason: "Its answer isn't an object." },
    ]);
  });

  it("pages only a whole list or an answer that names its cursor", async () => {
    const spec = await readSpec(
      specText({
        "/users/me": {
          get: {
            operationId: "getCurrentUser",
            responses: ok({
              type: "object",
              properties: {
                id: { type: "integer" },
                roles: { type: "array", items: { type: "string" } },
              },
            }),
          },
        },
      }),
      url
    );
    const [me] = spec.operations;
    expect([me?.name, me?.page, me?.returns]).toStrictEqual([
      "users.me.getCurrentUser",
      undefined,
      v.object({
        id: v.number().integer().optional(),
        roles: v.array(v.string()).optional(),
      }).descriptor,
    ]);
  });

  it("signs in with a header as a connector sends it, asking only for the scopes its tools need", async () => {
    const oauth = {
      type: "oauth2",
      flows: {
        authorizationCode: {
          authorizationUrl: "https://oauth.example.test/authorize",
          tokenUrl: "https://oauth.example.test/token",
          scopes: { "deals:read": "Read deals", "admin:all": "Everything" },
        },
      },
    };
    expect([
      await schemeSigningIn({
        type: "apiKey",
        in: "header",
        name: "X-API-Key",
      }),
      await schemeSigningIn({ type: "http", scheme: "bearer" }),
      await schemeSigningIn({ type: "apiKey", in: "header", name: "Cookie" }),
      await schemeSigningIn(oauth, ["deals:read"]),
    ]).toStrictEqual([
      { kind: "apiKey", header: "x-api-key" },
      { kind: "apiKey", header: "authorization", prefix: "Bearer " },
      undefined,
      {
        kind: "oauth2",
        authorizeUrl: "https://oauth.example.test/authorize",
        tokenUrl: "https://oauth.example.test/token",
        scopes: { "deals:read": "Read deals" },
      },
    ]);
    await expect(
      schemeSigningIn({
        ...oauth,
        flows: {
          authorizationCode: {
            ...oauth.flows.authorizationCode,
            scopes: {},
          },
        },
      })
    ).rejects.toThrow("can't ask for these 0 OAuth scopes");
  });

  it("keeps a body's required fields required where the body itself is optional", async () => {
    const spec = await readSpec(
      specText({
        "/deals": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["title"],
                    properties: {
                      title: { type: "string" },
                      value: { type: "number" },
                    },
                  },
                },
              },
            },
            responses: ok({ type: "object", properties: {} }),
          },
        },
      }),
      url
    );
    const [create] = spec.operations;
    expect(
      create?.args.kind === "object" &&
        Object.entries(create.args.fields).map(([name, field]) => [
          name,
          field.presence,
        ])
    ).toStrictEqual([
      ["title", "required"],
      ["value", "optional"],
    ]);
  });

  it("reads an allOf of one schema as that schema, and an answer's enum as any value of its type", async () => {
    const spec = await readSpec(
      specText({
        "/deals/{id}": {
          parameters: [idParameter],
          get: {
            parameters: [
              {
                name: "status",
                in: "query",
                schema: { type: "string", enum: ["open", "won"] },
              },
              {
                name: "labels",
                in: "query",
                schema: {
                  type: "array",
                  items: { type: "string", nullable: true },
                },
              },
            ],
            responses: ok({
              type: "object",
              properties: {
                visible_to: { allOf: [{ type: "integer", enum: [1, 3] }] },
                status: { type: "string", enum: ["open", "won"] },
                label: { allOf: [{ allOf: [{ type: "string" }] }] },
                choice: {
                  description: "A label or its number",
                  allOf: [{ oneOf: [{ type: "string" }, { type: "integer" }] }],
                },
              },
            }),
          },
        },
      }),
      url
    );
    const [get] = spec.operations;
    expect({
      args: get?.args.kind === "object" && Object.keys(get.args.fields),
      status: get?.args.kind === "object" && get.args.fields.status?.kind,
      answer:
        get?.returns.kind === "object" &&
        Object.entries(get.returns.fields).map(([name, field]) => [
          name,
          field.kind,
        ]),
    }).toStrictEqual({
      args: ["id", "status"],
      status: "enum",
      answer: [
        ["visible_to", "number"],
        ["status", "string"],
        ["label", "string"],
        ["choice", "union"],
      ],
    });
  });

  it("types an object two of whose allOf members build on the same schema, one they share, and never one that holds itself", async () => {
    const base = {
      allOf: [
        {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      ],
    };
    const spec = await readSpec(
      specText(
        {
          "/deals": {
            get: {
              operationId: "listDeals",
              responses: ok({
                type: "object",
                properties: {
                  shared: { allOf: [onBase("name"), onBase("date")] },
                  circular: { $ref: "#/components/schemas/Circular" },
                },
              }),
            },
          },
        },
        {
          security: [],
          components: {
            schemas: {
              Base: base,
              Circular: {
                allOf: [
                  { $ref: "#/components/schemas/Circular" },
                  { type: "string" },
                ],
              },
            },
          },
        }
      ),
      url
    );
    const [get] = spec.operations;
    const fields = get?.returns.kind === "object" ? get.returns.fields : {};
    expect({
      shared:
        fields.shared?.kind === "object" && Object.keys(fields.shared.fields),
      circular: fields.circular?.kind,
    }).toStrictEqual({ shared: ["id", "name", "date"], circular: "record" });
  });

  it("keeps an operation whose request is built from schemas that share a base, their required fields required", async () => {
    const spec = await readSpec(
      specText(
        {
          "/deals": {
            post: {
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { allOf: [onBase("name"), onBase("date")] },
                  },
                },
              },
              responses: ok({ type: "object", properties: {} }),
            },
          },
        },
        {
          security: [],
          components: {
            schemas: {
              Base: {
                allOf: [
                  {
                    type: "object",
                    required: ["id"],
                    properties: { id: { type: "string" } },
                  },
                ],
              },
            },
          },
        }
      ),
      url
    );
    const [create] = spec.operations;
    expect({
      skipped: spec.skipped,
      fields:
        create?.args.kind === "object" &&
        Object.entries(create.args.fields).map(([name, field]) => [
          name,
          field.presence,
        ]),
    }).toStrictEqual({
      skipped: [],
      fields: [
        ["id", "required"],
        ["name", "required"],
        ["date", "required"],
      ],
    });
  });

  it("names no tool by a vendor's name that is a standard action", async () => {
    const spec = await readSpec(
      specText({
        "/deals/{id}/merge": {
          parameters: [idParameter],
          put: {
            operationId: "delete",
            responses: ok({ type: "object", properties: {} }),
          },
        },
      }),
      url
    );
    expect({
      tools: spec.operations,
      skipped: spec.skipped.map(({ method, path }) => `${method} ${path}`),
    }).toStrictEqual({ tools: [], skipped: ["PUT /deals/{id}/merge"] });
  });

  it("names an operation by its route's last literal where the vendor's name for it ends in that literal", async () => {
    const answer = ok({ type: "object", properties: {} });
    const spec = await readSpec(
      specText({
        "/deals/{id}/merge": {
          parameters: [idParameter],
          post: { operationId: "deals.deal.merge", responses: answer },
        },
        "/deals/{id}/archive": {
          parameters: [idParameter],
          post: { operationId: "archive", responses: answer },
        },
        "/deals/{id}/followers": {
          parameters: [idParameter],
          post: { operationId: "addDealFollower", responses: answer },
        },
      }),
      url
    );
    expect(spec.operations.map((tool) => tool.name)).toStrictEqual([
      "deals.merge",
      "deals.archive",
      "deals.followers.create",
    ]);
  });

  it("keeps a create's name, and its class, where the vendor's name would class it lower", async () => {
    const answer = ok({ type: "object", properties: {} });
    const { source, spec } = await generateConnector(
      specText({
        "/chats/{id}/topics": {
          parameters: [idParameter],
          post: { operationId: "chats.topics", responses: answer },
        },
        "/conversations/{id}/snapshot": {
          parameters: [idParameter],
          post: { operationId: "conversations.snapshot", responses: answer },
        },
        "/chats/{id}/messages/search": {
          parameters: [idParameter],
          post: { operationId: "chats.messages.search", responses: answer },
        },
        // Its path posts to what people said: it reaches others by that,
        // so the vendor's name classes it no lower.
        "/channels/{id}/messages": {
          parameters: [idParameter],
          post: { operationId: "chat.channels.messages", responses: answer },
        },
      }),
      url,
      { reach: "company" }
    );
    expect({
      tools: spec.operations.map((tool) => tool.name),
      reachingOthers: source.match(/reach: "others"/gu)?.length,
    }).toStrictEqual({
      tools: [
        "chats.topics.create",
        "conversations.snapshot.create",
        "chats.messages.search.create",
        "channels.messages",
      ],
      reachingOthers: 4,
    });
  });

  it("never names an operation by a standard action, or by one an App can't list", async () => {
    const answer = ok({ type: "object", properties: {} });
    const spec = await readSpec(
      specText({
        "/deals/{id}/get": {
          parameters: [idParameter],
          post: { operationId: "deals.get", responses: answer },
        },
        "/deals/{id}/update": {
          parameters: [idParameter],
          post: { operationId: "deals.update", responses: answer },
        },
        "/deals/{id}/then": {
          parameters: [idParameter],
          post: { operationId: "deals.then", responses: answer },
        },
      }),
      url
    );
    expect(spec.operations.map((tool) => tool.name)).toStrictEqual([
      "deals.get.create",
      "deals.update.create",
      "deals.then.create",
    ]);
  });

  it("names two operations that would share a name by the vendor's operation names", async () => {
    const spec = await readSpec(
      specText({
        "/deals/{id}": {
          parameters: [idParameter],
          put: {
            operationId: "replaceDeal",
            responses: ok({
              type: "object",
              properties: { id: { type: "integer" } },
            }),
          },
          patch: {
            operationId: "updateDeal",
            responses: ok({
              type: "object",
              properties: { id: { type: "integer" } },
            }),
          },
        },
        // A path's `.json` is no part of a name: these two share theirs.
        "/orders/{id}": {
          parameters: [idParameter],
          get: {
            operationId: "getOrder",
            responses: ok({ type: "object", properties: {} }),
          },
        },
        "/orders/{id}.json": {
          parameters: [idParameter],
          get: { responses: ok({ type: "object", properties: {} }) },
        },
        "/stages/{id}.json": {
          parameters: [idParameter],
          get: { responses: ok({ type: "object", properties: {} }) },
        },
      }),
      url
    );
    expect(spec.operations.map(({ name, path }) => [name, path])).toStrictEqual(
      [
        ["deals.replaceDeal", "/deals/{id}"],
        ["deals.updateDeal", "/deals/{id}"],
        ["orders.getOrder", "/orders/{id}"],
        ["stages.get", "/stages/{id}.json"],
      ]
    );
    expect(spec.skipped).toStrictEqual([
      {
        method: "GET",
        path: "/orders/{id}.json",
        reason:
          "It needs a plain operation name for its tool's name, and has none.",
      },
    ]);
  });

  it("generates lazy GET declarations only for direct reads", async () => {
    const { source } = await generateConnector(
      specText({
        "/deals/{id}": {
          get: {
            parameters: [
              {
                name: "id",
                in: "path",
                required: true,
                schema: { type: "string" },
              },
              queryParameter("fields"),
            ],
            responses: ok(Deal),
          },
        },
        "/deals": { get: { responses: ok({ type: "array", items: Deal }) } },
      }),
      url
    );
    expect(source).toContain('get "deals.get"()');
    expect(source).toContain(
      'handler: http.get("/deals/{id}", { query: ["fields"] })'
    );
    expect(source).toContain("handler: async ({ api },");
    expect(source).not.toContain('http.get("/deals"');
  });

  it("writes source that records the spec's URL, its hash and the scheme it was read for", async () => {
    const text = specText(pipedrivePaths);
    const { source, spec } = await generateConnector(text, url);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text)
    );
    const hash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    expect(spec.sha256).toBe(hash);
    expect(source).toContain(
      `export const openapi = { url: ${JSON.stringify(url)}, sha256: "${hash}" } as const;`
    );
    expect(statements(source)).toStrictEqual(sourceStatements);
    const withKey = await generateConnector(text, url, { scheme: "api_key" });
    expect(withKey.source).toContain(
      `export const openapi = { url: ${JSON.stringify(url)}, sha256: "${hash}", scheme: "api_key" } as const;`
    );
  });

  it("reads Swagger 2.0 as OpenAPI 3.1", async () => {
    const spec = await readSpec(
      JSON.stringify({
        swagger: "2.0",
        info: { title: "Old", version: "1" },
        host: "api.example.test",
        basePath: "/v1",
        schemes: ["https"],
        paths: {
          "/deals/{id}": {
            get: {
              operationId: "getDeal",
              parameters: [
                { name: "id", in: "path", required: true, type: "integer" },
              ],
              responses: {
                "200": {
                  description: "ok",
                  schema: {
                    type: "object",
                    properties: { id: { type: "integer" } },
                  },
                },
              },
            },
          },
        },
      }),
      url
    );
    expect(
      spec.operations.map((tool) => `${tool.name} ${tool.path}`)
    ).toStrictEqual(["deals.get /deals/{id}"]);
    expect(spec.base).toBe("/v1");
  });
});

const urlsSigningIn = async (authorizationUrl: string, tokenUrl: string) => {
  const text = specText(pipedrivePaths, {
    components: {
      securitySchemes: {
        oauth2: {
          type: "oauth2",
          flows: {
            authorizationCode: { authorizationUrl, tokenUrl, scopes: {} },
          },
        },
      },
    },
    security: [{ oauth2: [] }],
  });
  const spec = await readSpec(text, url);
  return spec.auth;
};

describe("a hostile spec", () => {
  it("can't write code through an operation name", async () => {
    const hostile = [
      'x"); globalThis.pwned = 1; ("',
      "constructor",
      "__proto__",
      "a.b",
      "x".repeat(200),
    ];
    const paths = Object.fromEntries(
      hostile.map((operationId, index) => [
        `/deals/{id}/thing${index}`,
        {
          parameters: [idParameter],
          put: {
            operationId,
            responses: { "204": { description: "done" } },
          },
        },
      ])
    );
    const { source, spec } = await generateConnector(specText(paths), url);
    expect(spec.operations).toStrictEqual([]);
    expect(spec.skipped).toHaveLength(hostile.length);
    expect(source).not.toContain("pwned");
    expect(statements(source)).toStrictEqual(sourceStatements);
  });

  it("can't pass an argument named as an object's own", async () => {
    const spec = await readSpec(
      specText({
        "/deals": {
          get: {
            parameters: [
              { name: "toString", in: "query", schema: { type: "string" } },
              { name: "limit", in: "query", schema: { type: "integer" } },
            ],
            responses: ok({ type: "array", items: Deal }),
          },
          post: {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["valueOf"],
                    properties: { valueOf: { type: "string" } },
                  },
                },
              },
            },
            responses: ok({ type: "object", properties: {} }),
          },
        },
      }),
      url
    );
    const [list] = spec.operations;
    expect(
      list?.args.kind === "object" && Object.keys(list.args.fields)
    ).toStrictEqual(["limit"]);
    expect(spec.skipped).toStrictEqual([
      {
        method: "POST",
        path: "/deals",
        reason: "Its body can't be typed as an object.",
      },
    ]);
  });

  it("can't write code through a description, a field or a scope", async () => {
    const quote = '"}); globalThis.pwned = 1; /*';
    const scope = "'});globalThis.pwned=1;/*";
    const text = specText(
      {
        "/deals": {
          get: {
            summary: `*/ ${quote}\n</script>\u2028`,
            security: [{ oauth2: [scope] }],
            responses: ok({
              type: "array",
              items: {
                type: "object",
                properties: {
                  [quote]: { type: "string" },
                  ["__proto__"]: { type: "string" },
                  constructor: { type: "string" },
                  ["x".repeat(65)]: { type: "string" },
                  ok: { type: "string" },
                },
              },
            }),
          },
        },
      },
      {
        components: {
          securitySchemes: {
            oauth2: {
              type: "oauth2",
              flows: {
                authorizationCode: {
                  authorizationUrl: "https://oauth.example.test/authorize",
                  tokenUrl: "https://oauth.example.test/token",
                  scopes: { [scope]: quote },
                },
              },
            },
          },
        },
      }
    );
    const { source, spec } = await generateConnector(text, url);
    const [list] = spec.operations;
    expect(
      list?.page?.item.kind === "object" && Object.keys(list.page.item.fields)
    ).toStrictEqual([quote, "ok"]);
    expect(statements(source)).toStrictEqual(sourceStatements);
  });

  it("can't write code through what a parameter says, or what the generator is told of its lists", async () => {
    const breakout = `"'\`\${globalThis.pwned}\`\n*/ }); globalThis.pwned = 1; //\u2028`;
    const items = breakout.slice(0, 64);
    const page = `p${breakout}`.slice(0, 64);
    const text = specText({
      "/deals": {
        get: {
          summary: breakout,
          parameters: [
            {
              name: page,
              in: "query",
              description: breakout,
              schema: { type: "string" },
            },
          ],
          responses: ok({}),
        },
      },
    });
    const { source, spec } = await generateConnector(text, url, {
      list: { items, page },
    });
    expect(
      spec.operations.map(({ page: paged }) => [
        paged?.items,
        paged?.counted?.name,
      ])
    ).toStrictEqual([[[items], page]]);
    // One more than any source's: the page after one, where they are counted.
    expect(statements(source)).toStrictEqual(
      sourceStatements.toSpliced(5, 0, "VariableDeclaration")
    );
    // Nor through the offset and the limit it is told, which no list declares.
    const offset = `o${breakout}`.slice(0, 64);
    const limit = `l${breakout}`.slice(0, 64);
    const byOffset = await generateConnector(text, url, {
      list: { items, offset, limit, most: 10, everyList: true },
    });
    const [listed] = byOffset.spec.operations;
    expect([
      listed?.page?.offset,
      listed?.args.kind === "object" && Object.keys(listed.args.fields),
    ]).toStrictEqual([{ offset, limit, most: 10 }, [page, offset, limit]]);
    // One more than any source's: the offset after a page.
    expect(statements(byOffset.source)).toStrictEqual(
      sourceStatements.toSpliced(5, 0, "VariableDeclaration")
    );
  });

  it("can't name a route outside the API or with what a path may not hold", async () => {
    const paths = [
      "/deals/../admin",
      "/deals/%2e%2e",
      "/deals?admin=1",
      "/deals#x",
      "/deals/{id}x",
      "/déals",
      "/deals//x",
      'deals"',
      "/deals/{id}/{id}",
      "/",
    ];
    for (const path of paths) {
      const text = specText({
        [path]: {
          put: {
            operationId: "updateThing",
            responses: ok({ type: "string" }),
          },
        },
      });
      // oxlint-disable-next-line no-await-in-loop -- one spec at a time, each its own case
      const refused = await readSpec(text, url)
        .then((spec) => spec.operations.length === 0)
        .catch((error: unknown) => error instanceof SpecError);
      expect({ path, refused }).toStrictEqual({ path, refused: true });
    }
  });

  it("refuses a server that isn't plain HTTPS, and a spec too large", async () => {
    const serving = async (server: string) =>
      await readSpec(
        specText(pipedrivePaths, { servers: [{ url: server }] }),
        url
      );
    const refusals = [
      ["http://api.example.test", "plain HTTPS"],
      [["https://user", "secret@api.example.test"].join(":"), "plain HTTPS"],
      ["https://api.example.test/v1?key=1", "plain HTTPS"],
      ["https://api.example.test/v1/%20x", "path no route may take"],
      ["https://api.example.test:8443/v1", "isn't a host a connector may call"],
    ] as const;
    for (const [server, refusal] of refusals) {
      // oxlint-disable-next-line no-await-in-loop -- one server at a time, each its own case
      await expect(serving(server)).rejects.toThrow(refusal);
    }
    await expect(
      readSpec(" ".repeat(16 * 1024 * 1024 + 1), url)
    ).rejects.toThrow("larger than 16 MiB");
  });

  it("signs in only through plain HTTPS endpoints", async () => {
    expect([
      await urlsSigningIn(
        "data:text/html,x",
        "https://oauth.example.test/token"
      ),
      await urlsSigningIn(
        "https://oauth.example.test/authorize",
        "http://oauth.example.test/token"
      ),
      await urlsSigningIn(
        "https://oauth.example.test/authorize?audience=crm",
        "https://oauth.example.test/token"
      ),
    ]).toStrictEqual([undefined, undefined, undefined]);
  });
});
