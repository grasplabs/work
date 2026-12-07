import { describe, expect, it } from "vite-plus/test";

import {
  readRouteSchema,
  redirectHostMatches,
  routeSchema,
} from "../../src/connector/manifest.ts";
import {
  contentRowsOf,
  freeRouteIssue,
  itemIdTemplatesIssue,
  pathMatches,
} from "../../src/connector/protocol.ts";

// The paths and hosts a connector's routes declare, and the paths connect's
// egress sends by them. The ways they can fail first: a batch endpoint that
// carries requests past the path allowlist, a value that decodes to a path
// of its own or a delimiter, a quote that ends a quoted literal early, and
// a redirect host one label too wide; and for a content read, a request
// that mixes two items' parts, or whose free parameter drops a binding.

describe("a route", () => {
  const route = { method: "GET", host: "api.example.test", path: "/v1/items" };

  /** The messages `routeSchema` refuses the route with, if any. */
  const refusalsOf = (extra: Record<string, unknown>) =>
    routeSchema
      .safeParse({ ...route, ...extra })
      .error?.issues.map(({ message }) => message);

  it("declares itself by its method, host, path and redirects alone", () => {
    expect(refusalsOf({})).toBeUndefined();
    // Nothing a route declares is silently dropped: the egress holds a
    // request to its method and path, nothing more.
    for (const extra of [
      { query: { driveId: "{drive}" } },
      { check: { path: "/v1/items/{item}" } },
    ]) {
      expect(refusalsOf(extra)).toStrictEqual([
        expect.stringContaining("Unrecognized key"),
      ]);
    }
  });

  it("follows a redirect only from a GET, to hosts one label under a named one", () => {
    expect(refusalsOf({ redirects: ["*.files.example.test"] })).toBeUndefined();
    expect(
      refusalsOf({ method: "POST", redirects: ["*.files.example.test"] })
    ).toStrictEqual(["Only a GET may follow a redirect"]);
    for (const pattern of [
      "files.example.test",
      "*.test",
      "*.*.files.example.test",
      "*.Files.example.test",
      "*files.example.test",
      "*.files.example.test:443",
    ]) {
      expect(refusalsOf({ redirects: [pattern] })).toStrictEqual([
        "Not a redirect host: *.<host>",
      ]);
    }
  });

  it("declares no batch endpoint", () => {
    for (const path of [
      "/v1.0/$batch",
      "/batch/mail/v1",
      "/v1/$BATCH",
      "/v1/Batch",
      "/v1/$batch{id}",
      "/v1/batch{id}",
    ]) {
      expect(refusalsOf({ path })).toStrictEqual(["Not a path template"]);
    }
  });
});

describe("a redirect host", () => {
  it("stands for exactly one DNS label under its host", () => {
    for (const host of [
      "example.files.example.test",
      "example-my.files.example.test",
    ]) {
      expect(redirectHostMatches("*.files.example.test", host)).toBeTruthy();
    }
    for (const host of [
      "files.example.test",
      ".files.example.test",
      "evilfiles.example.test",
      "a.b.files.example.test",
      "example.files.example.test.evil.test",
      "-example.files.example.test",
    ]) {
      expect(redirectHostMatches("*.files.example.test", host)).toBeFalsy();
    }
  });
});

