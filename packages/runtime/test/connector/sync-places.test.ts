import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  auth,
  defineConnector,
  eventErrorCodes,
  placesMethod,
  sync,
  tool,
  ToolError,
  v,
} from "../../src/connector/connector.ts";
import type {
  Connector,
  ConnectorEvent,
  PlaceListing,
  ListedPlaces,
  PlaceChoices,
} from "../../src/connector/connector.ts";
import {
  connectorManifestSchema,
  placesManifestSchema,
} from "../../src/connector/manifest.ts";
import { mcpRequest, throughEgress } from "./mcp-request.ts";

// How a declared sync says where its places come from: listed by the sync
// itself from the connection's own account (`places`), or offered to an
// admin to pick on a shared connection (`choices`), each place then read
// as a source of its own. The ways it can go wrong first: a listing that
// reads inside a place (a route that could match a request of its
// action's or the sync's own, through a parameter nothing would bind),
// writes or delivers; a place that steps out of a
// path segment, names the whole account, or that the sync's own `place`
// doesn't take; a listing that never ends; a planted name shown as
// something else; a search result mistaken for proof of membership; and
// a manifest that says any of it, however it was made.

const host = "api.shelves.test";

/**
 * A fake of the vendor: its shelves, two a page, each page after the
 * shelf the last one ended on; and a shelf's items, which a listing must
 * never reach.
 */
const vendor: {
  shelves: unknown[];
  asked: string[];
  next: Response | undefined;
} = { shelves: [], asked: [], next: undefined };

const perPage = 2;

const vendorAnswer = (url: URL): Response => {
  if (url.pathname === "/shelves") {
    const after = Number(url.searchParams.get("after") ?? "0");
    return Response.json({
      shelves: vendor.shelves.slice(after, after + perPage),
      next:
        after + perPage < vendor.shelves.length
          ? String(after + perPage)
          : null,
    });
  }
  return Response.json({ items: [] });
};

/** Puts the vendor's fake behind `fetch` for each test, and empties it after. */
const withVendor = () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      vendor.asked.push(`${request.method} ${request.url}`);
      const { next } = vendor;
      vendor.next = undefined;
      return await Promise.resolve(next ?? vendorAnswer(new URL(request.url)));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vendor.shelves = [];
    vendor.asked.length = 0;
    vendor.next = undefined;
  });
};

const Item = v.object({ id: v.string(), name: v.string() });

const ShelvesPage = v.object({
  shelves: v.array(
    v.object({ id: v.string(), name: v.string(), aisle: v.string().nullable() })
  ),
  next: v.string().nullable(),
});

/** A shelf's items: a read held to one shelf, as a permission can be. */
const shelfItems = tool({
  description: "Lists a shelf's items",
  readOnly: true,
  reach: "company",
  resource: "shelf",
  routes: ["GET /shelves/{shelf}/items"],
  args: { shelf: v.string() },
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ api }, { shelf }) =>
    await api.get("/shelves/{shelf}/items", {
      path: { shelf },
      returns: v.object({ items: v.array(Item) }),
    }),
});

/** Every item there is: a read held to nothing. */
const allItems = tool({
  description: "Lists every item",
  readOnly: true,
  reach: "company",
  routes: ["GET /items"],
  args: {},
  returns: v.object({ items: v.array(Item) }),
  handler: async ({ api }, _args) =>
    await api.get("/items", { returns: v.object({ items: v.array(Item) }) }),
});

/** A shelves connector with `events`. */
const shelves = (events: Readonly<Record<string, ConnectorEvent>>) =>
  defineConnector({
    name: "shelves",
    title: "Shelves",
    hosts: [host],
    auth: auth.apiKey({
      header: "x-api-token",
      account: { url: `https://${host}/me`, id: "/id" },
    }),
    tools: { "items.list": shelfItems, "items.all": allItems },
    events,
  });

/** One read of the vendor's shelves, from `cursor`. */
const shelvesFrom = async (
  api: Parameters<PlaceListing<ListedPlaces>["list"]>[1],
  cursor: string | null
) =>
  await api.get("/shelves", {
    query: { after: cursor ?? undefined },
    returns: ShelvesPage,
  });

