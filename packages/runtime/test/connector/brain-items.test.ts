import { syncItemLimits } from "@grasp-os/shared/sync-limits";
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
  brainItem,
  contentBytes,
  defineConnector,
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  fileContentBytes,
  maxEventDataBytes,
  syncContentMethod,
  syncContentResultSchemaOf,
  syncModeMetaKey,
  syncPageLimits,
  syncPollResultSchemaOf,
  sync,
  toBase64,
  tool,
  v,
} from "../../src/connector/connector.ts";
import type {
  BrainContent,
  Connector,
  ContentDeclaration,
  ConnectorEvent,
  OwnReader,
} from "../../src/connector/connector.ts";
import { maxReadBytes } from "../../src/connector/content.ts";
import { connectorManifestSchema } from "../../src/connector/manifest.ts";
import { mcpRequest, throughEgress } from "./mcp-request.ts";

// A sync of the Brain's items (brain-item.ts, event.ts): records whose
// readers say who may open each, and the content the Brain reads by ID.
// The ways it can go wrong first: a connector made from a URL that
// carries Brain items; one that can't say how its own account is named
// among their readers; readers it makes up, or that don't fit the four
// shapes, which must leave the item with fewer readers, never more; an
// item too large to keep its readers; content read for IDs nobody asked
// for, past its routes, or past a page's bounds.

const host = "api.folders.test";

/** What the vendor answers each request, by its path; 404 for any other. */
let answers = new Map<string, unknown>();

/** Each request the vendor was sent, in order. */
let asked: string[] = [];

/** Puts the vendor's fake behind `fetch` for each test, and empties it after. */
const withVendor = () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      asked.push(`${request.method} ${url.pathname}`);
      const answer = answers.get(url.pathname);
      return await Promise.resolve(
        answer === undefined
          ? Response.json({ error: "No such route" }, { status: 404 })
          : Response.json(answer)
      );
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    answers = new Map();
    asked = [];
  });
};

/** A folder's documents: a read held to one folder, as a permission can be. */
const folderDocs = tool({
  description: "Lists a folder's documents",
  readOnly: true,
  reach: "company",
  resource: "folder",
  routes: ["GET /folders/{folder}/docs"],
  args: { folder: v.string() },
  returns: v.object({ ids: v.array(v.string()) }),
  handler: async ({ api }, { folder }) =>
    await api.get("/folders/{folder}/docs", {
      path: { folder },
      returns: v.object({ ids: v.array(v.string()) }),
    }),
});

/** What the sync's read answers as its records, whatever they are. */
let listed: { records: unknown[]; deleted: string[] } = {
  records: [],
  deleted: [],
};

/** A document's text, as the vendor answers it. */
const Text = v.object({ text: v.string() });

/** The content declaration of the folders' sync: text by item, in its folder. */
const textContent: ContentDeclaration<ReturnType<typeof v.string>> = {
  routes: [
    "GET /folders/{folder}/docs/{item}/text",
    "GET /docs/{item}/download",
  ],
  redirects: { "GET /docs/{item}/download": ["*.storage.folders.test"] },
  read: async ({ ids, args: { place } }, api) =>
    await Promise.all(
      ids.map(async (id): Promise<BrainContent> => {
        const { text } = await api.get("/folders/{folder}/docs/{item}/text", {
          path: { folder: place, item: id },
          returns: Text,
        });
        return { id, content: { type: "text", text } };
      })
    ),
};

/** A sync of a folder's Brain items, with `content` as given (none for null). */
const docsSync = (
  content: ContentDeclaration<ReturnType<typeof v.string>> | null = textContent
) =>
  sync({
    description: "A folder's documents",
    action: "docs.list",
    place: v.string(),
    record: brainItem,
    confirmEmpty: true,
    ...(content === null ? {} : { content }),
    handler: async () =>
      await Promise.resolve({
        // SAFETY: what a connector's code might answer, whatever its types say.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        records: listed.records as never[],
        deleted: listed.deleted,
        checkpoint: "c",
        hasMore: false,
      }),
  });

/** A folders connector signing in with a key, naming its own account by `ownReader` (not at all for null). */
const folders = (
  events: Readonly<Record<string, ConnectorEvent>>,
  ownReader: OwnReader | null = "subject"
) =>
  defineConnector({
    id: "folders",
    name: "Folders",
    hosts: [host],
    auth: auth.apiKey({
      header: "x-api-token",
      account: { url: `https://${host}/me`, id: "/id", email: "/email" },
      ...(ownReader === null ? {} : { ownReader }),
    }),
    tools: { "docs.list": folderDocs },
    events,
  });

