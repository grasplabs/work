import microsoft365 from "@grasp-os/connector-microsoft-365";
import {
  eventsPollMethod,
  syncContentMethod,
  syncModeMetaKey,
  syncPageLimits,
} from "@grasp-os/runtime/connector";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// How long and how far a read of Microsoft 365's calendar for the Brain
// goes (calendar-items.ts): the connector's own server, called in this
// isolate so its clock is the test's, with Graph mocked behind `fetch`.
// Connect's egress and the source's index aren't part of it: those are
// outlook-calendar-declared-sync.test.ts's. The ways it can go wrong: a
// read that goes on past the time connect waits for it, which would then
// fail it whole, losing what was read; one that sends more requests than
// connect's isolate may, which fails it whole the same way; a content read
// that reads on past what a read answers (`syncPageLimits.contentBytes`),
// holding events it can't answer; and one event too large to read failing
// every other event of the read, on every retry.

const deltaPath = "/v1.0/me/calendarView/delta";
const eventsPath = "/v1.0/me/events";

/** What Graph was asked for, in order: each request's path and query. */
let asked: string[] = [];

/** How far each answer of Graph's moves the clock, in ms. */
let slowness = 0;

/** Events answered with a body of this many bytes, by ID. */
let bodies = new Map<string, number>();

/**
 * Events whose answer, in the feed or read on its own, is more than a
 * check reads (`valueLimits.steps`): an attendee list that long.
 */
let tooComplex = new Set<string>();

/** Attendees past what a check reads (`valueLimits.steps`), for `id`. */
const attendeesOf = (id: string) =>
  tooComplex.has(id) ? Array.from({ length: 1_000_001 }, () => null) : [];

/** An event as Graph reads it, of the series `master` if one is named. */
const eventOf = (id: string, master?: string) => ({
  id,
  changeKey: `${id}-1`,
  lastModifiedDateTime: "2026-12-01T09:00:00Z",
  subject: `Event ${id}`,
  start: { dateTime: "2026-12-08T09:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-08T10:00:00.0000000", timeZone: "UTC" },
  ...(master === undefined ? {} : { seriesMasterId: master }),
});

/** Graph: the owner, a feed that never ends, and each event by its ID. */
const graph = (url: URL): Response => {
  if (url.pathname === "/v1.0/me") {
    return Response.json({ id: "OWNER-ID" });
  }
  if (url.pathname === deltaPath) {
    const at = Number(url.searchParams.get("$skiptoken") ?? "0");
    return Response.json({
      value: [{ ...eventOf(`e${at}`), attendees: attendeesOf(`e${at}`) }],
      "@odata.nextLink": `https://graph.microsoft.com${deltaPath}?$skiptoken=${at + 1}`,
    });
  }
  if (url.pathname === eventsPath) {
    return Response.json({ value: [] });
  }
  const id = url.pathname.slice(eventsPath.length + 1);
  return Response.json({
    ...eventOf(id, `${id}-series`),
    body: { content: "x".repeat(bodies.get(id) ?? 0) },
    attendees: attendeesOf(id),
  });
};

const day = 24 * 60 * 60 * 1000;
const year = 365 * day;

/** The window a listing begun `at` asks for: a year either side, to the second. */
const windowOf = (at: number): string[] => [
  new Date(at - year).toISOString().replace(".000Z", "Z"),
  new Date(at + year).toISOString().replace(".000Z", "Z"),
];

/** The connector's answer to one JSON-RPC request of `method`. */
const call = async (
  method: string,
  params: Record<string, unknown>
): Promise<unknown> => {
  const response = await microsoft365.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return await response.json();
};

/** The window a listing's first page asks Graph for, read `at`. */
const listAt = async (at: number): Promise<(string | null)[]> => {
  vi.setSystemTime(at);
  asked = [];
  await call(eventsPollMethod, {
    name: "calendar",
    arguments: {},
    cursor: null,
    _meta: { [syncModeMetaKey]: "listing" },
  });
  const first = new URL(
    `https://graph.microsoft.com${asked.find((path) => path.startsWith(deltaPath)) ?? ""}`
  );
  return [
    first.searchParams.get("startDateTime"),
    first.searchParams.get("endDateTime"),
  ];
};