describe("a route's path", () => {
  const template = "/v1/users/{mailbox}/messages";

  it("matches only its own segments, with one segment for each parameter", () => {
    expect(
      pathMatches(template, "/v1/users/a%40acme.test/messages")
    ).toBeTruthy();
    for (const path of [
      "/v1/users/messages",
      "/v1/users/a/b/messages",
      "/v1/users//messages",
      "/v1/users/a/messages/",
      "/v1/Users/a/messages",
      "/v1/users/a/messages/x",
    ]) {
      expect(pathMatches(template, path)).toBeFalsy();
    }
  });

  it("takes no parameter that decodes to more than plain text", () => {
    for (const segment of [
      "..",
      "%2e%2e",
      "a%2Fb",
      "a%5Cb",
      "%",
      ".",
      "%252e%252e%252f",
      "a%00b",
      "a%0D%0Ab",
      "a%7Fb",
      "..;",
      "a;x=y",
      "a%3Fb",
      "a%23b",
      "a:b",
      "a%3Ab",
      "batch",
      "%24batch",
      "$BATCH",
    ]) {
      expect(
        pathMatches(template, `/v1/users/${segment}/messages`)
      ).toBeFalsy();
    }
  });

  it("binds a parameter to a value, where it is given one", () => {
    const values = { mailbox: "a@acme.test" };
    expect(
      pathMatches(template, "/v1/users/a%40acme.test/messages", values)
    ).toBeTruthy();
    expect(
      pathMatches(template, "/v1/users/b%40acme.test/messages", values)
    ).toBeFalsy();
  });

  it("takes a parameter inside literal text only as declared", () => {
    const search = "/v1/drives/{drive}/root/search(q='{query}')";
    // Inside literal text, a value is neither a dot segment nor a batch
    // endpoint, so those words may be searched for.
    for (const query of ["invoice", "invoice%202026", "it''s", "batch", ".."]) {
      expect(
        pathMatches(search, `/v1/drives/d-1/root/search(q='${query}')`)
      ).toBeTruthy();
    }
    for (const segment of [
      "search(q='')",
      "search(q='a%2Fb')",
      "search(q='a:b')",
      "search(q='a%25')",
      // A quote only comes doubled, as a quoted literal escapes it.
      "search(q='a'')",
      "search(q='a'%20or%20'b')",
      "search(q='%27')",
      "search(q=a)",
      "search(q='a')x",
      "find(q='a')",
      "search(q=')",
    ]) {
      expect(pathMatches(search, `/v1/drives/d-1/root/${segment}`)).toBeFalsy();
    }
  });

  it("takes a literal suffix only as declared", () => {
    const custom = "/v1/files/{id}:batchUpdate";
    expect(pathMatches(custom, "/v1/files/f-1:batchUpdate")).toBeTruthy();
    for (const path of [
      "/v1/files/f-1",
      "/v1/files/f-1:delete",
      "/v1/files/f-1%3AbatchUpdate",
      "/v1/files/:batchUpdate",
      "/v1/files/a:b:batchUpdate",
    ]) {
      expect(pathMatches(custom, path)).toBeFalsy();
    }
  });

  it("takes a literal prefix ending in a colon only as declared", () => {
    const chat = "/v1/chats/19:{chat}/messages";
    expect(
      pathMatches(chat, "/v1/chats/19:a1b2%40thread.v2/messages")
    ).toBeTruthy();
    for (const path of [
      "/v1/chats/a1b2%40thread.v2/messages",
      "/v1/chats/19%3Aa1b2%40thread.v2/messages",
      "/v1/chats/19:/messages",
      "/v1/chats/19:a:b/messages",
      "/v1/chats/20:a1b2/messages",
    ]) {
      expect(pathMatches(chat, path)).toBeFalsy();
    }
  });
});

/** The messages `readRouteSchema` refuses a route of `method` with, if any. */
const readRefusalsOf = (method: string) =>
  readRouteSchema
    .safeParse({ method, host: "api.example.test", path: "/v1/items" })
    .error?.issues.map(({ message }) => message);

