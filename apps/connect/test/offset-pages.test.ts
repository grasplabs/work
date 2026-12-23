import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { classesNow, outcome, someone } from "./connect.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, outputOf } from "./tool-calls.ts";

// Lists read by an offset and a limit, by a connector generated from a spec
// that documents them once for all its lists and declares them on one
// (fixtures/sample-tally, at most three items a page). The ways a walk of
// its pages could go wrong, or be made to:
//
// OP1  The vendor answers more items than it was asked for: it didn't page
//      as asked, so an offset after them may skip or repeat items.
// OP2  It answers fewer than it was asked for, and says there are more:
//      the page is the last that is asked for, whatever it says.
// OP3  It answers the same page however far on it is asked: the next
//      offset only grows, never repeats, and ends where numbers can't count.
// OP4  A caller asks for a negative, broken or huge offset or limit, to
//      make the vendor answer more than a page, or fail.
// OP5  It answers something that isn't a list where a list is, or no list.
// OP6  A tool that isn't a list is given an offset or a limit as one.

const host = "api.sample-tally.test";
const signedIn = { "x-tally-key": "a-tally-key" };

/** The vendor's entries: seven, so pages of three end with a short one. */
const entries = Array.from({ length: 7 }, (_, index) => ({ id: index + 1 }));

/** What the vendor answers instead, while a test sets it. */
let instead: ((url: URL) => Response) | undefined;

const count = (value: string | null, fallback: number): number =>
  value === null ? fallback : Number(value);

fakeProviders();

const internet = fakeInternet((request, url) => {
  if (
    url.hostname !== host ||
    request.headers.get("x-tally-key") !== signedIn["x-tally-key"]
  ) {
    return json({ message: "Unauthorized" }, 401);
  }
  if (instead !== undefined) {
    return instead(url);
  }
  if (url.pathname === "/v1/totals") {
    return json({ total: 7 });
  }
  if (url.pathname.startsWith("/v1/entries/")) {
    return json({ objects: [entries[0]] });
  }
  // A whole page as the API documents it: what is left from the offset,
  // at most the limit, at most three unless it is asked for fewer.
  const offset = count(url.searchParams.get("offset"), 0);
  const limit = count(url.searchParams.get("limit"), 3);
  return json({ objects: entries.slice(offset, offset + limit) });
});

/** The first page, however far on it is asked for. */
const same = () => json({ objects: entries.slice(0, 3) });

const answering = async <Answer>(
  answer: (url: URL) => Response,
  run: () => Promise<Answer>
): Promise<Answer> => {
  instead = answer;
  try {
    return await run();
  } finally {
    instead = undefined;
  }
};

const connect = async () => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-tally",
    scope: "shared",
    fields: { tally: "main", key: signedIn["x-tally-key"] },
  });
  internet.sent.length = 0;
  return { id: connectionId, person };
};

const page = z.object({
  items: z.array(z.object({ id: z.number() })),
  next: z.number().nullable(),
});

/** What left connect: each request's path and query. */
const sent = () => internet.sent.map(({ method, path }) => `${method} ${path}`);

