// Threat model: a script or another chat reuses a grant, policy changes
// after offering the tool, parallel calls overspend, or an upstream response
// leaks a secret through redirects, unsafe links, errors or the audit log.
import { signWebGrant } from "@grasp-os/shared/capability";
import type { WebFreshness } from "@grasp-os/shared/capability";
import { env } from "cloudflare:workers";
import {
  afterEach,
  describe,
  beforeEach,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { fromDateFor } from "../src/web-search/linkup.ts";
import { auditEvents, connectWith } from "./connect.ts";

const { events } = auditEvents();
const configured = {
  DURABLE_OBJECT_JURISDICTION: "eu",
  RUNTIME_PROFILE: "cloudflare",
  LINKUP_PROCESSING_POLICY: "eu-zdr-approved",
  LINKUP_API_KEY: "test-search-key",
  WEB_SEARCH_DAILY_MILLIDOLLARS: "5",
};
const query = "public weather forecast";
const scope = {
  actor: "alice",
  agentId: "organization",
  workspace: "person:alice",
  chat: "chat-one",
  policyRevision: "eu-zdr-approved",
};
const request = async (
  now = Date.now(),
  queries: string[] = [query],
  freshness?: WebFreshness
) => {
  const input = {
    ...scope,
    queries,
    ...(freshness === undefined ? {} : { freshness }),
  };
  return {
    ...input,
    grant: await signWebGrant(env.CAPABILITY_SIGNING_KEY, input, now),
  };
};
describe("web search", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM web_search_usage").run();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requires hosted processing approval and an organization budget on every dispatch", async () => {
    const call = await request();
    for (const change of [
      { DURABLE_OBJECT_JURISDICTION: "" },
      { DURABLE_OBJECT_JURISDICTION: "fedramp" },
      {
        DURABLE_OBJECT_JURISDICTION: undefined,
        LINKUP_PROCESSING_POLICY: "standard",
      },
      { LINKUP_PROCESSING_POLICY: "" },
      { LINKUP_PROCESSING_POLICY: "standard" },
      { RUNTIME_PROFILE: "workerd" },
      { LINKUP_API_KEY: "" },
      { WEB_SEARCH_DAILY_MILLIDOLLARS: "0" },
    ]) {
      const connect = connectWith({ ...configured, ...change });
      // oxlint-disable-next-line no-await-in-loop -- check each deployment independently
      await expect(connect.webSearchPolicy()).resolves.toBeNull();
      // oxlint-disable-next-line no-await-in-loop -- same signed request against each deployment
      await expect(connect.webSearch(call)).rejects.toThrow(Error);
    }
    await expect(
      connectWith({
        ...configured,
        DURABLE_OBJECT_JURISDICTION: undefined,
      }).webSearchPolicy()
    ).resolves.toBe("eu-zdr-approved");
    await expect(
      connectWith({
        ...configured,
        DURABLE_OBJECT_JURISDICTION: "none",
        LINKUP_PROCESSING_POLICY: "standard",
      }).webSearchPolicy()
    ).resolves.toBe("standard");
  });

  it("rejects forged, stale, re-scoped and substituted calls before spending", async () => {
    const connect = connectWith({
      ...configured,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "50",
    });
    const call = await request();
    const freshCall = await request(Date.now(), [query], "day");
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected"));
    await Promise.all(
      [
        { ...call, grant: "invalid" },
        { ...call, grant: `${call.grant}a` },
        await request(Date.now() - 60_000),
        await request(Date.now(), ["a".repeat(501)]),
        await request(Date.now(), [" "]),
        await request(Date.now(), []),
        await request(Date.now(), ["one", "two", "three", "four"]),
        await request(Date.now(), ["Mark Rutte", "mark rutte "]),
        { ...call, actor: "bob" },
        { ...call, agentId: "another" },
        { ...call, chat: "other" },
        { ...call, workspace: "other" },
        { ...call, queries: ["another query"] },
        { ...call, freshness: "day" as const },
        { ...freshCall, freshness: "week" as const },
        { ...freshCall, freshness: undefined },
      ].map(async (invalid) => {
        await expect(connect.webSearch(invalid)).rejects.toThrow(Error);
      })
    );
    expect(http).not.toHaveBeenCalled();
    await expect(events()).resolves.toStrictEqual([]);
  });

  it("reserves once across competing calls, refunds refusals without permitting replay and audits only domains", async () => {
    const connect = connectWith(configured);
    const failed = await request();
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(query, { status: 429 }))
      .mockImplementation(
        async () =>
          await Promise.resolve(
            Response.json({
              results: [
                "https://docs.example.com/weather?city=test",
                "http://example.org",
                "https://user@example.com",
                "https://localhost",
                "https://metadata.goog./",
                "https://7f000001.nip.io./",
                "https://foo.localtest.me./",
                "https://localhost../",
                "https://docs..example.com/",
                "https://[::1]",
                "https://127.1",
                "https://10.0.0.1",
              ].map((url) => ({
                type: "text",
                url,
                name: "Weather",
                content: query,
              })),
            })
          )
      );
    await expect(connect.webSearch(failed)).rejects.toThrow(Error);
    await expect(connect.webSearch(failed)).rejects.toThrow(Error);
    const calls = await Promise.all([request(), request()]);
    const answers = await Promise.allSettled(
      calls.map(async (call) => await connect.webSearch(call))
    );
    expect(answers.filter((each) => each.status === "fulfilled")).toStrictEqual(
      [
        {
          status: "fulfilled",
          value: [
            {
              title: "Weather",
              url: "https://docs.example.com/weather?city=test",
              host: "docs.example.com",
              excerpt: query,
            },
          ],
        },
      ]
    );
    expect(http).toHaveBeenCalledTimes(2);
    await expect(events()).resolves.toContainEqual(
      expect.objectContaining({
        action: "web.search_failed",
        actor: {
          type: "agent",
          agentId: scope.agentId,
          onBehalfOf: scope.actor,
        },
        detail: { count: 0, queries: 1, chat: scope.chat },
        cost: { amount: 0, currency: "USD" },
      })
    );
  });

  it("sends a fixed Standard request and records only registrable domains, query count and costs", async () => {
    const http = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        results: [
          {
            name: "Weather",
            url: "https://docs.example.com/weather?city=test",
            type: "text",
            content: query,
            publishedDate: "2026-12-17",
          },
        ],
      })
    );
    const hits = await connectWith(configured).webSearch(await request());
    expect(hits).toStrictEqual([
      {
        title: "Weather",
        url: "https://docs.example.com/weather?city=test",
        host: "docs.example.com",
        excerpt: query,
        publishedAt: "2026-12-17",
      },
    ]);
    expect(http).toHaveBeenCalledWith(
      "https://api.linkup.so/v1/search",
      expect.objectContaining({
        redirect: "manual",
        body: JSON.stringify({
          q: query,
          depth: "standard",
          outputType: "searchResults",
          includeImages: false,
          maxResults: 5,
        }),
      })
    );
    const audit = await events();
    expect(audit[0]).toMatchObject({
      action: "web.search",
      cost: { amount: 0.005, currency: "USD" },
      actor: { type: "agent", agentId: scope.agentId, onBehalfOf: scope.actor },
      detail: {
        chat: scope.chat,
        count: 1,
        queries: 1,
        domain1: "example.com",
      },
    });
    expect(JSON.stringify(audit)).not.toMatch(new RegExp(`${query}|city`, "u"));
  });

  it.each([
    ["redirect", () => Response.redirect("https://example.com")],
    [
      "oversized body",
      () => Response.json({ results: [], padding: "x".repeat(65_536) }),
    ],
    ["bad JSON", () => new Response("{")],
    ["malformed results", () => Response.json({ results: null })],
    ["server failure", () => new Response(null, { status: 500 })],
    [
      "timeout",
      () => {
        throw new DOMException("Timed out", "TimeoutError");
      },
    ],
  ] as const)(
    "keeps the reservation after a possible charge (%s)",
    async (_, response) => {
      const connect = connectWith(configured);
      const http = vi
        .spyOn(globalThis, "fetch")
        .mockImplementationOnce(async () => await Promise.resolve(response()));
      await expect(connect.webSearch(await request())).rejects.toThrow(Error);
      await expect(connect.webSearchPolicy()).resolves.toBeNull();
      expect(http).toHaveBeenCalledOnce();
      await expect(events()).resolves.toMatchObject([
        { action: "web.search_failed", cost: { amount: 0.005 } },
      ]);
    }
  );

  it("limits the number and length of returned results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        results: Array.from({ length: 6 }, (_, index) => ({
          type: "text",
          url: `https://docs.example.com./page-${index}`,
          name: "A".repeat(201),
          content: "B".repeat(2001),
        })),
      })
    );
    const hits = await connectWith(configured).webSearch(
      await request(Date.now(), ["q".repeat(500)])
    );
    expect(hits).toHaveLength(5);
    expect(hits[0]).toStrictEqual({
      title: `${"A".repeat(199)}…`,
      excerpt: `${"B".repeat(1999)}…`,
      host: "docs.example.com",
      url: "https://docs.example.com/page-0",
    });
  });

  it("fans out parallel queries with freshness fromDate, interleaves, deduplicates and caps at 10 hits", async () => {
    const connect = connectWith({
      ...configured,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "15",
    });
    const queries = [
      "Mark Rutte news today",
      "Mark Rutte NAVO 17 december 2026",
      "Rutte NATO secretary general",
    ];
    const bodySchema = z.object({
      q: z.string(),
      fromDate: z.string().optional(),
    });
    const sharedUrls = [
      "https://nato.int/news/shared",
      "https://nato.int./news/shared#top",
      "https://nato.int/news/shared",
    ];
    const seenBodies: z.infer<typeof bodySchema>[] = [];
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const body = bodySchema.parse(JSON.parse(rawBody));
        seenBodies.push(body);
        const slot = queries.indexOf(body.q);
        return await Promise.resolve(
          Response.json({
            results: [
              // Shared duplicate across all 3 queries (with fragment & trailing dot variations)
              {
                type: "text",
                url: sharedUrls[slot] ?? "https://nato.int/news/shared",
                name: `Shared ${slot}`,
                content: `Shared content ${slot}`,
                publishedDate: "2026-12-17T14:30:00+01:00",
              },
              ...Array.from({ length: 4 }, (_, index) => ({
                type: "text",
                url: `https://outlet-${slot}.example.com/story-${index}`,
                name: `Q${slot} Story ${index}`,
                content: `Details ${slot}-${index}`,
                ...(index === 0 ? { date: "2026-12-17" } : {}),
                ...(index === 1 ? { publishedDate: "2026-02-31" } : {}),
                ...(index === 2 ? { date: "yesterday" } : {}),
              })),
            ],
          })
        );
      });
    const expectedFromDate = fromDateFor("day");
    const hits = await connect.webSearch(
      await request(Date.now(), queries, "day")
    );
    expect({
      fetchCalls: http.mock.calls.length,
      fromDates: seenBodies.map((body) => body.fromDate),
      totalHits: hits.length,
      firstHit: hits[0],
      interleavedTitles: hits.slice(1, 4).map((hit) => hit.title),
      dates: [hits[1]?.publishedAt, hits[4]?.publishedAt, hits[7]?.publishedAt],
    }).toStrictEqual({
      fetchCalls: 3,
      fromDates: [expectedFromDate, expectedFromDate, expectedFromDate],
      totalHits: 10,
      firstHit: {
        title: "Shared 0",
        url: "https://nato.int/news/shared",
        host: "nato.int",
        excerpt: "Shared content 0",
        publishedAt: "2026-12-17T13:30:00.000Z",
      },
      interleavedTitles: ["Q0 Story 0", "Q1 Story 0", "Q2 Story 0"],
      dates: ["2026-12-17", undefined, undefined],
    });
    await expect(connect.webSearchPolicy()).resolves.toBeNull();
    await expect(events()).resolves.toMatchObject([
      {
        action: "web.search",
        detail: { chat: scope.chat, count: 10, queries: 3 },
        cost: { amount: 0.015, currency: "USD" },
      },
    ]);
  });

  it("computes UTC fromDate for day, week and month", () => {
    const fixed = Date.UTC(2026, 11, 17, 0, 5, 0);
    expect(fromDateFor("day", fixed)).toBe("2026-12-16");
    expect(fromDateFor("week", fixed)).toBe("2026-12-10");
    expect(fromDateFor("month", fixed)).toBe("2026-11-17");
  });

  it("refunds only unbilled sub-queries and refuses batches that exceed remaining budget", async () => {
    const connect = connectWith({
      ...configured,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "15",
    });
    const queries = ["angle one", "angle two", "angle three"];
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              type: "text",
              url: "https://news.example.com/one",
              name: "Story one",
              content: "Fresh summary",
            },
          ],
        })
      )
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("server error", { status: 500 }));
    const hits = await connect.webSearch(await request(Date.now(), queries));
    expect({
      count: hits.length,
      title: hits[0]?.title,
      fetchCalls: http.mock.calls.length,
    }).toStrictEqual({
      count: 1,
      title: "Story one",
      fetchCalls: 3,
    });
    // 1 succeeded (5) + 1 429 unbilled (0) + 1 500 conservative (5) = 10 millidollars.
    await expect(events()).resolves.toMatchObject([
      {
        action: "web.search",
        detail: {
          chat: scope.chat,
          count: 1,
          queries: 3,
          domain1: "example.com",
        },
        cost: { amount: 0.01, currency: "USD" },
      },
    ]);
    // 5 millidollars remain: a 2-query batch (10) is refused before fetch, while a 1-query search fits.
    await expect(connect.webSearchPolicy()).resolves.toBe("eu-zdr-approved");
    await expect(
      connect.webSearch(await request(Date.now(), ["fits not", "too big"]))
    ).rejects.toThrow(Error);
    expect(http).toHaveBeenCalledTimes(3);
  });
});