/** The shelves the connection's own account has, each a source of its own. */
const listedShelves: PlaceListing<ListedPlaces> = {
  routes: ["GET /shelves"],
  list: async ({ cursor }, api) => {
    const page = await shelvesFrom(api, cursor);
    return { places: page.shelves.map(({ id }) => id), cursor: page.next };
  },
};

/** The shelves an admin may pick, with their names. */
const pickableShelves: PlaceListing<PlaceChoices> = {
  routes: ["GET /shelves"],
  list: async ({ cursor }, api) => {
    const page = await shelvesFrom(api, cursor);
    return {
      choices: page.shelves.map(({ id, name, aisle }) => ({
        place: id,
        title: name,
        within: aisle,
      })),
      cursor: page.next,
    };
  },
};

/** A sync of a shelf's items, its places as `listing` says. */
const shelfSync = (
  listing: Pick<Parameters<typeof sync>[0], "places" | "choices" | "routes">
) =>
  sync({
    description: "A shelf's items",
    action: "items.list",
    place: v.string().segment(),
    record: Item,
    handler: async () =>
      await Promise.resolve({
        records: [],
        checkpoint: "done",
        hasMore: false,
      }),
    ...listing,
  });

const listedStore = shelves({ items: shelfSync({ places: listedShelves }) });
const pickedStore = shelves({ items: shelfSync({ choices: pickableShelves }) });

const message = z.object({
  result: z.record(z.string(), z.unknown()).optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
      data: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

/** The JSON-RPC answer of `connector` to one read of `name`'s places from `cursor`. */
const placesOf = async (
  connector: Connector,
  cursor: unknown = null,
  name = "items"
) => {
  const response = await connector.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: placesMethod,
        params: { name, cursor },
      }),
    })
  );
  return message.parse(await response.json());
};

const shelf = (
  id: string,
  name = `Shelf ${id}`,
  aisle: string | null = null
) => ({
  id,
  name,
  aisle,
});

/** What a listing refused as not what its sync declares answers. */
const notDeclared = {
  code: -32_603,
  message: "The connector's poll answer isn't what its sync declares",
};