describe("a list read by offset", () => {
  it("is walked to its end, each page asked for at the offset the one before answered, whether its operation declares the offset and limit or not", async () => {
    const connection = await connect();
    const walk = async (tool: string) => {
      const pages: z.infer<typeof page>[] = [];
      let input: Record<string, number> = {};
      for (const _page of [1, 2, 3]) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the one before
        const output = await outputOf(callTool(connection, tool, input));
        const answered = page.parse(output);
        pages.push(answered);
        if (answered.next === null) {
          break;
        }
        input = { offset: answered.next };
      }
      return pages;
    };
    const walked = {
      entries: await walk("entries.list"),
      accounts: await walk("accounts.list"),
    };
    const pages = [
      { items: entries.slice(0, 3), next: 3 },
      { items: entries.slice(3, 6), next: 6 },
      { items: entries.slice(6), next: null },
    ];
    expect({ walked, sent: sent() }).toStrictEqual({
      walked: { entries: pages, accounts: pages },
      sent: ["entries", "accounts"].flatMap((list) => [
        `GET /v1/${list}?offset=0&limit=3`,
        `GET /v1/${list}?offset=3&limit=3`,
        `GET /v1/${list}?offset=6&limit=3`,
      ]),
    });
  });

  it("walks a list whose last page is full to the empty page after it", async () => {
    const connection = await connect();
    const six = entries.slice(0, 6);
    const walked = await answering(
      (url) => {
        const offset = count(url.searchParams.get("offset"), 0);
        const limit = count(url.searchParams.get("limit"), 3);
        return json({ objects: six.slice(offset, offset + limit) });
      },
      async () => {
        const pages: z.infer<typeof page>[] = [];
        let offset: number | null = 0;
        for (const _page of [1, 2, 3, 4]) {
          if (offset === null) {
            break;
          }
          // oxlint-disable-next-line no-await-in-loop -- each page needs the one before
          const output = await outputOf(
            callTool(connection, "entries.list", { offset })
          );
          const answered = page.parse(output);
          pages.push(answered);
          offset = answered.next;
        }
        return pages;
      }
    );
    expect({ walked, sent: sent() }).toStrictEqual({
      walked: [
        { items: six.slice(0, 3), next: 3 },
        { items: six.slice(3), next: 6 },
        { items: [], next: null },
      ],
      sent: [0, 3, 6].map(
        (offset) => `GET /v1/entries?offset=${offset}&limit=3`
      ),
    });
  });

  it("asks for the limit the caller gives, and reads a page that holds it as full", async () => {
    const connection = await connect();
    const answered = await outputOf(
      callTool(connection, "entries.list", {
        offset: 5,
        limit: 1,
        booked: "2026-12-01",
      })
    );
    expect({ answered, sent: sent() }).toStrictEqual({
      answered: { items: [{ id: 6 }], next: 6 },
      sent: ["GET /v1/entries?booked=2026-12-01&offset=5&limit=1"],
    });
  });

  it("ends at a page that holds more than it asked for, or fewer, whatever the vendor says of more (OP1, OP2)", async () => {
    const connection = await connect();
    const list = async () =>
      await outputOf(callTool(connection, "entries.list", { offset: 3 }));
    const more = await answering(() => json({ objects: entries }), list);
    const fewer = await answering(
      () => json({ objects: entries.slice(3, 5), has_more: true, total: 7 }),
      list
    );
    const none = await answering(() => json({ objects: [] }), list);
    expect({ more, fewer, none }).toStrictEqual({
      more: { items: entries, next: null },
      fewer: { items: entries.slice(3, 5), next: null },
      none: { items: [], next: null },
    });
  });

  it("only moves on, however often the vendor answers the same page, and ends where an offset can't count (OP3)", async () => {
    const connection = await connect();
    const nexts = await answering(same, async () => {
      const found: unknown[] = [];
      let offset = 0;
      for (const _page of [1, 2, 3, 4]) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the one before
        const output = await outputOf(
          callTool(connection, "entries.list", { offset })
        );
        const { next } = page.parse(output);
        found.push(next);
        offset = next ?? offset;
      }
      return found;
    });
    const atTheEnd = await answering(same, async () =>
      page.parse(
        await outputOf(
          callTool(connection, "entries.list", {
            offset: Number.MAX_SAFE_INTEGER - 2,
          })
        )
      )
    );
    expect({ nexts, atTheEnd: atTheEnd.next }).toStrictEqual({
      nexts: [3, 6, 9, 12],
      atTheEnd: null,
    });
  });

  it("refuses an offset or a limit out of bounds, or not a whole number, before anything is sent (OP4)", async () => {
    const connection = await connect();
    const inputs: Record<string, number | string>[] = [
      { offset: -1 },
      { offset: 1.5 },
      { offset: Number.MAX_SAFE_INTEGER + 1 },
      { offset: "3" },
      { limit: 0 },
      { limit: 4 },
      { limit: -3 },
      { limit: 2.5 },
      { limit: 1_000_000 },
    ];
    const ends = await Promise.all(
      inputs.map(
        async (input) =>
          await outcome(callTool(connection, "entries.list", input))
      )
    );
    expect({ ends, sent: sent() }).toStrictEqual({
      ends: inputs.map(() => "connect.action_failed"),
      sent: [],
    });
  });

  it("fails as the vendor's answer, and no page, where the list isn't one or isn't there (OP5)", async () => {
    const connection = await connect();
    const list = async () =>
      await outcome(callTool(connection, "entries.list", {}));
    const ends = [
      await answering(() => json({ objects: "seven" }), list),
      await answering(() => json({ objects: [{ id: "one" }] }), list),
      await answering(() => json([{ id: 1 }]), list),
      await answering(() => new Response("seven"), list),
      // An answer with no list in it, an error answered with 200, is no
      // list: read as an empty last page, it would say there are none.
      await answering(() => json({}), list),
      await answering(() => json({ error: "maintenance" }), list),
    ];
    expect(ends).toStrictEqual(ends.map(() => "connect.action_failed"));
  });

  it("is the only kind of tool that takes an offset or a limit (OP6)", async () => {
    const connection = await connect();
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "sample-tally",
    });
    const given: [string, Record<string, number>][] = [
      ["entries.get", { id: 1, offset: 3 }],
      ["entries.get", { id: 1, limit: 1 }],
      ["totals.getTotals", { offset: 3 }],
    ];
    const refused = await Promise.all(
      given.map(
        async ([tool, input]) =>
          await outcome(callTool(connection, tool, input))
      )
    );
    expect({
      paged: tools
        .filter(({ inputs }) => inputs.includes("offset"))
        .map(({ name }) => name)
        .toSorted(),
      refused,
      sent: sent(),
    }).toStrictEqual({
      paged: ["accounts.list", "entries.list"],
      refused: refused.map(() => "connect.action_failed"),
      sent: [],
    });
  });
});
