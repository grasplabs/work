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
// call would then fail whole, losing what was read; and one that sends more
// requests than connect's isolate may, which fails it whole the same way.

const place = "owner@acme.test";

/** What Calendar was asked for, in order: the calendar's ID, then events'. */
let asked: string[] = [];

/** How far each event's answer moves the clock, in ms. */
let slowness = 0;

/** The connector's answer to a content read of `ids`. */
const contentRead = async (ids: readonly string[]): Promise<unknown> => {
  const response = await googleWorkspace.fetch(
    new Request("https://connector.internal/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: syncContentMethod,
        params: { name: "calendar", arguments: { calendarId: place }, ids },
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
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      asked.push(id);
      // The person's own entry for the calendar, read before any event.
      if (url.pathname.includes("/calendarList/")) {
        return await Promise.resolve(Response.json({ id, primary: true }));
      }
      // Calendar takes the read's whole time to answer an event.
      vi.setSystemTime(Date.now() + slowness);
      return await Promise.resolve(
        Response.json({
          id,
          status: "confirmed",
          summary: `Event ${id}`,
          start: { date: "2026-12-08" },
          end: { date: "2026-12-09" },
        })
      );
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    asked = [];
    slowness = 0;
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
              content: {
                type: "text",
                text: "Title: Event a\nStart: 2026-12-08\nEnd: 2026-12-09\n\n",
              },
            },
          ],
        },
      },
      asked: [place, "a"],
    });
  });

  it("reads at most 49 events a call, after the calendar's own entry, within the isolate's 50 requests", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `e${index}`);
    const answer = await contentRead(ids);
    expect({ answer, asked }).toMatchObject({
      answer: {
        result: { contents: ids.slice(0, 49).map((id) => ({ id })) },
      },
      asked: [place, ...ids.slice(0, 49)],
    });
  });
});