describe("a content route's path, bound jointly to the items read", () => {
  const values = { folder: "f" };
  const rows: Record<string, string>[] = [
    { item: "m1/a1", doc: "m1", attachment: "a1" },
    { item: "m2", doc: "m2" },
  ];

  /** Whether `path` matches `template`, the place `f`, the rows above and `free`. */
  const matches = (template: string, path: string, free?: string) =>
    pathMatches(template, path, values, {
      rows,
      ...(free === undefined ? {} : { free }),
    });

  it("refuses every request where the free parameter is one the place or a row binds", () => {
    const template = "/docs/{doc}/downloads/{download}";
    expect({
      free: matches(template, "/docs/m2/downloads/d1", "download"),
      item: matches("/docs/{item}/raw", "/docs/m2/raw", "item"),
      place: matches(template, "/docs/m2/downloads/d1", "folder"),
      part: matches(template, "/docs/m2/downloads/d1", "doc"),
      rowOnly: matches(template, "/docs/m2/downloads/d1", "attachment"),
    }).toStrictEqual({
      free: true,
      item: false,
      place: false,
      part: false,
      rowOnly: false,
    });
  });

  it("takes the free parameter only once, last, under row-bound parameters alone, as a declared route is checked", () => {
    const parts = ["doc", "attachment"];
    const cases = [
      ["/docs/{doc}/downloads/{download}", "/docs/m2/downloads/d1"],
      ["/docs/{doc}/{attachment}/{download}", "/docs/m1/a1/d1"],
      ["/docs/{doc}/downloads/{download}/raw", "/docs/m2/downloads/d1/raw"],
      ["/docs/{doc}/{download}/{download}", "/docs/m2/d1/d1"],
      ["/downloads/{download}", "/downloads/d1"],
      ["/folders/{folder}/downloads/{download}", "/folders/f/downloads/d1"],
      [
        "/folders/{folder}/docs/{doc}/downloads/{download}",
        "/folders/f/docs/m2/downloads/d1",
      ],
    ] as const;
    const verdicts = cases.map(([template, path]) => ({
      declared: freeRouteIssue(template, "download", parts) === undefined,
      sent: matches(template, path, "download"),
    }));
    expect(verdicts).toStrictEqual([
      { declared: true, sent: true },
      { declared: true, sent: true },
      { declared: false, sent: false },
      { declared: false, sent: false },
      { declared: false, sent: false },
      { declared: false, sent: false },
      { declared: false, sent: false },
    ]);
  });

  it("decodes a parameter named twice in one route to one value, of one row", () => {
    const template = "/docs/{doc}/copies/{doc}";
    expect({
      same: matches(template, "/docs/m2/copies/m2"),
      differ: matches(template, "/docs/m2/copies/m1"),
      mixed: matches("/docs/{doc}/{attachment}", "/docs/m2/a1"),
    }).toStrictEqual({ same: true, differ: false, mixed: false });
  });

  it("holds a content read's own routes to reads", () => {
    expect(["GET", "HEAD", "POST", "PUT"].map(readRefusalsOf)).toStrictEqual([
      undefined,
      undefined,
      ["A content read's own routes are GETs and HEADs"],
      ["A content read's own routes are GETs and HEADs"],
    ]);
  });
});

describe("an item ID, split by its shapes", () => {
  const shapes = ["{message}", "{message}/{attachment}"];

  it("gives a part only where it is a whole path segment, between single separators", () => {
    expect(
      contentRowsOf(shapes, [
        "m1/a1",
        "m1",
        "/m1",
        "m1/",
        "m1//a1",
        "../a1",
        "m1/..",
        "m1/batch",
        "m1/a1/x",
      ])
    ).toStrictEqual([
      { message: "m1", attachment: "a1", item: "m1/a1" },
      { message: "m1", item: "m1" },
      { item: "/m1" },
      { item: "m1/" },
      { item: "m1//a1" },
      { item: "../a1" },
      { item: "m1/.." },
      { item: "m1/batch" },
      { item: "m1/a1/x" },
    ]);
  });

  it("comes in at most 8 shapes, each at most 256 characters", () => {
    const nine = Array.from({ length: 9 }, (_, index) =>
      Array.from({ length: index + 1 }, (__, part) => `{p${part}}`).join("/")
    );
    expect({
      eight: itemIdTemplatesIssue(nine.slice(0, 8)),
      nine: itemIdTemplatesIssue(nine),
      long: itemIdTemplatesIssue([`{${"a".repeat(255)}}`]),
    }).toStrictEqual({
      eight: undefined,
      nine: "At most 8 shapes of item ID",
      long: "A shape of item ID is at most 256 characters",
    });
  });
});