const store = folders({ docs: docsSync() });

const message = z.object({
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** The JSON-RPC answer of `connector` to `method` with `params`. */
const rpc = async (
  connector: Connector,
  method: string,
  params: Record<string, unknown>
) => {
  const response = await connector.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return message.parse(await response.json());
};

/** The listing's page of the folder `front`, as connect takes it, the sync answering `records`. */
const pageOf = async (records: unknown[], deleted: string[] = []) => {
  listed = { records, deleted };
  const { result, error } = await rpc(store, "events/poll", {
    name: "docs",
    arguments: { folder: "front" },
    cursor: null,
    _meta: { [syncModeMetaKey]: "listing" },
  });
  expect(error).toBeUndefined();
  return syncPollResultSchemaOf({
    mode: "listing",
    cursor: null,
    record: store.manifest.events?.docs?.record,
  }).parse(result);
};

/** A Brain item that fits, with `changes`. */
const item = (id: string, changes: Record<string, unknown> = {}) => ({
  id,
  kind: "file",
  version: "v1",
  changedAt: "2026-12-07T09:00:00Z",
  title: `Doc ${id}`,
  readers: [{ kind: "account", id: "ada@acme.test" }],
  changedBy: null,
  partOf: null,
  ...changes,
});

/** A store whose content declares `routes` and `redirects`, whatever its types say. */
const withRoutes = (routes: string[], redirects = {}) =>
  folders({
    docs: docsSync({
      // SAFETY: routes a connector's code might declare, whatever its types say.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      routes: routes as `GET ${string}`[],
      redirects,
      read: async () => await Promise.resolve([]),
    }),
  });

/** A store whose content splits its item IDs by `itemId`, sending `routes`. */
const withShapes = (
  itemId: readonly string[],
  routes: readonly `GET ${string}`[] = [
    "GET /folders/{folder}/docs/{doc}/attachments/{attachment}",
  ],
  free?: string
) =>
  folders({
    docs: docsSync({
      routes,
      itemId,
      ...(free === undefined ? {} : { free }),
      read: async () => await Promise.resolve([]),
    }),
  });

/** A message's shapes and its part's routes: looked up through it, downloaded by `{download}`. */
const partShapes = ["{doc}", "{doc}:{part}"];
const partRoutes = [
  "GET /docs/{doc}/parts/{part}",
  "GET /docs/{doc}/downloads/{download}",
] as const;

describe("a sync of Brain items' definition", () => {
  withVendor();

  it("says in its manifest that it carries Brain items, and the routes its content may send, redirects and all", () => {
    expect(store.manifest.events?.docs).toMatchObject({
      sync: true,
      record: "brainItem",
      confirmEmpty: true,
      content: {
        routes: [
          { method: "GET", host, path: "/folders/{folder}/docs/{item}/text" },
          {
            method: "GET",
            host,
            path: "/docs/{item}/download",
            redirects: ["*.storage.folders.test"],
          },
        ],
      },
    });
    expect(store.manifest.signIn).toMatchObject({ ownReader: "subject" });
  });

  it("rejects empty-listing confirmation for ordinary records", () => {
    const Doc = v.object({ id: v.string() });
    expect(() =>
      folders({
        docs: sync({
          description: "Ordinary records",
          action: "docs.list",
          place: v.string(),
          record: Doc,
          confirmEmpty: true,
          handler: async () =>
            await Promise.resolve({
              records: [],
              checkpoint: "c",
              hasMore: false,
            }),
        }),
      })
    ).toThrow("only a sync of Brain items can confirm empty listings");
  });

  it("isn't built where content belongs to no sync of Brain items, or reaches past what the egress can hold it to", () => {
    const Doc = v.object({ id: v.string() });
    expect(() =>
      folders({
        docs: sync({
          description: "Not Brain items",
          action: "docs.list",
          place: v.string(),
          record: Doc,
          content: textContent,
          handler: async () =>
            await Promise.resolve({
              records: [],
              checkpoint: "c",
              hasMore: false,
            }),
        }),
      })
    ).toThrow(
      "docs: only a sync of Brain items (record: brainItem) answers content"
    );
    expect(() => withRoutes(["GET /docs/{doc}/text"])).toThrow(
      "docs: connect's egress holds a content route's {item} and {folder} alone, so each names one of them and no other, which GET /docs/{doc}/text doesn't"
    );
    expect(() => withRoutes(["GET /everything"])).toThrow(
      "which GET /everything doesn't"
    );
    expect(() => withRoutes(["POST /folders/{folder}/docs/{item}"])).toThrow(
      "docs: content only reads, so its routes are GETs and HEADs, which POST /folders/{folder}/docs/{item} isn't"
    );
    expect(() =>
      withRoutes(["GET /docs/{item}/text"], {
        "GET /docs/{item}/download": ["*.storage.folders.test"],
      })
    ).toThrow(
      'docs: "GET /docs/{item}/download": content\'s redirects are for its own GET routes'
    );
  });

  it("leaves {item} to a read action's resource where its sync reads no content", () => {
    const Ids = v.object({ ids: v.array(v.string()) });
    const withItems = defineConnector({
      id: "folders",
      name: "Folders",
      hosts: [host],
      auth: auth.apiKey({
        header: "x-api-token",
        account: { url: `https://${host}/me`, id: "/id" },
      }),
      tools: {
        "items.docs.list": tool({
          description: "Lists an item's documents",
          readOnly: true,
          reach: "company",
          resource: "item",
          routes: ["GET /items/{item}/docs"],
          args: { item: v.string() },
          returns: Ids,
          handler: async ({ api }, { item: each }) =>
            await api.get("/items/{item}/docs", {
              path: { item: each },
              returns: Ids,
            }),
        }),
      },
      events: {
        docs: sync({
          description: "An item's documents",
          action: "items.docs.list",
          place: v.string(),
          record: v.object({ id: v.string() }),
          handler: async () =>
            await Promise.resolve({
              records: [],
              checkpoint: "c",
              hasMore: false,
            }),
        }),
      },
    });
    expect(
      connectorManifestSchema.safeParse(withItems.manifest).error
    ).toBeUndefined();
    const manifest = structuredClone(withItems.manifest);
    const docs = manifest.events?.docs;
    expect(docs).toBeDefined();
    if (docs !== undefined) {
      docs.record = "brainItem";
      docs.content = {
        routes: [{ method: "GET", host, path: "/items/{item}/text" }],
      };
    }
    expect(
      connectorManifestSchema
        .safeParse(manifest)
        .error?.issues.map(({ message: said }) => said)
    ).toContain(
      "Content routes name no path parameter but {item}, the parts of an item ID, their free parameter and their read action's resource, and one of them where it has a resource"
    );
  });

  it("splits its item IDs by the shapes it declares, each one way only, and its routes name no part they don't give", () => {
    const attachments = withShapes(["{doc}", "{doc}/{attachment}"]);
    expect(attachments.manifest.events?.docs?.content).toMatchObject({
      itemId: ["{doc}", "{doc}/{attachment}"],
      routes: [
        {
          method: "GET",
          host,
          path: "/folders/{folder}/docs/{doc}/attachments/{attachment}",
        },
      ],
    });
    for (const [shapes, refused] of [
      [["{doc}{attachment}"], "isn't {name} parts joined by / or :"],
      [["doc-{doc}"], "isn't {name} parts joined by / or :"],
      [["{doc}/{item}"], "names {item}, which is the whole ID"],
      [["{doc}/{doc}"], "names a part twice"],
      [["{doc}/{attachment}", "{a}/{b}"], "splits the same IDs as another"],
      [["{folder}/{doc}"], "its read action's resource is named {folder}"],
      [[], "its itemId declares no shape of item ID"],
      [
        [`{${"d".repeat(255)}}`],
        "A shape of item ID is at most 256 characters",
      ],
      [
        Array.from({ length: 9 }, (_, index) =>
          Array.from({ length: index + 1 }, (__, part) => `{p${part}}`).join(
            ":"
          )
        ),
        "At most 8 shapes of item ID",
      ],
    ] as const) {
      expect(() => withShapes(shapes)).toThrow(refused);
    }
    expect(() =>
      withShapes(["{doc}"], ["GET /folders/{folder}/docs/{doc}/{other}"])
    ).toThrow("which GET /folders/{folder}/docs/{doc}/{other} doesn't");
    const manifest = structuredClone(attachments.manifest);
    const content = manifest.events?.docs?.content;
    if (content !== undefined) {
      content.itemId = ["{doc}/{doc}"];
    }
    expect(connectorManifestSchema.safeParse(manifest).success).toBeFalsy();
  });

  it("keeps its content routes off its read action's and its own, which the egress would take in their place", () => {
    for (const route of [
      "GET /folders/{folder}/docs",
      "GET /folders/{folder}/{item}",
    ]) {
      expect(() => withRoutes([route])).toThrow(
        "a route of its read action or its own, which connect's egress would take in its place, without its redirects"
      );
    }
    const manifest = structuredClone(store.manifest);
    manifest.events?.docs?.content?.routes.push({
      method: "GET",
      host,
      path: "/folders/{folder}/docs",
    });
    expect(
      connectorManifestSchema
        .safeParse(manifest)
        .error?.issues.map(({ message: said }) => said)
    ).toContain(
      "A content route overlaps none of its read action's routes or its sync's own"
    );
  });

  it("keeps its content routes off its own routes under its read action's too, where the action has no resource and the egress takes those first", () => {
    /** A sync of every document's readers, reading each under `GET /docs/{item}`, its content sending `routes`. */
    const underRead = (routes: `GET ${string}`[]) =>
      defineConnector({
        id: "folders",
        name: "Folders",
        hosts: [host],
        auth: auth.apiKey({
          header: "x-api-token",
          account: { url: `https://${host}/me`, id: "/id", email: "/email" },
          ownReader: "subject",
        }),
        tools: {
          "docs.read": tool({
            description: "Reads any document by its ID",
            readOnly: true,
            reach: "company",
            routes: ["GET /docs/{item}"],
            args: { item: v.string().segment() },
            returns: Text,
            handler: async ({ api }, args) =>
              await api.get("/docs/{item}", {
                path: { item: args.item },
                returns: Text,
              }),
          }),
        },
        events: {
          docs: sync({
            description: "Every document, with who may read it",
            action: "docs.read",
            routes: ["GET /docs/{item}/readers"],
            record: brainItem,
            content: { routes, read: async () => await Promise.resolve([]) },
            handler: async () =>
              await Promise.resolve({
                records: [],
                checkpoint: "c",
                hasMore: false,
              }),
          }),
        },
      });
    expect(
      underRead(["GET /docs/{item}/text"]).manifest.events?.docs
    ).toMatchObject({
      routes: [{ method: "GET", host, path: "/docs/{item}/readers" }],
      content: { routes: [{ method: "GET", host, path: "/docs/{item}/text" }] },
    });
    expect(() => underRead(["GET /docs/{item}/readers"])).toThrow(
      "docs: its content route GET /docs/{item}/readers overlaps GET /docs/{item}/readers, a route of its read action or its own"
    );
    const manifest = structuredClone(
      underRead(["GET /docs/{item}/text"]).manifest
    );
    manifest.events?.docs?.content?.routes.push({
      method: "GET",
      host,
      path: "/docs/{item}/readers",
    });
    expect(
      connectorManifestSchema
        .safeParse(manifest)
        .error?.issues.map(({ message: said }) => said)
    ).toStrictEqual([
      "A content route overlaps none of its read action's routes or its sync's own",
    ]);
  });

  it("lets a content route name its free parameter once, last, under an item's parts alone", () => {
    const parts = withShapes(partShapes, partRoutes, "download");
    expect(parts.manifest.events?.docs?.content).toMatchObject({
      itemId: partShapes,
      free: "download",
      routes: [
        { method: "GET", host, path: "/docs/{doc}/parts/{part}" },
        { method: "GET", host, path: "/docs/{doc}/downloads/{download}" },
      ],
    });
    expect(
      connectorManifestSchema.safeParse(parts.manifest).error
    ).toBeUndefined();
    for (const [route, refused] of [
      [
        "GET /docs/{doc}/downloads/{download}/raw",
        "names {download} other than once, as its last segment",
      ],
      [
        "GET /docs/{doc}/{download}/{download}",
        "names {download} other than once, as its last segment",
      ],
      [
        "GET /folders/{folder}/downloads/{download}",
        "names {download} under a parameter that isn't an item ID or its part",
      ],
      [
        "GET /downloads/{download}",
        "names {download} under a parameter that isn't an item ID or its part",
      ],
      [
        "GET /docs/{doc}/{other}/{download}",
        "which GET /docs/{doc}/{other}/{download} doesn't",
      ],
    ] as const) {
      expect(() =>
        withShapes(partShapes, [partRoutes[0], route], "download")
      ).toThrow(refused);
    }
    for (const named of ["doc", "item", "folder", "a-b"]) {
      expect(() => withShapes(partShapes, partRoutes, named)).toThrow(
        `its free parameter is {${named}}, which isn't a parameter's name or is bound already`
      );
    }
    // Only a content route names it: the sync's own are held to the place.
    expect(() =>
      folders({
        docs: sync({
          description: "A folder's documents",
          action: "docs.list",
          place: v.string(),
          record: brainItem,
          routes: ["GET /folders/{folder}/downloads/{download}"],
          content: {
            routes: [...partRoutes],
            itemId: partShapes,
            free: "download",
            read: async () => await Promise.resolve([]),
          },
          handler: async () =>
            await Promise.resolve({
              records: [],
              checkpoint: "c",
              hasMore: false,
            }),
        }),
      })
    ).toThrow(
      "which GET /folders/{folder}/downloads/{download} names another of"
    );
    const refusalsOf = (
      edit: (content: { routes: unknown[]; free?: string }) => void
    ) => {
      const manifest = structuredClone(parts.manifest);
      const content = manifest.events?.docs?.content;
      if (content !== undefined) {
        edit(content);
      }
      return connectorManifestSchema
        .safeParse(manifest)
        .error?.issues.map(({ message: said }) => said);
    };
    const freeRule =
      "A content route names its free parameter once, as its last segment, under {item} or an item ID's parts alone; and it is none of those, nor the read action's resource";
    expect(
      refusalsOf((content) => {
        content.routes.push({
          method: "GET",
          host,
          path: "/docs/{doc}/downloads/{download}/raw",
        });
      })
    ).toContain(freeRule);
    expect(
      refusalsOf((content) => {
        content.free = "doc";
      })
    ).toContain(freeRule);
  });

  it("is refused on a connector made from a URL, and on one whose sign-in can't name its own account among the readers", () => {
    const manifest = structuredClone(store.manifest);
    const id = `mcp_${"0".repeat(32)}`;
    const fromUrl = connectorManifestSchema.safeParse({
      ...manifest,
      name: id,
      provider: id,
    });
    expect(fromUrl.error?.issues.map(({ message: said }) => said)).toContain(
      "Only a release's connector carries Brain items, never one made from a URL"
    );
    expect(() => folders({ docs: docsSync() }, null)).toThrow(
      "A connector carrying Brain items signs in with OAuth or a key that says how its own account is named among their readers (ownReader)"
    );
    expect(() =>
      defineConnector({
        id: "folders",
        name: "Folders",
        hosts: [host],
        auth: auth.apiKey({
          header: "x-api-token",
          account: { url: `https://${host}/me`, id: "/id" },
          ownReader: "address",
        }),
        tools: { "docs.list": folderDocs },
      })
    ).toThrow(
      "Its own account is named by its address only where the sign-in reads one"
    );
  });
});

describe("a Brain item's readers, never more than the source said", () => {
  withVendor();

  it("reports explicit refusals on a listing and drops conflicting or invalid IDs", async () => {
    const page = await pageOf([item("a"), item("b")], ["a", "c", "c", ""]);
    expect(page.records).toStrictEqual([item("b")]);
    expect(page.deleted).toStrictEqual(["c"]);
    expect(page._meta).toStrictEqual({
      [droppedEventsMetaKey]: 2,
      [droppedIdsMetaKey]: ["a"],
    });
  });

  it("drop each reader that isn't one of the four shapes alone, and keep the rest", async () => {
    const page = await pageOf([
      item("a", {
        readers: [
          { kind: "account", id: "ada@acme.test" },
          { kind: "everyone" },
          { kind: "account", id: "ben@acme.test", role: "owner" },
          { kind: "link", id: "https://share.folders.test/x" },
          { kind: "group", id: "g".repeat(1025) },
          { kind: "group", id: "" },
          { kind: "tenant" },
          "ada@acme.test",
          null,
          { kind: "group", id: "sales" },
          { kind: "tenant", id: "acme.test" },
          { kind: "link" },
        ],
      }),
    ]);
    expect(page.records).toStrictEqual([
      item("a", {
        readers: [
          { kind: "account", id: "ada@acme.test" },
          { kind: "group", id: "sales" },
          { kind: "tenant", id: "acme.test" },
          { kind: "link" },
        ],
      }),
    ]);
    expect(page._meta[droppedEventsMetaKey]).toBe(0);
  });

  it("are null, couldn't be read whole, where they aren't a list, or would take the item past a record's bound", async () => {
    const many = Array.from({ length: 400 }, (_, index) => ({
      kind: "account",
      id: `person-${index}@acme.test`,
    }));
    expect(JSON.stringify(item("b", { readers: many })).length).toBeGreaterThan(
      maxEventDataBytes
    );
    const page = await pageOf([
      item("a", { readers: { kind: "group", id: "sales" } }),
      item("b", { readers: many }),
      item("c", { readers: undefined }),
    ]);
    expect(page.records).toStrictEqual([
      item("a", { readers: null }),
      item("b", { readers: null }),
      item("c", { readers: null }),
    ]);
  });

  it("keep the item where who changed it, what it is part of or its title don't fit: null, null, and cut", async () => {
    const page = await pageOf([
      item("a", {
        changedBy: "x".repeat(1025),
        partOf: { id: "b" },
        title: `${"t".repeat(1023)}😀`,
      }),
    ]);
    expect(page.records).toStrictEqual([
      item("a", { changedBy: null, partOf: null, title: "t".repeat(1023) }),
    ]);
  });

  it("leave out, and name, an item whose version, kind or time doesn't fit, as it can't be told apart from another version of it", async () => {
    const page = await pageOf([
      item("a", { version: "" }),
      item("b", { kind: "chat" }),
      item("c", { changedAt: "yesterday" }),
      item("d", { extra: "field" }),
      item("e"),
    ]);
    expect(page.records).toStrictEqual([item("d"), item("e")]);
    expect(page._meta[droppedIdsMetaKey]).toStrictEqual(["a", "b", "c"]);
  });
});

/** What the content read of the folder `folder` answers for `ids`, as connect takes it. */
const contentOf = async (
  connector: Connector,
  ids: unknown,
  folder = "front"
) =>
  await rpc(connector, syncContentMethod, {
    name: "docs",
    arguments: { folder },
    ids,
  });

/** A connector whose content read answers `answer`, whatever it asked. */
const answering = (answer: unknown) =>
  folders({
    docs: docsSync({
      read: async () =>
        // SAFETY: what a connector's code might answer, whatever its types say.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        await Promise.resolve(answer as BrainContent[]),
    }),
  });

describe("a Brain item's content", () => {
  withVendor();

  it("reads content through this invocation's egress", async () => {
    const answer = await throughEgress(
      store,
      mcpRequest(syncContentMethod, {
        name: "docs",
        arguments: { folder: "front" },
        ids: ["a"],
      }),
      Response.json({ text: "Alpha" })
    );
    expect(answer).toMatchObject({
      sent: [`GET https://${host}/folders/front/docs/a/text`],
      message: {
        result: {
          contents: [{ id: "a", content: { type: "text", text: "Alpha" } }],
        },
      },
    });
    expect(asked).toStrictEqual([]);
  });

  it("is read by item in the sync's place, through its own routes", async () => {
    answers.set("/folders/front/docs/a/text", { text: "Alpha" });
    answers.set("/folders/front/docs/b/text", { text: "Beta" });
    const { result, error } = await contentOf(store, ["a", "b"]);
    expect(error).toBeUndefined();
    expect(syncContentResultSchemaOf(["a", "b"]).parse(result)).toStrictEqual({
      resultType: "complete",
      contents: [
        { id: "a", content: { type: "text", text: "Alpha" } },
        { id: "b", content: { type: "text", text: "Beta" } },
      ],
    });
    expect(asked).toStrictEqual([
      "GET /folders/front/docs/a/text",
      "GET /folders/front/docs/b/text",
    ]);
  });

  it("is refused for no IDs, more than a page may request, an ID twice, or one that isn't a record's", async () => {
    const tooMany = Array.from(
      { length: syncPageLimits.requests + 1 },
      (_, index) => `doc-${index}`
    );
    const refused = await Promise.all(
      [
        [],
        tooMany,
        ["a", "a"],
        ["a", ""],
        "a",
        ["x".repeat(syncItemLimits.idLength + 1)],
      ].map(async (ids) => {
        const { error } = await contentOf(store, ids);
        return error?.code;
      })
    );
    expect(refused).toStrictEqual(Array.from({ length: 6 }, () => -32_602));
    expect(asked).toStrictEqual([]);
  });

  it("sends nothing past its routes: a request the sync never declared fails the read", async () => {
    const reaching = folders({
      docs: docsSync({
        routes: ["GET /folders/{folder}/docs/{item}/text"],
        read: async ({ ids }, api) => {
          await api.get("/folders/{folder}/shares", {
            path: { folder: "front" },
          });
          return ids.map((id) => ({ id, content: null }));
        },
      }),
    });
    const { result, error } = await contentOf(reaching, ["a"]);
    expect(result).toBeUndefined();
    expect(error?.code).toBe(-32_603);
    expect(asked).toStrictEqual([]);
  });

  it("answers only the IDs asked for, each once, with content that isn't any as none", async () => {
    const { result } = await contentOf(
      answering([
        { id: "z", content: { type: "text", text: "Not asked for" } },
        { id: "a", content: { type: "text", text: "Alpha" } },
        { id: "a", content: { type: "text", text: "Alpha again" } },
        { id: "b", content: { type: "file", contentType: "", base64: "!" } },
        { id: "c", content: { type: "html", html: "<p>" } },
      ]),
      ["a", "b", "c"]
    );
    expect(
      syncContentResultSchemaOf(["a", "b", "c"]).parse(result)
    ).toStrictEqual({
      resultType: "complete",
      contents: [
        { id: "a", content: { type: "text", text: "Alpha" } },
        { id: "b", content: null },
        { id: "c", content: null },
      ],
    });
  });

  it("answers a file as large as a connector reads", async () => {
    const content = {
      type: "file",
      contentType: "application/pdf",
      base64: toBase64(new Uint8Array(maxReadBytes)),
    };
    const { result } = await contentOf(answering([{ id: "a", content }]), [
      "a",
    ]);
    expect(result?.contents).toStrictEqual([{ id: "a", content }]);
  });

  it("keeps a page's content bytes: the first alone past them answered with none, at the version or moved as said, the rest past them left out", async () => {
    const half = "x".repeat(syncPageLimits.contentBytes / 2);
    const whole = "x".repeat(syncPageLimits.contentBytes + 1);
    const { result: first } = await contentOf(
      answering([
        { id: "a", content: { type: "text", text: whole }, version: "7" },
        { id: "b", content: { type: "text", text: "Beta" }, version: "3" },
      ]),
      ["a", "b"]
    );
    expect(first?.contents).toStrictEqual([
      { id: "a", content: null, version: "7" },
      { id: "b", content: { type: "text", text: "Beta" }, version: "3" },
    ]);
    // The none the first is answered with takes its bytes too: content
    // filling the whole page after it is left out, so connect takes it.
    const filling = "x".repeat(
      syncPageLimits.contentBytes -
        JSON.stringify({ type: "text", text: "" }).length
    );
    const { result: filled } = await contentOf(
      answering([
        {
          id: "a",
          content: { type: "text", text: whole },
          version: "8",
          moved: true,
        },
        { id: "b", content: { type: "text", text: filling } },
      ]),
      ["a", "b"]
    );
    expect(
      syncContentResultSchemaOf(["a", "b"]).parse(filled).contents
    ).toStrictEqual([{ id: "a", content: null, version: "8", moved: true }]);
    const { result: rest } = await contentOf(
      answering([
        { id: "a", content: { type: "text", text: half } },
        { id: "b", content: { type: "text", text: half } },
        { id: "c", content: { type: "text", text: "Gamma" } },
      ]),
      ["a", "b", "c"]
    );
    expect(
      syncContentResultSchemaOf(["a", "b", "c"])
        .parse(rest)
        .contents.map(({ id }) => id)
    ).toStrictEqual(["a"]);
  });

  it("never takes more for a file than its size alone says", () => {
    const bytes = 100;
    const largest = contentBytes({
      type: "file",
      contentType: "x".repeat(syncItemLimits.contentTypeLength),
      base64: toBase64(new Uint8Array(bytes)),
    });
    expect(fileContentBytes(bytes)).toBeGreaterThanOrEqual(largest);
  });

  it("is answered by no sync without it", async () => {
    const without = folders({ docs: docsSync(null) });
    expect(without.manifest.events?.docs?.content).toBeUndefined();
    const { error } = await contentOf(without, ["a"]);
    expect(error?.code).toBe(-32_023);
  });
});
