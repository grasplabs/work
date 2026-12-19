import googleWorkspace from "@grasp-os/connector-google-workspace";
import { syncContentMethod, syncPageLimits } from "@grasp-os/runtime/connector";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// The deadline of Google Calendar's content read for the Brain
// (calendar-items.ts): the connector's own server, called in this isolate
// so its clock is the test's, with Calendar mocked behind `fetch`. Connect's
// egress and the source's index aren't part of it: those are
// google-calendar-declared-sync.test.ts's. The ways it can go wrong: a read
// that goes on past its deadline, which connect's 30-second timeout on a
// call would then fail whole, losing what was read; one that sends more
// requests than connect's isolate may, which fails it whole the same way;
// one that reads on past what a read answers (`syncPageLimits
// .contentBytes`), holding events it can't answer; and one event too large
// to read failing every other event of the read, on every retry.

/**
 * What Calendar was asked for, in order: each event's ID, read from the
 * person's primary calendar by Google's keyword.
 */
let asked: string[] = [];

/** How far each event's answer moves the clock, in ms. */
let slowness = 0;

/** Events answered with a description of this many bytes, by ID. */
let described = new Map<string, number>();

/** Events whose answer is more than a check reads (`valueLimits.steps`). */
let tooComplex = new Set<string>();

/** The connector's answer to a content read of `ids`. */
const contentRead = async (ids: readonly string[]): Promise<unknown> => {
  const response = await googleWorkspace.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: syncContentMethod,
        params: { name: "calendar", arguments: {}, ids },
      }),
    })
  );
  return await response.json();
};

describe("reading the calendar's content for the Brain", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-07T09:00:00Z"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(new Request(input, init).url);
      const id = decodeURIComponent(
        url.pathname.replace("/calendar/v3/calendars/primary/events/", "")
      );
      asked.push(id);
      // Calendar takes the read's whole time to answer an event.
      vi.setSystemTime(Date.now() + slowness);
      return await Promise.resolve(
        Response.json({
          id,
          status: "confirmed",
          summary: `Event ${id}`,
          description: "x".repeat(described.get(id) ?? 0),
          start: { date: "2026-12-08" },
          end: { date: "2026-12-09" },
          attendees: tooComplex.has(id)
            ? Array.from({ length: 1_000_001 }, () => null)
            : [],
        })
      );
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    asked = [];
    slowness = 0;
    described = new Map();
    tooComplex = new Set();
  });

  it("stops at its deadline, answering what it read and leaving the rest for the Brain to ask again", async () => {
    slowness = syncPageLimits.millis;
    expect({
      answer: await contentRead(["a", "b", "c"]),
      asked,
    }).toStrictEqual({
      answer: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          resultType: "complete",
          contents: [
            {
              id: "a",
              about: {
                at: "2026-12-08T00:00:00.000Z",
                pending: false,
                title: "Event a",
                allDay: true,
                bodyLength: 0,
                end: "2026-12-09T00:00:00.000Z",
                html: true,
                attendees: [],
                organizer: null,
                myResponse: null,
                selfAuthored: false,
                location: null,
                joinUrl: null,
                eventUrl: null,
              },
              content: {
                type: "text",
                text: "Format: calendar-v2\nTitle: Event a\nStart: 2026-12-08\nEnd: 2026-12-09\n\n",
              },
            },
          ],
        },
      },
      asked: ["a"],
    });
  });

  it("reads as many events a call as it may ask for, the isolate's 50 requests, each from the person's primary calendar", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `e${index}`);
    const answer = await contentRead(ids);
    expect({ answer, asked }).toMatchObject({
      answer: {
        result: { contents: ids.slice(0, 50).map((id) => ({ id })) },
      },
      asked: ids.slice(0, 50),
    });
  });

  it("stops at the first event that doesn't fit what a read answers, and answers none for one that alone takes more", async () => {
    // Three of these fill a read but for a few bytes, so with "a" and "b"
    // the third, read, is left for the Brain to ask again, and "d" is never
    // read; "huge" alone takes more than a read answers.
    const third = Math.floor(syncPageLimits.contentBytes / 3);
    described = new Map([
      ["a", third],
      ["b", third],
      ["c", third],
      ["d", third],
      ["huge", syncPageLimits.contentBytes],
    ]);
    const filled = await contentRead(["a", "b", "c", "d"]);
    const filledAsked = asked;
    asked = [];
    const huge = await contentRead(["huge", "a"]);
    expect({
      filled,
      filledAsked,
      huge,
      hugeAsked: asked,
    }).toMatchObject({
      filled: { result: { contents: [{ id: "a" }, { id: "b" }] } },
      filledAsked: ["a", "b", "c"],
      huge: { result: { contents: [{ id: "huge", content: null }] } },
      hugeAsked: ["huge"],
    });
  });

  it("asks for no event once what is left of a read can't hold even an answer of none", async () => {
    // "a" fills the read but for 3 bytes, less than the 4 of `null`.
    const none = new TextEncoder().encode(JSON.stringify(null)).byteLength;
    const empty = new TextEncoder().encode(
      JSON.stringify({
        type: "text",
        text: "Format: calendar-v2\nTitle: Event a\nStart: 2026-12-08\nEnd: 2026-12-09\n\n",
      })
    ).byteLength;
    described = new Map([
      ["a", syncPageLimits.contentBytes - empty - (none - 1)],
    ]);
    const answer = await contentRead(["a", "b"]);
    expect({ answer, asked }).toMatchObject({
      answer: { result: { contents: [{ id: "a" }] } },
      asked: ["a"],
    });
  });

  it("answers none for an event too large to read, and reads the others", async () => {
    tooComplex = new Set(["many"]);
    await expect(contentRead(["a", "many", "b"])).resolves.toMatchObject({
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