describe("a sync's places", () => {
  withVendor();

  it("lists only the places of the current egress", async () => {
    const answer = await throughEgress(
      listedStore,
      mcpRequest(placesMethod, { name: "items" }),
      Response.json({ shelves: [shelf("front")], next: null })
    );
    expect(answer).toMatchObject({
      sent: [`GET https://${host}/shelves`],
      message: { result: { places: ["front"], cursor: null } },
    });
    expect(vendor.asked).toStrictEqual([]);
  });

  it("lists the places of a sync's own account, a read at a time, through its listing's routes alone", async () => {
    vendor.shelves = [shelf("front"), shelf("back"), shelf("side")];
    const first = await placesOf(listedStore);
    const second = await placesOf(listedStore, first.result?.cursor);
    expect({ first, second, asked: vendor.asked }).toStrictEqual({
      first: { result: { places: ["front", "back"], cursor: "2" } },
      second: { result: { places: ["side"], cursor: null } },
      asked: [
        `GET https://${host}/shelves`,
        `GET https://${host}/shelves?after=2`,
      ],
    });
  });

  it("offers places to pick with their names, each on one line with nothing that could make it show as another", async () => {
    vendor.shelves = [
      shelf("front", "Front\nshelf", "Aisle‮ 1"),
      shelf("back", "  Back  "),
    ];
    await expect(placesOf(pickedStore)).resolves.toStrictEqual({
      result: {
        choices: [
          { place: "front", title: "Front shelf", within: "Aisle 1" },
          { place: "back", title: "Back", within: null },
        ],
        cursor: null,
      },
    });
  });

  it("refuses a listing whole that names one place that isn't one, or that never gets anywhere", async () => {
    const answers = async (listed: unknown[]) => {
      vendor.shelves = listed;
      return await placesOf(listedStore);
    };
    // Each a place that steps out of a path segment, names the whole
    // account, or that the sync's own place (a segment) doesn't take.
    const refused: unknown[] = [];
    for (const place of [
      "../admin",
      "a/b",
      "own",
      "..",
      "a%2Fb",
      "a?b",
      "",
      "x".repeat(257),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one vendor's answer at a time
      const { error } = await answers([shelf("front"), shelf(place)]);
      refused.push(error);
    }
    // A listing whose next read starts where this one did.
    vendor.next = Response.json({ shelves: [shelf("front")], next: "2" });
    const { error: stuck } = await placesOf(listedStore, "2");
    // And a cursor that is a link rather than a position.
    vendor.next = Response.json({
      shelves: [],
      next: "https://elsewhere.test/shelves",
    });
    const { error: linked } = await placesOf(listedStore);
    expect({ refused, stuck, linked }).toStrictEqual({
      refused: refused.map(() => notDeclared),
      stuck: notDeclared,
      linked: notDeclared,
    });
  });

  it("refuses a cursor that isn't a listing's, sending nothing", async () => {
    const { error } = await placesOf(listedStore, "../shelves?all");
    expect({ code: error?.code, asked: vendor.asked }).toStrictEqual({
      code: -32_602,
      asked: [],
    });
  });

  it("reads only through its listing's own routes, never its action's", async () => {
    const reaching = shelves({
      items: shelfSync({
        places: {
          routes: ["GET /shelves"],
          list: async (_request, api) => {
            await api.get("/shelves/{shelf}/items", {
              path: { shelf: "back" },
            });
            return { places: [], cursor: null };
          },
        },
      }),
    });
    const { error } = await placesOf(reaching);
    expect({ code: error?.code, asked: vendor.asked }).toStrictEqual({
      code: -32_603,
      asked: [],
    });
  });

  it("reads through a route that names a parameter, which takes any one segment", async () => {
    vendor.shelves = [shelf("front")];
    const detailed = shelves({
      items: shelfSync({
        places: {
          routes: ["GET /shelves", "GET /shelves/{shelf}"],
          list: async ({ cursor }, api) => {
            const page = await shelvesFrom(api, cursor);
            const places = page.shelves.map(({ id }) => id);
            for (const id of places) {
              // oxlint-disable-next-line no-await-in-loop -- one shelf after another
              await api.get("/shelves/{shelf}", { path: { shelf: id } });
            }
            return { places, cursor: page.next };
          },
        },
      }),
    });
    const listed = await placesOf(detailed);
    expect({ listed, asked: vendor.asked }).toStrictEqual({
      listed: { result: { places: ["front"], cursor: null } },
      asked: [
        `GET https://${host}/shelves`,
        `GET https://${host}/shelves/front`,
      ],
    });
  });

  it("hands each read its room: a deadline 15 seconds on, and the requests one call may send", async () => {
    const handed: unknown[] = [];
    const recording = shelves({
      items: shelfSync({
        places: {
          routes: ["GET /shelves"],
          list: async (request) => {
            handed.push(request);
            return await Promise.resolve({ places: [], cursor: null });
          },
        },
      }),
    });
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    try {
      await placesOf(recording, "2");
    } finally {
      vi.useRealTimers();
    }
    expect(handed).toStrictEqual([
      { cursor: "2", deadline: 1_015_000, requests: 50 },
    ]);
  });

  it("passes the vendor's rate limit on, and restart only where a listing can start over", async () => {
    vendor.next = new Response(null, {
      status: 429,
      headers: { "retry-after": "120" },
    });
    const { error: throttled } = await placesOf(listedStore);
    const restarting = shelves({
      items: shelfSync({
        places: {
          routes: ["GET /shelves"],
          list: async () => {
            await Promise.resolve();
            throw new ToolError("The vendor no longer knows the position", {
              code: "restart",
            });
          },
        },
      }),
    });
    const { error: fromCursor } = await placesOf(restarting, "4");
    const { error: fromStart } = await placesOf(restarting);
    expect({
      throttled: throttled?.code,
      fromCursor: fromCursor?.data?.code,
      fromStart: fromStart?.data?.code,
    }).toStrictEqual({
      throttled: eventErrorCodes.resourceExhausted,
      fromCursor: "restart",
      fromStart: "failed",
    });
  });

  it("are no event's or place-less sync's: asked of one, refused", async () => {
    const plain = shelves({
      items: sync({
        description: "Every item",
        action: "items.all",
        record: Item,
        handler: async () =>
          await Promise.resolve({
            records: [],
            checkpoint: "done",
            hasMore: false,
          }),
      }),
    });
    await expect(placesOf(plain)).resolves.toMatchObject({
      error: { code: eventErrorCodes.notFound },
    });
    await expect(placesOf(listedStore, null, "shelves")).resolves.toMatchObject(
      { error: { code: eventErrorCodes.notFound } }
    );
  });
});

/** Why defining what `build` defines throws, or "built". */
const refusalOf = (build: () => unknown): string => {
  try {
    build();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "built";
};

/** The shelves' own listing, through `routes` instead. */
const listing = (
  routes: PlaceListing<ListedPlaces>["routes"]
): PlaceListing<ListedPlaces> => ({ ...listedShelves, routes });

/** A listing's manifest of one route, as a manifest declares it. */
const listedOn = (path: string, method = "GET", on = host) => ({
  kind: "listed",
  routes: [{ method, host: on, path }],
});

describe("a sync's places, as declared", () => {
  it("go into the manifest connect decides by: how they are found, and the listing's routes", () => {
    const memberships = shelves({
      items: shelfSync({ choices: { ...pickableShelves, membership: true } }),
    });
    expect({
      listed: listedStore.manifest.events?.items?.places,
      picked: pickedStore.manifest.events?.items?.places,
      memberships: memberships.manifest.events?.items?.places,
    }).toStrictEqual({
      listed: {
        kind: "listed",
        routes: [{ method: "GET", host, path: "/shelves" }],
      },
      picked: {
        kind: "picked",
        routes: [{ method: "GET", host, path: "/shelves" }],
      },
      memberships: {
        kind: "picked",
        membership: true,
        routes: [{ method: "GET", host, path: "/shelves" }],
      },
    });
  });

  it("accepts only literal true for membership and only on choices", () => {
    const listed = { ...listedShelves, membership: true };
    expect(() => shelves({ items: shelfSync({ places: listed }) })).toThrow(
      "only choices can declare membership"
    );
    const picked = pickedStore.manifest.events?.items?.places;
    for (const membership of [false, null, 1, "true"]) {
      expect(
        placesManifestSchema.safeParse({ ...picked, membership }).success
      ).toBeFalsy();
    }
    expect(
      placesManifestSchema.safeParse({
        ...listedOn("/shelves"),
        membership: true,
      }).success
    ).toBeFalsy();
  });

  it("are refused where they'd reach a request the sync reads a place with, write or deliver, or where a sync has no place or says both", () => {
    expect({
      both: refusalOf(() =>
        shelves({
          items: shelfSync({ places: listedShelves, choices: pickableShelves }),
        })
      ),
      placeless: refusalOf(() =>
        shelves({
          items: sync({
            description: "Every item",
            action: "items.all",
            record: Item,
            places: listedShelves,
            handler: async () =>
              await Promise.resolve({
                records: [],
                checkpoint: "done",
                hasMore: false,
              }),
          }),
        })
      ),
      actionRoute: refusalOf(() =>
        shelves({
          items: shelfSync({ places: listing(["GET /shelves/{shelf}/items"]) }),
        })
      ),
      oneOfThem: refusalOf(() =>
        shelves({
          items: shelfSync({ places: listing(["GET /shelves/back/items"]) }),
        })
      ),
      ownRoute: refusalOf(() =>
        shelves({
          items: shelfSync({
            routes: ["GET /shelves/{shelf}/changes"],
            places: listing(["GET /shelves/{id}/changes"]),
          }),
        })
      ),
      anyCase: refusalOf(() =>
        shelves({
          items: shelfSync({ places: listing(["GET /Shelves/{shelf}/ITEMS"]) }),
        })
      ),
      headOfIt: refusalOf(() =>
        shelves({
          items: shelfSync({
            places: listing(["HEAD /shelves/{shelf}/items"]),
          }),
        })
      ),
      oneSegment: refusalOf(() =>
        shelves({
          items: shelfSync({
            places: listing(["GET /shelves", "GET /shelves/{shelf}"]),
          }),
        })
      ),
      delivering: refusalOf(() =>
        shelves({
          items: shelfSync({ places: listing(["GET /chat.postMessage"]) }),
        })
      ),
      none: refusalOf(() =>
        shelves({ items: shelfSync({ places: listing([]) }) })
      ),
    }).toStrictEqual({
      both: "items: a sync lists its own places or places to pick, not both",
      placeless:
        "items: a sync lists places only where it takes one, as its place",
      actionRoute:
        "items: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as GET /shelves/{shelf}/items reaches GET /shelves/{shelf}/items",
      oneOfThem:
        "items: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as GET /shelves/back/items reaches GET /shelves/{shelf}/items",
      ownRoute:
        "items: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as GET /shelves/{id}/changes reaches GET /shelves/{shelf}/changes",
      anyCase:
        "items: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as GET /Shelves/{shelf}/ITEMS reaches GET /shelves/{shelf}/items",
      headOfIt:
        "items: a listing of places stays off what the sync reads with, so none of its routes may reach a request the sync or its action declares, as HEAD /shelves/{shelf}/items reaches GET /shelves/{shelf}/items",
      oneSegment: "built",
      delivering:
        "items: a sync runs on its own, so its listing's routes may not deliver to people, as GET /chat.postMessage does",
      none: "items: a listing of places reads through its routes",
    });
  });

  it("are refused in a manifest that says them past what a listing may, however it was made", () => {
    const items = listedStore.manifest.events?.items;
    const refusalsOf = (manifest: Record<string, unknown>) =>
      connectorManifestSchema
        .safeParse({ ...listedStore.manifest, ...manifest })
        .error?.issues.map(({ message: text }) => text) ?? [];
    const withPlaces = (places: Record<string, unknown>, name = "items") => ({
      events: { [name]: { ...items, places } },
    });
    const overlap =
      "A listing of places stays off what its sync reads with: none of its routes may reach a request its read action or the sync itself declares";
    /** A listing of the action's own path on `listedHost`, one of the hosts. */
    const onHost = (listedHost: string) => ({
      hosts: [host, listedHost],
      ...withPlaces(listedOn("/shelves/{shelf}/items", "GET", listedHost)),
    });
    const cases: [Record<string, unknown>, string][] = [
      // A template that can be filled with the action's host is that host.
      [onHost("{tenant}.shelves.test"), overlap],
      [onHost("{site}"), overlap],
      [withPlaces(listedOn("/SHELVES/{shelf}/Items")), overlap],
      [withPlaces(listedOn("/shelves/{shelf}/items", "HEAD")), overlap],
      [
        withPlaces(listedOn("/shelves/{shelf}/items")),
        "A listing of places stays off what its sync reads with: none of its routes may reach a request its read action or the sync itself declares",
      ],
      [
        {
          events: {
            items: {
              ...items,
              routes: [
                { method: "GET", host, path: "/shelves/{shelf}/changes" },
              ],
              places: listedOn("/shelves/{id}/changes"),
            },
          },
        },
        "A listing of places stays off what its sync reads with: none of its routes may reach a request its read action or the sync itself declares",
      ],
      [
        withPlaces(listedOn("/shelves", "POST")),
        "A listing of places only reads: its routes are GETs and HEADs, following no redirect",
      ],
      [
        withPlaces(listedOn("/chat.postMessage")),
        "A sync runs on its own, so its listing's routes may not deliver to people",
      ],
      [
        withPlaces(listedOn("/shelves", "GET", "elsewhere.test")),
        "Every route's host must be one of the connector's hosts",
      ],
      [
        withPlaces(listedOn("/shelves"), "shelf.items"),
        "A sync that lists places is named in lowercase letters, digits and dashes",
      ],
      [
        {
          events: {
            items: { ...items, sync: undefined, routes: undefined },
          },
        },
        "Only a sync lists places",
      ],
      [
        {
          events: {
            items: {
              ...items,
              action: "items.all",
              input: [],
              contract: {
                ...items?.contract,
                input: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
              },
            },
          },
        },
        "A sync lists places only where it takes one, its read action's resource",
      ],
    ];
    expect(
      cases.map(([change, refusal]) => refusalsOf(change).includes(refusal))
    ).toStrictEqual(cases.map(() => true));
    expect({
      unchanged: refusalsOf({}),
      oneSegment: refusalsOf(withPlaces(listedOn("/shelves/{shelf}"))),
      // A template no fill of which is the action's host.
      elsewhere: refusalsOf(onHost("{tenant}.other.test")).includes(overlap),
    }).toStrictEqual({ unchanged: [], oneSegment: [], elsewhere: false });
  });
});
