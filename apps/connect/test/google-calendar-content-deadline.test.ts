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
// google-calendar-declared-sync.test.ts's. The way it can go wrong: a read
// that goes on past its deadline, which connect's 30-second timeout on a
// call would then fail whole, losing what was read.

const place = "owner@acme.test";

/** The events Calendar was asked for, in order. */
let asked: string[] = [];

describe("reading the calendar's content for the Brain", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-07T09:00:00Z"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(new Request(input, init).url);
      const id = url.pathname.split("/").at(-1) ?? "";
      asked.push(id);
      // Calendar takes the read's whole time to answer the first event.
      vi.setSystemTime(Date.now() + syncPageLimits.millis);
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
  });

  it("stops at its deadline, answering what it read and leaving the rest for the Brain to ask again", async () => {
    const response = await googleWorkspace.fetch(
      new Request("https://connector.internal/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: syncContentMethod,
          params: {
            name: "calendar",
            arguments: { calendarId: place },
            ids: ["a", "b", "c"],
          },
        }),
      })
    );
    expect({ answer: await response.json(), asked }).toStrictEqual({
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
      asked: ["a"],
    });
  });
});
