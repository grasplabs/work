import { v } from "@grasp-os/runtime/app";
import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { toolContractOf } from "@grasp-os/runtime/connector";
import { readRoute } from "@grasp-os/runtime/connector/names";
import { describe, expect, it } from "vite-plus/test";

import { checkMirror } from "./mirror.ts";
import type { MirrorProblem, MirrorTool } from "./mirror.ts";
import { readSpec } from "./openapi.ts";
import type { RuledShape } from "./tool-names.ts";

/**
 * What the tool rules read of a tool that sends nowhere and mails no one,
 * and says it only reads where its method does.
 */
const unruled: RuledShape = { readOnly: true, routes: [] };

/** The input schema of a tool that takes no arguments. */
const noInput = { type: "object" };

/** A problem as one line: what it is of, and what is wrong. */
const lineOf = (problem: MirrorProblem): string =>
  `${"tool" in problem ? problem.tool : problem.route}: ${problem.message}`;

// The mirror rule: every tool named from its route, and, where the
// vendor's spec is known, held to it field by field. The tools are built
// with `v`, as a connector's definition declares them.

/** A GET the spec has that makes no tool (its answer isn't an object), its path 200 characters long. */
const longReports = `/reports/${"r".repeat(191)}`;

/**
 * A GET that makes no tool, its path long enough to be cut where a message
 * names it, and cut there between the braces of its two parameters.
 */
const twoLongParameters = `/x/{${"a".repeat(100)}}/y/{${"b".repeat(100)}}`;

/** An operation that answers text: it makes no tool. */
const answersText = {
  get: {
    responses: {
      "200": {
        description: "ok",
        content: { "application/json": { schema: { type: "string" } } },
      },
    },
  },
};