describe("how long and how far the calendar's reads for the Brain go", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-07T09:00:00Z"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(new Request(input, init).url);
      asked.push(`${url.pathname}${url.search}`);
      vi.setSystemTime(Date.now() + slowness);
      return await Promise.resolve(graph(url));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    asked = [];
    slowness = 0;
    bodies = new Map();
    tooComplex = new Set();
  });

  it("ends a page while connect still waits for it, with what it read and where to go on", async () => {
    // Each answer of Graph's takes 3 s: the owner's, then two of the
    // feed's, the second ending past the page's time, so no third is
    // asked for.
    slowness = 3000;
    const answer = await call(eventsPollMethod, {
      name: "calendar",
      arguments: {},
      cursor: null,
      _meta: { [syncModeMetaKey]: "listing" },
    });
    expect({
      answer,
      feed: asked.filter((path) => path.startsWith(deltaPath)).length,
    }).toMatchObject({
      answer: {
        result: {
          // Its owner, as the sign-in's `oid` names them: in lower case.
          records: ["e0", "e1"].map((id) => ({
            id,
            readers: [{ kind: "account", id: "owner-id" }],
          })),
          hasMore: true,
          cursor: JSON.stringify({
            listing: { began: Date.parse("2026-12-07T09:00:00Z"), skip: "2" },
          }),
        },
      },
      feed: 2,
    });
  });

  it("lists an event whose attendees are more than a check reads: a page reads only what makes its item", async () => {
    tooComplex = new Set(["e0"]);
    const answer = await call(eventsPollMethod, {
      name: "calendar",
      arguments: {},
      cursor: null,
      _meta: { [syncModeMetaKey]: "listing" },
    });
    // The owner's read and 49 of Graph's pages, e0 the first.
    expect(answer).toMatchObject({
      result: {
        records: Array.from({ length: 49 }, (_, index) => ({
          id: `e${index}`,
          title: `Event e${index}`,
        })),
      },
    });
  });

  it("asks a relist a day later for the window around its own start", async () => {
    const listed = Date.parse("2026-12-07T09:00:00Z");
    expect({
      listing: await listAt(listed),
      relist: await listAt(listed + day),
    }).toStrictEqual({
      listing: windowOf(listed),
      relist: windowOf(listed + day),
    });
  });

  it("stops a content read at its deadline, answering what it read and leaving the rest for the Brain to ask again", async () => {
    // Graph takes the read's whole time to answer the first event.
    slowness = syncPageLimits.millis;
    const answer = await call(syncContentMethod, {
      name: "calendar",
      arguments: {},
      ids: ["a", "b", "c"],
    });
    expect({
      answer,
      asked: asked.map((path) => path.split("?")[0]),
    }).toMatchObject({
      answer: { result: { contents: [{ id: "a" }] } },
      // The event, and its series' lookup, which its text takes.
      asked: [`${eventsPath}/a`, eventsPath],
    });
  });

  it("reads no more events' content than the isolate's requests take, each with its series' lookup", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `o${index}`);
    const answer = await call(syncContentMethod, {
      name: "calendar",
      arguments: {},
      ids,
    });
    expect({ answer, requests: asked.length }).toMatchObject({
      answer: {
        result: { contents: ids.slice(0, 25).map((id) => ({ id })) },
      },
      requests: 50,
    });
  });

  it("stops a content read at the first event that doesn't fit what a read answers, and answers none for one that alone takes more", async () => {
    // Three of these fill a read but for a few bytes, so with "a" and "b"
    // the third, read, is left for the Brain to ask again, and "d" is never
    // read; "huge" alone takes more than a read answers.
    const third = Math.floor(syncPageLimits.contentBytes / 3);
    bodies = new Map([
      ["a", third],
      ["b", third],
      ["c", third],
      ["d", third],
      ["huge", syncPageLimits.contentBytes],
    ]);
    const read = async (ids: readonly string[]) => {
      asked = [];
      const answer = await call(syncContentMethod, {
        name: "calendar",
        arguments: {},
        ids,
      });
      return {
        answer,
        events: asked
          .map((path) => path.split("?")[0] ?? "")
          .filter((path) => path !== eventsPath),
      };
    };
    expect({
      filled: await read(["a", "b", "c", "d"]),
      huge: await read(["huge", "a"]),
    }).toMatchObject({
      filled: {
        answer: { result: { contents: [{ id: "a" }, { id: "b" }] } },
        events: ["a", "b", "c"].map((id) => `${eventsPath}/${id}`),
      },
      huge: {
        answer: { result: { contents: [{ id: "huge", content: null }] } },
        events: [`${eventsPath}/huge`],
      },
    });
  });

  it("answers none for an event too large to read, and reads the others", async () => {
    tooComplex = new Set(["many"]);
    await expect(
      call(syncContentMethod, {
        name: "calendar",
        arguments: {},
        ids: ["a", "many", "b"],
      })
    ).resolves.toMatchObject({
      result: {
        contents: [
          { id: "a", content: { type: "text" } },
          { id: "many", content: null },
          { id: "b", content: { type: "text" } },
        ],
      },
    });
  });
});
