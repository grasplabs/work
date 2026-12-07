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
// fail it whole, losing what was read; and one that sends more requests
// than connect's isolate may, which fails it whole the same way.

const deltaPath = "/v1.0/me/calendarView/delta";
const eventsPath = "/v1.0/me/events";

/** What Graph was asked for, in order: each request's path and query. */
let asked: string[] = [];

/** How far each answer of Graph's moves the clock, in ms. */
let slowness = 0;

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
      value: [eventOf(`e${at}`)],
      "@odata.nextLink": `https://graph.microsoft.com${deltaPath}?$skiptoken=${at + 1}`,
    });
  }
  if (url.pathname === eventsPath) {
    return Response.json({ value: [] });
  }
  const id = url.pathname.slice(eventsPath.length + 1);
  return Response.json(eventOf(id, `${id}-series`));
};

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
});