const spec = await readSpec(
  JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Deals", version: "2" },
    servers: [{ url: "https://api.example.test/api/v2" }],
    paths: {
      "/deals": {
        get: {
          operationId: "getDeals",
          parameters: [
            { name: "pipeline_id", in: "query", schema: { type: "integer" } },
            { name: "status", in: "query", schema: { type: "string" } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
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
                          required: ["id"],
                          properties: {
                            id: { type: "integer" },
                            title: { type: "string" },
                            stage_id: { type: ["integer", "null"] },
                          },
                        },
                      },
                      additional_data: {
                        type: "object",
                        properties: {
                          next_cursor: { type: ["string", "null"] },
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
      [longReports]: answersText,
      [twoLongParameters]: answersText,
      "/me": {
        get: {
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "string" } } },
            },
          },
        },
      },
      "/files/{id}:download": {
        servers: [{ url: "https://files.example.test" }],
        get: {
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/lookup": {
        servers: [{ url: "https://files.example.test" }],
        get: {
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/deals/{id}": {
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" },
          },
        ],
        patch: {
          operationId: "updateDeal",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    value: { type: "number" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { success: { type: "boolean" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  }),
  "https://developers.example.test/openapi.json"
);

const shape = (fields: Record<string, { descriptor: ValueDescriptor }>) =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [name, field.descriptor])
  );

const page = (item: Parameters<typeof v.array>[0]) =>
  v.object({ items: v.array(item), next: v.string().nullable() }).descriptor;

const dealsList = (changes: Partial<MirrorTool> = {}): MirrorTool => ({
  name: "deals.list",
  routes: ["GET /deals"],
  args: shape({
    pipeline_id: v.number().integer().optional(),
    cursor: v.string().optional(),
  }),
  returns: page(
    v.object({
      id: v.number().integer(),
      stage_id: v.number().integer().nullable().optional(),
    })
  ),
  input: noInput,
  ruled: unruled,
  ...changes,
});

const messages = (tools: MirrorTool[], withSpec = true) =>
  checkMirror(tools, withSpec ? spec : undefined).map(lineOf);

const stagesGetting = (status: {
  descriptor: ValueDescriptor;
}): MirrorTool => ({
  name: "stages.get",
  routes: ["GET /stages/{status}"],
  args: shape({ status }),
  returns: v.object({ id: v.number().integer().optional() }).descriptor,
  input: noInput,
  ruled: unruled,
});

describe("a tool held to the vendor's spec", () => {
  it("passes as the generator made it", () => {
    const generated = spec.operations.map((operation) => ({
      name: operation.name,
      routes: [`${operation.method} ${operation.path}`],
      args: operation.args.kind === "object" ? operation.args.fields : {},
      returns: operation.returns,
      input: noInput,
      ruled: unruled,
    }));
    expect(generated.map((tool) => tool.name)).toStrictEqual([
      "deals.list",
      "deals.update",
    ]);
    expect(messages(generated)).toStrictEqual([]);
  });

  it("may be narrowed: fewer arguments, a fixed set of values, fewer fields", () => {
    expect(
      messages([
        dealsList({
          args: shape({ status: v.enum(["open", "won"]).optional() }),
          returns: page(v.object({ id: v.number().integer() })),
        }),
      ])
    ).toStrictEqual([]);
  });

  it("may narrow a path argument to fixed values, each one segment", async () => {
    const stages = await readSpec(
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Stages", version: "1" },
        servers: [{ url: "https://api.example.test/api/v2" }],
        paths: {
          "/stages/{status}": {
            get: {
              operationId: "getStage",
              parameters: [
                {
                  name: "status",
                  in: "path",
                  required: true,
                  schema: { type: "string" },
                },
              ],
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: {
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
      }),
      "https://developers.example.test/stages.json"
    );
    expect(
      checkMirror(
        [
          stagesGetting(v.string().segment()),
          stagesGetting(v.enum(["open", "won"])),
          stagesGetting(v.literal("open")),
          stagesGetting(v.enum(["open", "a/b"])),
          stagesGetting(v.literal("..")),
        ],
        stages
      ).map(lineOf)
    ).toStrictEqual(
      Array.from({ length: 2 }, () => [
        "stages.get: args.status doesn't keep the vendor's type.",
        "stages.get: args.status fills the path parameter {status}: declare it v.string().segment(), a number or fixed values.",
      ]).flat()
    );
  });

  it("is refused a renamed argument or field", () => {
    expect(
      messages([
        dealsList({
          args: shape({ pipelineId: v.number().integer().optional() }),
        }),
        dealsList({
          returns: page(
            v.object({
              id: v.number().integer(),
              stageId: v.number().integer().nullable().optional(),
            })
          ),
        }),
      ])
    ).toStrictEqual([
      "deals.list: args.pipelineId isn't a field of the vendor's: keep the vendor's names and shapes.",
      "deals.list: returns.items[].stageId isn't a field of the vendor's: keep the vendor's names and shapes.",
    ]);
  });

  it("is refused a reshaped argument or answer", () => {
    expect(
      messages([
        dealsList({ args: shape({ pipeline_id: v.string().optional() }) }),
        dealsList({
          returns: page(
            v.object({
              id: v.number().integer(),
              stage_id: v.number().integer().optional(),
            })
          ),
        }),
        dealsList({
          returns: page(
            v.object({ id: v.number().integer(), title: v.string() })
          ),
        }),
        dealsList({
          returns: v.object({
            data: v.array(v.object({ id: v.number().integer() })),
          }).descriptor,
        }),
        {
          name: "deals.update",
          routes: ["PATCH /deals/{id}"],
          args: shape({
            id: v.number().integer(),
            deal: v.object({ title: v.string() }),
          }),
          returns: v.object({ success: v.boolean().optional() }).descriptor,
          input: noInput,
          ruled: unruled,
        },
      ])
    ).toStrictEqual([
      "deals.list: args.pipeline_id doesn't keep the vendor's type.",
      "deals.list: returns.items[].stage_id isn't nullable, but the vendor's answer may be null.",
      "deals.list: returns.items[].title is required, but the vendor's answer may leave it out.",
      "deals.list: A list answers page(item): { items, next }.",
      "deals.update: args.deal isn't a field of the vendor's: keep the vendor's names and shapes.",
    ]);
  });

  it("is refused a list whose next isn't of the type that asks for its next page", async () => {
    const listing = {
      responses: {
        "200": {
          description: "ok",
          content: { "application/json": { schema: { type: "object" } } },
        },
      },
    };
    const paged = (schema: unknown) => ({
      get: {
        parameters: [{ name: "sheet", in: "query", schema }],
        ...listing,
      },
    });
    const sheets = await readSpec(
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Sheets", version: "1" },
        servers: [{ url: "https://api.example.test/api/v2" }],
        paths: {
          "/numbered": paged({ type: "integer" }),
          "/texted": paged({ type: "string" }),
        },
      }),
      "https://developers.example.test/sheets.json",
      { list: { items: "entries", page: "sheet" } }
    );
    const nexts = {
      whole: v.number().integer().nullable(),
      fraction: v.number().nullable(),
      text: v.string().nullable(),
    };
    const found = ["numbered", "texted"].flatMap((family) =>
      Object.entries(nexts).map(([name, next]) => [
        `${family} ${name}`,
        checkMirror(
          [
            {
              name: `${family}.list`,
              routes: [`GET /${family}`],
              args: {},
              returns: v.object({ items: v.array(v.json()), next }).descriptor,
              input: noInput,
              ruled: unruled,
            },
          ],
          sheets
        ).map(({ message }) => message),
      ])
    );
    const shapeless = "A list answers page(item): { items, next }.";
    expect(Object.fromEntries(found)).toStrictEqual({
      "numbered whole": [],
      "numbered fraction": [shapeless],
      "numbered text": [
        "Its next page is asked for with a number: it answers countedPage(item), whose next is one.",
      ],
      "texted whole": [
        "Its next page isn't asked for with a number: it answers page(item), whose next is text.",
      ],
      "texted fraction": [shapeless],
      "texted text": [],
    });
  });

  it("takes a list's offset and limit only as the reading of its spec gives them, within its bounds", async () => {
    const rows = {
      responses: {
        "200": {
          description: "ok",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  rows: { type: "array", items: { type: "object" } },
                },
              },
            },
          },
        },
      },
    };
    const text = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Ledger", version: "1" },
      servers: [{ url: "https://api.example.test/api/v2" }],
      paths: {
        "/entries": { get: rows },
        "/totals": {
          get: {
            operationId: "getTotals",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: { total: { type: "integer" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const list = { items: "rows", offset: "offset", limit: "limit", most: 100 };
    const [everyList, declaredOnly] = await Promise.all([
      readSpec(text, "https://developers.example.test/ledger.json", {
        list: { ...list, everyList: true },
      }),
      readSpec(text, "https://developers.example.test/ledger.json", { list }),
    ]);
    const counted = v.object({
      items: v.array(v.json()),
      next: v.number().integer().nullable(),
    }).descriptor;
    const tool = (
      name: string,
      route: string,
      args: Record<string, { descriptor: ValueDescriptor }>,
      returns: ValueDescriptor = counted
    ): MirrorTool => ({
      name,
      routes: [route],
      args: shape(args),
      returns,
      input: noInput,
      ruled: unruled,
    });
    const entries = (
      limit: { descriptor: ValueDescriptor },
      returns?: ValueDescriptor,
      offset: { descriptor: ValueDescriptor } = v
        .number()
        .integer()
        .min(0)
        .optional()
    ) => tool("entries.list", "GET /entries", { offset, limit }, returns);
    const found = (
      each: Record<string, MirrorTool>,
      read: typeof everyList = everyList
    ) =>
      Object.fromEntries(
        Object.entries(each).map(([name, held]) => [
          name,
          checkMirror([held], read).map(({ message }) => message),
        ])
      );
    const bounded = v.number().integer().min(1).max(100).optional();
    expect(
      found({
        asRead: entries(bounded),
        narrower: entries(v.number().integer().min(1).max(10).optional()),
        larger: entries(v.number().integer().min(1).max(1000).optional()),
        unbounded: entries(v.number().integer().optional()),
        fromNothing: entries(v.number().integer().min(0).max(100).optional()),
        offsetBelowNothing: entries(
          bounded,
          undefined,
          v.number().integer().min(-1).optional()
        ),
        offsetUnbounded: entries(
          bounded,
          undefined,
          v.number().integer().optional()
        ),
        offsetFraction: entries(
          bounded,
          undefined,
          v.number().min(0).optional()
        ),
        offsetFromLater: entries(
          bounded,
          undefined,
          v.number().integer().min(10).optional()
        ),
        textNext: entries(
          bounded,
          v.object({ items: v.array(v.json()), next: v.string().nullable() })
            .descriptor
        ),
        notAList: tool(
          "totals.getTotals",
          "GET /totals",
          {
            offset: v.number().integer().min(0).optional(),
          },
          v.object({ total: v.number().integer().optional() }).descriptor
        ),
      })
    ).toStrictEqual({
      asRead: [],
      narrower: [],
      larger: ["args.limit doesn't keep the vendor's type."],
      unbounded: ["args.limit doesn't keep the vendor's type."],
      fromNothing: ["args.limit doesn't keep the vendor's type."],
      offsetBelowNothing: ["args.offset doesn't keep the vendor's type."],
      offsetUnbounded: ["args.offset doesn't keep the vendor's type."],
      offsetFraction: ["args.offset doesn't keep the vendor's type."],
      offsetFromLater: [],
      textNext: [
        "Its next page is asked for with a number: it answers countedPage(item), whose next is one.",
      ],
      notAList: [
        "args.offset isn't a field of the vendor's: keep the vendor's names and shapes.",
      ],
    });
    // Where the API doesn't take them on every list, a list that declares
    // neither takes neither.
    expect(
      found({ declaredOnly: entries(bounded) }, declaredOnly)
    ).toStrictEqual({
      declaredOnly: [
        "args.offset isn't a field of the vendor's: keep the vendor's names and shapes.",
        "Its next page isn't asked for with a number: it answers page(item), whose next is text.",
      ],
    });
  });

  it("is refused a name or a path parameter that doesn't follow from its route", () => {
    expect(
      messages([
        dealsList({ name: "deals.fetch" }),
        {
          name: "deals.update",
          routes: ["PATCH /deals/{deal_id}"],
          args: shape({ deal_id: v.number().integer() }),
          returns: v.object({}).descriptor,
          input: noInput,
          ruled: unruled,
        },
      ])
    ).toStrictEqual([
      "deals.fetch: GET /deals is named deals.list.",
      "deals.update: Its route renames the vendor's path parameters: /deals/{id}.",
      "deals.update: args.deal_id isn't a field of the vendor's: keep the vendor's names and shapes.",
    ]);
  });

  it("is refused a part of its own before the action, beside the tool that takes the route's name", () => {
    expect(
      messages([dealsList(), dealsList({ name: "deals.open.list" })])
    ).toStrictEqual(["deals.open.list: GET /deals is named deals.list."]);
  });

  it("is named from its one write, read before or after it, on the spec's server", () => {
    const operation = spec.operations.find(
      ({ name }) => name === "deals.update"
    );
    const update = (routes: string[]): MirrorTool => ({
      name: "deals.update",
      routes,
      args: operation?.args.kind === "object" ? operation.args.fields : {},
      returns: operation?.returns ?? v.null().descriptor,
      input: noInput,
      ruled: unruled,
    });
    expect(
      messages([
        update(["GET /deals", "PATCH /deals/{id}"]),
        update(["PATCH /deals/{id}", "GET /deals"]),
        update(["GET /me", "PATCH /deals/{id}"]),
        update(["PATCH /deals/{id}", "GET elsewhere.example.test/deals"]),
        update(["GET /lookup", "PATCH /deals/{id}"]),
        update(["GET /files/{id}:download", "PATCH /deals/{id}"]),
        // An operation that makes no tool is still the vendor's to read,
        // found by its whole path, however long; and a route isn't taken
        // for one whose path is only alike where a message would cut it.
        update([`GET ${longReports}`, "PATCH /deals/{id}"]),
        update(["GET /x/{id}", "PATCH /deals/{id}"]),
      ])
    ).toStrictEqual([
      "deals.update: GET elsewhere.example.test/deals isn't on the spec's host api.example.test.",
      "deals.update: GET /lookup isn't an operation of the vendor's spec.",
      "deals.update: GET /files/{id}:download isn't an operation of the vendor's spec.",
      "deals.update: GET /x/{id} isn't an operation of the vendor's spec.",
    ]);
  });

  it("is refused a route the spec doesn't have, or one on another host", () => {
    expect(
      messages([
        dealsList({
          name: "deals.archived.list",
          routes: ["GET /deals/archived"],
        }),
        dealsList({ routes: ["GET /deals", "GET /persons"] }),
        dealsList({ routes: ["GET elsewhere.example.test/deals"] }),
      ])
    ).toStrictEqual([
      "deals.archived.list: GET /deals/archived isn't an operation of the vendor's spec.",
      "deals.list: GET /persons isn't an operation of the vendor's spec.",
      "deals.list: GET elsewhere.example.test/deals isn't on the spec's host api.example.test.",
    ]);
  });
});

const tool = (
  name: string,
  route: string,
  returns = v.object({ id: v.number() }).descriptor,
  args: Readonly<Record<string, ValueDescriptor>> = {}
): MirrorTool => ({
  name,
  routes: [route],
  args,
  returns,
  input: toolContractOf(args, returns, false).input,
  ruled: {
    ...unruled,
    // As a connector declares it, unless a test says otherwise (`declaring`).
    readOnly: ["GET", "HEAD"].includes(readRoute(route)?.method ?? "GET"),
    routes: [
      {
        method: readRoute(route)?.method ?? "GET",
        path: readRoute(route)?.path ?? "",
      },
    ],
  },
});

/** `each`, declaring whether it only reads, whatever its method. */
const declaring = (each: MirrorTool, readOnly: boolean): MirrorTool => ({
  ...each,
  ruled: { ...each.ruled, readOnly },
});

/**
 * The problems of a tool named `plain` and one named `name` on one
 * route, taking `args`, answering `returns`, each declaring `readOnly`
 * where a test says, else as its method does.
 */
const pair = (
  plain: string,
  name: string,
  route: string,
  {
    args = {},
    returns = v.object({ id: v.number() }).descriptor,
    readOnly,
  }: {
    args?: Readonly<Record<string, ValueDescriptor>>;
    returns?: ValueDescriptor;
    readOnly?: boolean;
  } = {}
) => {
  const declared = (each: MirrorTool) =>
    readOnly === undefined ? each : declaring(each, readOnly);
  return messages(
    [
      declared(tool(plain, route, returns, args)),
      declared(tool(name, route, returns, args)),
    ],
    false
  );
};

const writing = (name: string, routes: string[]): MirrorTool => ({
  ...tool(name, routes[0] ?? ""),
  routes,
});

describe("a tool with no spec to hold it to", () => {
  it("is named from its route", () => {
    const listed = page(v.object({ id: v.number() }));
    expect(
      messages(
        [
          tool("deals.list", "GET /deals", listed),
          tool("deals.get", "GET /deals/{id}"),
          tool("deals.create", "POST /deals"),
          tool("deals.update", "PUT /deals/{id}"),
          tool("deals.followers.list", "GET /deals/{id}/followers", listed),
          tool(
            "deals.products.updateManyDealProducts",
            "PUT /deals/{id}/products"
          ),
          tool("deals.search.searchDeals", "GET /deals/search"),
          tool("orders.list", "GET /orders.json", listed),
          tool("orders.get", "GET /orders/{id}.json"),
        ],
        false
      )
    ).toStrictEqual([]);
  });

  it("is refused any other name", () => {
    expect(
      messages(
        [
          tool("deals.fetch", "GET /deals/{id}"),
          tool("pipedrive.deals.get", "GET /deals/{id}"),
          tool("deals.list", "GET /deals/{id}"),
          tool("deals.list", "GET /deals"),
          tool("deals.products.update", "PUT /deals/{id}/products"),
          tool("deals.change", "PATCH /deals/{id}"),
          tool("deals.get", "GET /v1users/deals/{id}"),
          tool("orders.json.get", "GET /orders/{id}.json"),
          tool("orders.get", "GET /orders.json/{id}"),
          tool("orders.get", "GET /.json"),
          tool("orders.get", "GET /orders/..json"),
          tool("orders.get", "GET /orders/...json"),
          tool("orders.get", "GET /orders.JSON"),
          tool("orders.get", "GET /orders.json.json"),
          tool("orders.get", "GET /orders.xml"),
          {
            name: "deals.get",
            routes: [],
            args: {},
            returns: v.null().descriptor,
            input: noInput,
            ruled: unruled,
          },
        ],
        false
      )
    ).toStrictEqual([
      "deals.fetch: GET /deals/{id} is named deals.get.",
      "pipedrive.deals.get: GET /deals/{id} is named deals.get.",
      "deals.list: GET /deals/{id} is named deals.get.",
      "deals.list: A list answers page(item): { items, next }.",
      "deals.list: GET /deals is named deals.<the vendor's operation name>.",
      "deals.list: A list answers page(item): { items, next }.",
      "deals.products.update: PUT /deals/{id}/products is named deals.products.<the vendor's operation name>.",
      "deals.change: PATCH /deals/{id} is named deals.update.",
      "deals.get: GET /v1users/deals/{id} is named v1users.deals.get.",
      "orders.json.get: GET /orders/{id}.json is named orders.get.",
      "orders.get: The segment \"orders.json\" of /orders.json/{id} can't be part of a tool's name.",
      "orders.get: The segment \".json\" of /.json can't be part of a tool's name.",
      "orders.get: The segment \"..json\" of /orders/..json can't be part of a tool's name.",
      "orders.get: The segment \"...json\" of /orders/...json can't be part of a tool's name.",
      "orders.get: The segment \"orders.JSON\" of /orders.JSON can't be part of a tool's name.",
      "orders.get: The segment \"orders.json\" of /orders.json.json can't be part of a tool's name.",
      "orders.get: The segment \"orders.xml\" of /orders.xml can't be part of a tool's name.",
      "deals.get: It declares no route it is named from.",
    ]);
  });

  it("may, as a second tool on one route, put a part of its own before the action, beside the tool that takes the route's name", () => {
    const listed = page(v.object({ id: v.number() }));
    // Drive's own listing takes what the shared drive's does, less its drive.
    const searched = shape({
      q: v.string().optional(),
      orderBy: v.string().optional(),
      pageSize: v.number().integer().optional(),
      pageToken: v.string().optional(),
    });
    const plain = tool(
      "drive.files.list",
      "GET /drive/v3/files",
      listed,
      shape({ driveId: v.string(), q: v.string().optional() })
    );
    const second = (name: string, route = "GET /drive/v3/files") =>
      messages([plain, tool(name, route, listed, searched)], false);
    expect({
      own: second("drive.files.own.list"),
      // Alone on its route, it takes the route's name.
      alone: messages(
        [tool("drive.files.own.list", "GET /drive/v3/files", listed)],
        false
      ),
      // Beside a tool of another route, too.
      otherRoute: second("drive.files.own.list", "GET /drive/v2/files/all"),
      twoParts: second("drive.files.my.own.list"),
      after: second("drive.files.list.own"),
      standard: second("drive.files.get.list"),
      version: second("drive.files.v2.list"),
      otherAction: second("drive.files.own.get"),
    }).toStrictEqual({
      own: [],
      alone: [
        "drive.files.own.list: GET /drive/v3/files is named drive.files.list.",
      ],
      otherRoute: [
        "drive.files.own.list: GET /drive/v2/files/all is named drive.files.all.list.",
      ],
      twoParts: [
        "drive.files.my.own.list: GET /drive/v3/files is named drive.files.list.",
      ],
      after: [
        "drive.files.list.own: GET /drive/v3/files is named drive.files.list.",
      ],
      standard: [
        "drive.files.get.list: GET /drive/v3/files is named drive.files.list.",
      ],
      version: [
        "drive.files.v2.list: GET /drive/v3/files is named drive.files.list.",
      ],
      otherAction: [
        "drive.files.own.get: GET /drive/v3/files is named drive.files.list.",
      ],
    });
  });

  it("is refused, as a second tool on one route, a part by which the tool rules class it lower than the route's name", () => {
    const assigning = {
      args: shape({ assignTo: v.string() }),
      returns: page(v.object({ id: v.number() })),
    };
    expect({
      // A draft reaches nobody it names; events.create, with attendees,
      // reaches them.
      draft: pair("events.create", "events.draft.create", "POST /events", {
        args: shape({ attendees: v.array(v.string()) }),
      }),
      // A comment written by the change right after it is sent; a part
      // between them hides that.
      parted: pair(
        "comments.update",
        "comments.own.update",
        "PATCH /comments/{id}"
      ),
      // Grasp never changes who has access; a part pushes the change out
      // of the words that say so.
      never: pair("access.update", "access.own.update", "PATCH /access/{id}"),
      // A vendor's GET may change something, which its tool declares: the
      // rules then read it as a change, as they do a draft's, whatever its
      // method. Declared a read, the same pair is a read, and holds.
      declaredChange: pair(
        "tasks.list",
        "tasks.draft_create.list",
        "GET /tasks",
        {
          ...assigning,
          readOnly: false,
        }
      ),
      declaredRead: pair(
        "tasks.list",
        "tasks.draft_create.list",
        "GET /tasks",
        {
          ...assigning,
          readOnly: true,
        }
      ),
    }).toStrictEqual({
      draft: [
        "events.draft.create: POST /events is named events.create, and the tool rules class events.draft.create lower than that.",
      ],
      parted: [
        "comments.own.update: PATCH /comments/{id} is named comments.update, and the tool rules class comments.own.update lower than that.",
      ],
      never: [
        "access.own.update: PATCH /access/{id} is named access.update, and the tool rules class access.own.update lower than that.",
      ],
      declaredChange: [
        "tasks.draft_create.list: GET /tasks is named tasks.list, and the tool rules class tasks.draft_create.list lower than that.",
      ],
      declaredRead: [],
    });
  });

  it("is never named by a version in its path", () => {
    const listed = page(v.object({ id: v.number() }));
    expect(
      messages(
        [
          tool(
            "gmail.users.messages.list",
            "GET /gmail/v1/users/{mailbox}/messages",
            listed
          ),
          tool(
            "calendar.calendars.events.get",
            "GET /calendar/v3/calendars/{calendar}/events/{event}"
          ),
          tool("spreadsheets.get", "GET /v4/spreadsheets/{spreadsheet}"),
          tool("deals.get", "GET /v1.0/deals/{id}"),
          tool("deals.create", "POST /v2beta1/deals"),
          tool("views.get", "GET /views/{id}"),
          tool("vbeta.get", "GET /vbeta/{id}"),
          tool("v2alpha.get", "GET /v2alpha/{id}"),
          tool("drive.getContent", "GET /drive/v3/root:/{name}:/content"),
        ],
        false
      )
    ).toStrictEqual([]);
  });

  it("is named from its one write, read before it of any family on the connector's hosts", () => {
    expect(
      messages(
        [
          writing("deals.update", [
            "GET /me",
            "GET /pipelines/{pipeline}",
            "PATCH /deals/{id}",
          ]),
          writing("deals.update", ["PUT /deals/{id}", "PATCH /deals/{id}"]),
          writing("deals.get", ["GET /deals/{id}", "HEAD /deals"]),
        ],
        false
      )
    ).toStrictEqual([
      "deals.update: It declares 2 writes, and a tool sends one.",
      "deals.get: HEAD /deals isn't a GET, as a tool's other routes are.",
    ]);
  });

  it("takes the vendor's operation name only where the rule can't read its path", () => {
    expect(
      messages(
        [
          tool("drive.getContent", "GET /drive/root:/{name}:/content"),
          tool(
            "drives.root.search",
            "GET /drives/{drive}/root/search(q='{q}')"
          ),
          tool(
            "drives.items.workbook.tables.rows.itemAt.range.update",
            "PATCH /drives/{drive}/items/{workbook}/workbook/tables/{table}/rows/itemAt(index={index})/range"
          ),
          tool(
            "me.chats.messages.list",
            "GET /me/chats/19:{chat}/messages",
            page(v.object({ id: v.string() }))
          ),
          {
            ...tool("me.drive.root.content.upload", ""),
            routes: [
              "GET /me",
              "GET /me/drive/root:/{folder}/{name}",
              "GET /me/chats/19:{chat}",
              "PUT /me/drive/root:/{folder}/{name}:/content",
            ],
          },
          tool("deals.getDeal", "GET /deals/{id}"),
          tool("deals.get", "GET /2.0/deals/{id}"),
          tool("deals.update", "PATCH /{collection}/{id}"),
          tool("drive.get", "PATCH /drive/root:/{name}:"),
          tool("content", "GET /drive/root:/{name}:/content"),
          tool(
            "drives.list",
            "GET /drives/{drive}/root/search(q='{q}')",
            page(v.object({ id: v.string() }))
          ),
          tool("me.drive.get", "GET /me/drive/root:/{folder}/{name}"),
          tool("drive.children.list", "GET /drive/root:/{name}:/children"),
          tool(
            "me.chats.listMessages",
            "GET /me/chats/19:{chat}/messages",
            page(v.object({ id: v.string() }))
          ),
        ],
        false
      )
    ).toStrictEqual([
      "deals.getDeal: GET /deals/{id} is named deals.get.",
      "deals.get: The segment \"2.0\" of /2.0/deals/{id} can't be part of a tool's name.",
      "deals.update: /{collection}/{id} names no collection.",
      "drive.get: PATCH /drive/root:/{name}: is named drive.<the vendor's operation name>.",
      "content: GET /drive/root:/{name}:/content is named drive.<the vendor's operation name>.",
      "drives.list: GET /drives/{drive}/root/search(q='{q}') is named drives.<the vendor's operation name>.",
      "me.drive.get: GET /me/drive/root:/{folder}/{name} is named me.drive.<the vendor's operation name>.",
      "drive.children.list: A list answers page(item): { items, next }.",
      "me.chats.listMessages: GET /me/chats/19:{chat}/messages is named me.chats.messages.list.",
    ]);
  });

  it("is refused a path argument that may not be one segment", () => {
    const getting = (
      fields: Record<string, { descriptor: ValueDescriptor }>
    ): MirrorTool => ({
      ...tool("deals.get", "GET /deals/{id}"),
      args: shape(fields),
    });
    expect(
      messages(
        [
          getting({ id: v.string().segment() }),
          getting({ id: v.number().integer() }),
          getting({ id: v.enum(["open", "won"]) }),
          getting({ id: v.literal(7) }),
          getting({ id: v.string() }),
          getting({ id: v.string().min(1).max(64) }),
          getting({ id: v.string().segment().nullable() }),
          getting({ id: v.enum(["open", "a/.."]) }),
          getting({ id: v.json() }),
          {
            ...tool("deals.update", "PATCH /deals/{id}"),
            routes: ["PATCH /deals/{id}", "GET /deals/{deal}"],
            args: shape({ id: v.string().segment(), deal: v.string() }),
          },
        ],
        false
      )
    ).toStrictEqual([
      ...Array.from(
        { length: 5 },
        () =>
          "deals.get: args.id fills the path parameter {id}: declare it v.string().segment(), a number or fixed values."
      ),
      "deals.update: args.deal fills the path parameter {deal}: declare it v.string().segment(), a number or fixed values.",
    ]);
  });
});

describe("a tool named by the vendor's operation names, derived from its spec", () => {
  const names = new Map<string, string | null>([
    [
      "POST /gmail/v1/users/{userId}/messages/send",
      "gmail.users.messages.send",
    ],
    [
      "POST /gmail/v1/users/{userId}/messages/{id}/modify",
      "gmail.users.messages.modify",
    ],
    ["POST /users/{user}/sendMail", "users.user.sendMail"],
    [
      "POST /users/{user}/messages/{message}/createReply",
      "users.user.messages.message.createReply",
    ],
    ["POST /deals/{id}/merge", "merge"],
    ["POST /deals/{id}/followers", "addDealFollower"],
    ["POST /users/{user}/messages", "users.CreateMessages"],
    ["POST /calendar/v3/calendars/{calendar}/events", "calendar.events.insert"],
    ["GET /deals/{id}/summary", "deals.summary"],
    ["POST /send", "send"],
    ["GET /deals/{id}", null],
  ]);
  const tools = [
    tool(
      "gmail.users.messages.send",
      "POST /gmail/v1/users/{userId}/messages/send"
    ),
    tool(
      "gmail.users.messages.modify",
      "POST /gmail/v1/users/{userId}/messages/{id}/modify"
    ),
    tool("users.sendMail", "POST /users/{user}/sendMail"),
    tool(
      "users.messages.createReply",
      "POST /users/{user}/messages/{message}/createReply"
    ),
    tool("deals.merge", "POST /deals/{id}/merge"),
    tool("deals.followers.create", "POST /deals/{id}/followers"),
    tool("users.messages.create", "POST /users/{user}/messages"),
    tool(
      "calendar.calendars.events.create",
      "POST /calendar/v3/calendars/{calendar}/events"
    ),
    // Only a route with a standard action takes the vendor's literal.
    tool("deals.summary.summary", "GET /deals/{id}/summary"),
    tool("send.create", "POST /send"),
    tool("deals.get", "GET /deals/{id}"),
  ];
  /** The problems of `checked` with `given` names, those of their routes alone. */
  const named = (
    checked: MirrorTool[],
    given: ReadonlyMap<string, string | null> = names
  ) =>
    checkMirror(
      checked,
      undefined,
      new Map(
        [...given].filter(([route]) =>
          checked.some(({ routes }) => routes.includes(route))
        )
      )
    ).map(lineOf);

  it("takes a route's last literal as its action where the vendor names the operation by it, and else names it as without them", () => {
    expect(named(tools)).toStrictEqual([]);
  });

  it("refuses the name the route has without them", () => {
    expect(
      named([
        tool(
          "gmail.users.messages.send.create",
          "POST /gmail/v1/users/{userId}/messages/send"
        ),
        tool("users.sendMail.create", "POST /users/{user}/sendMail"),
        tool("deals.summary", "GET /deals/{id}/summary"),
        tool("deals.followers", "POST /deals/{id}/followers"),
      ])
    ).toStrictEqual([
      "gmail.users.messages.send.create: POST /gmail/v1/users/{userId}/messages/send is named gmail.users.messages.send.",
      "users.sendMail.create: POST /users/{user}/sendMail is named users.sendMail.",
      "deals.summary: GET /deals/{id}/summary is named deals.summary.<the vendor's operation name>.",
      "deals.followers: POST /deals/{id}/followers is named deals.followers.create.",
    ]);
  });

  it("refuses a second tool a part before an action the vendor names", () => {
    const send = "POST /gmail/v1/users/{userId}/messages/send";
    const reply = "POST /users/{user}/messages/{message}/createReply";
    expect(
      named([
        tool("gmail.users.messages.send", send),
        tool("gmail.users.messages.own.send", send),
        tool("users.messages.createReply", reply),
        tool("users.messages.own.createReply", reply),
      ])
    ).toStrictEqual([
      `gmail.users.messages.own.send: ${send} is named gmail.users.messages.send.`,
      `users.messages.own.createReply: ${reply} is named users.messages.createReply.`,
    ]);
  });

  it("keeps a create's name where the vendor's would class its tool lower", () => {
    const creates = new Map([
      ["POST /chats/{id}/topics", "chat.chats.topics"],
      ["POST /conversations/{id}/snapshot", "conversations.snapshot"],
      ["POST /chats/{id}/messages/search", "chats.messages.search"],
      // Its path posts to what people said: it reaches others by that,
      // whatever it is named.
      ["POST /channels/{id}/messages", "chat.channels.messages"],
      ["POST /deals/search", "deals.search"],
    ]);
    const search = tool("deals.search", "POST /deals/search");
    expect({
      plain: named(
        [
          tool("chats.topics.create", "POST /chats/{id}/topics"),
          tool(
            "conversations.snapshot.create",
            "POST /conversations/{id}/snapshot"
          ),
          tool(
            "chats.messages.search.create",
            "POST /chats/{id}/messages/search"
          ),
          tool("channels.messages.create", "POST /channels/{id}/messages"),
        ],
        creates
      ),
      vendors: named(
        [
          tool("chats.topics", "POST /chats/{id}/topics"),
          tool("conversations.snapshot", "POST /conversations/{id}/snapshot"),
          tool("chats.messages.search", "POST /chats/{id}/messages/search"),
          tool("channels.messages", "POST /channels/{id}/messages"),
        ],
        creates
      ),
      // What it declares is what the rules read, never its method: sent as
      // a POST, a change takes the vendor's name, and a read named so would
      // be classed lower than its create.
      declaredChange: named([search], creates),
      declaredRead: named([declaring(search, true)], creates),
    }).toStrictEqual({
      plain: [
        "channels.messages.create: POST /channels/{id}/messages is named channels.messages.",
      ],
      vendors: [
        "chats.topics: POST /chats/{id}/topics is named chats.topics.create.",
        "conversations.snapshot: POST /conversations/{id}/snapshot is named conversations.snapshot.create.",
        "chats.messages.search: POST /chats/{id}/messages/search is named chats.messages.search.create.",
      ],
      declaredChange: [],
      declaredRead: [
        "deals.search: POST /deals/search is named deals.search.create.",
      ],
    });
  });

  it("takes the literal where only a mail tool's declared mailbox keeps the class, as the rules read it", () => {
    const route = "POST /users/{user}/messages/{message}/label";
    const move = new Map([[route, "users.user.messages.message.label"]]);
    const sorting = (name: string): MirrorTool => {
      const each = tool(name, route);
      return {
        ...each,
        ruled: { ...each.ruled, mail: { mailbox: "user", sortsOnly: true } },
      };
    };
    expect({
      sorting: named([sorting("users.messages.label")], move),
      undeclared: named([tool("users.messages.label.create", route)], move),
    }).toStrictEqual({ sorting: [], undeclared: [] });
  });

  it("never takes a literal a tool Grasp never runs is named with as its plain name", () => {
    const route = "POST /x/{id}/revo";
    const revo = new Map([[route, "x.revo"]]);
    expect({
      plain: named([tool("x.revo.create", route)], revo),
      vendors: named([tool("x.revo", route)], revo),
    }).toStrictEqual({
      plain: [],
      vendors: ["x.revo: POST /x/{id}/revo is named x.revo.create."],
    });
  });

  it("never takes a standard action's name, or one an App can't list", () => {
    const literals = new Map([
      ["POST /deals/{id}/get", "deals.get"],
      ["POST /deals/{id}/update", "deals.update"],
      ["POST /deals/{id}/then", "deals.then"],
    ]);
    expect(
      named(
        [
          tool("deals.get", "POST /deals/{id}/get"),
          tool("deals.update", "POST /deals/{id}/update"),
          tool("deals.then", "POST /deals/{id}/then"),
        ],
        literals
      )
    ).toStrictEqual([
      "deals.get: POST /deals/{id}/get is named deals.get.create.",
      "deals.update: POST /deals/{id}/update is named deals.update.create.",
      "deals.then: POST /deals/{id}/then is named deals.then.create.",
    ]);
  });

  it("refuses names that don't say what a tool's route is named, or say it of a route no tool has", () => {
    const fewer = new Map(names);
    fewer.delete("POST /users/{user}/sendMail");
    expect({
      missing: checkMirror(tools, undefined, fewer),
      unused: checkMirror(tools.slice(1), undefined, names),
    }).toStrictEqual({
      missing: [
        {
          tool: "users.sendMail",
          message:
            "The vendor's operation names don't say what POST /users/{user}/sendMail is named: derive them again from the vendor's spec.",
        },
      ],
      unused: [
        {
          route: "POST /gmail/v1/users/{userId}/messages/send",
          message:
            "No tool is named from it, but the vendor's operation names say what it is named: derive them again from the vendor's spec.",
        },
      ],
    });
  });
});

describe("a tool held to its vendor's spec, narrowed", () => {
  it("keeps the name the generator gave it whatever arguments it drops, which no argument decides", async () => {
    const chat = await readSpec(
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Chat", version: "1" },
        servers: [{ url: "https://api.example.test/api" }],
        paths: {
          "/channels/{id}/messages": {
            post: {
              operationId: "chat.channels.messages",
              parameters: [
                {
                  name: "id",
                  in: "path",
                  required: true,
                  schema: { type: "integer" },
                },
              ],
              requestBody: {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        text: { type: "string" },
                        user: { type: "string" },
                      },
                    },
                  },
                },
              },
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: { type: "object", properties: {} },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      "https://developers.example.test/chat.json"
    );
    const [operation] = chat.operations;
    const { user: _dropped, ...narrowed } =
      operation?.args.kind === "object" ? operation.args.fields : {};
    const narrowedTo = (name: string): MirrorTool => ({
      name,
      routes: ["POST /channels/{id}/messages"],
      args: narrowed,
      returns: operation?.returns ?? v.null().descriptor,
      input: noInput,
      ruled: {
        readOnly: false,
        routes: [{ method: "POST", path: "/api/channels/{id}/messages" }],
      },
    });
    expect({
      generated: operation?.name,
      plain: checkMirror([narrowedTo("channels.messages.create")], chat).map(
        lineOf
      ),
      vendors: checkMirror([narrowedTo("channels.messages")], chat).map(lineOf),
    }).toStrictEqual({
      // Its path posts to what people said, so the vendor's name classes
      // it no lower, with its user or without.
      generated: "channels.messages",
      plain: [
        "channels.messages.create: POST /channels/{id}/messages is named channels.messages.",
      ],
      vendors: [],
    });
  });
});
