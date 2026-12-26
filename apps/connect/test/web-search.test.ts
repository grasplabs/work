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

import { pruneWebSearchUsage } from "../src/web-search/index.ts";
import { fromDateFor } from "../src/web-search/linkup.ts";
import { auditEvents, connectWith } from "./connect.ts";
import { asFetchAnswers } from "./redirects.ts";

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
const standard = {
  ...configured,
  DURABLE_OBJECT_JURISDICTION: "none",
  LINKUP_PROCESSING_POLICY: "standard",
};
const openRequest = async (url: string) => {
  const input = { ...scope, policyRevision: "standard", url };
  return {
    ...input,
    grant: await signWebGrant(env.CAPABILITY_SIGNING_KEY, input),
  };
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
    const http = vi.spyOn(globalThis, "fetch");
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
    expect(http).not.toHaveBeenCalled();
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

  it("forgets the searches of days before yesterday, whose spend nothing reads", async () => {
    const day = Math.floor(Date.now() / 86_400_000);
    await env.DB.batch(
      [day, day - 1, day - 2].map((at) =>
        env.DB.prepare("INSERT INTO web_search_usage VALUES (?, ?, 5)").bind(
          `search-${day - at}`,
          at
        )
      )
    );
    await pruneWebSearchUsage(env);
    const { results } = await env.DB.prepare(
      "SELECT request_id AS id FROM web_search_usage ORDER BY id"
    ).all();
    expect(results).toStrictEqual([{ id: "search-0" }, { id: "search-1" }]);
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

  it("sends a Fast request with maxTokensPerSnippet, parses publishedAt primarily and records only registrable domains, query count and costs", async () => {
    const fixedNow = Date.UTC(2026, 11, 17, 12, 0, 0);
    vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const http = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        results: [
          {
            name: "Weather",
            url: "https://docs.example.com/weather?city=test",
            type: "text",
            content: query,
            publishedAt: "2026-12-17T08:00:00Z",
            publishedDate: "2026-12-15",
            date: "2026-12-14",
            favicon: "https://docs.example.com/favicon.ico#dark",
          },
          // An icon it can't fetch, or none, costs no page.
          ...["https://10.0.0.1/icon.png", "", 7].map((favicon, index) => ({
            name: "Other",
            url: `https://docs.example.com/other-${index}`,
            type: "text",
            content: query,
            favicon,
          })),
        ],
      })
    );
    const hits = await connectWith(configured).webSearch(
      await request(fixedNow)
    );
    expect(hits).toStrictEqual([
      {
        title: "Weather",
        url: "https://docs.example.com/weather?city=test",
        host: "docs.example.com",
        excerpt: query,
        publishedAt: "2026-12-17T08:00:00.000Z",
        icon: "https://docs.example.com/favicon.ico",
      },
      ...[0, 1, 2].map((index) => ({
        title: "Other",
        url: `https://docs.example.com/other-${index}`,
        host: "docs.example.com",
        excerpt: query,
      })),
    ]);
    expect(timeoutSpy).toHaveBeenCalledWith(3000);
    expect(http).toHaveBeenCalledWith(
      "https://api.linkup.so/v1/search",
      expect.objectContaining({
        redirect: "manual",
        body: JSON.stringify({
          q: query,
          depth: "fast",
          outputType: "searchResults",
          includeImages: false,
          maxResults: 6,
          maxTokensPerSnippet: 300,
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
        count: 4,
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
        .mockImplementation(
          async (input, init) =>
            await asFetchAnswers(new Request(input, init), response)
        );
      await expect(connect.webSearch(await request())).rejects.toThrow(Error);
      await expect(connect.webSearchPolicy()).resolves.toBeNull();
      expect(http).toHaveBeenCalledOnce();
      await expect(events()).resolves.toMatchObject([
        { action: "web.search_failed", cost: { amount: 0.005 } },
      ]);
    }
  );

  it("limits single-query batches to 6 hits and clips excerpts to 1200 chars at clean boundaries", async () => {
    const sentenceBody = `${"Alpha beta gamma. ".repeat(62)}Final kept sentence. Trailing words that push this past the twelve hundred character safety cap.`;
    const wordBody = `${"word ".repeat(235)}antidisestablishmentarianism extra tail`;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        results: [
          {
            type: "text",
            url: "https://docs.example.com./page-0",
            name: "A".repeat(201),
            content: "B".repeat(1201),
          },
          {
            type: "text",
            url: "https://docs.example.com./page-1",
            name: "Sentence clipped",
            content: sentenceBody,
          },
          {
            type: "text",
            url: "https://docs.example.com./page-2",
            name: "Word clipped",
            content: wordBody,
          },
          ...Array.from({ length: 5 }, (_, index) => ({
            type: "text",
            url: `https://docs.example.com./page-${index + 3}`,
            name: `Page ${index + 3}`,
            content: "Short body",
          })),
        ],
      })
    );
    const hits = await connectWith(configured).webSearch(
      await request(Date.now(), ["q".repeat(500)])
    );
    expect({
      count: hits.length,
      first: hits[0],
      sentenceWithinLimit: (hits[1]?.excerpt.length ?? 0) <= 1200,
      sentenceClipped: (hits[1]?.excerpt ?? "").endsWith(
        "Final kept sentence.…"
      ),
      wordWithinLimit: (hits[2]?.excerpt.length ?? 0) <= 1200,
      wordClipped: (hits[2]?.excerpt ?? "").endsWith("word…"),
      wordWhole: !(hits[2]?.excerpt.includes("antidis") ?? true),
    }).toStrictEqual({
      count: 6,
      first: {
        title: `${"A".repeat(199)}…`,
        excerpt: `${"B".repeat(1199)}…`,
        host: "docs.example.com",
        url: "https://docs.example.com/page-0",
      },
      sentenceWithinLimit: true,
      sentenceClipped: true,
      wordWithinLimit: true,
      wordClipped: true,
      wordWhole: true,
    });
  });

  it("fans out parallel queries with depth fast, maxResults 5, freshness fromDate, interleaves, deduplicates and caps at 8 hits", async () => {
    const connect = connectWith({
      ...configured,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "15",
    });
    const queries = [
      "Mark Rutte news today",
      "Mark Rutte NAVO",
      "Rutte NATO secretary general",
    ];
    const bodySchema = z.object({
      q: z.string(),
      depth: z.string(),
      maxResults: z.number(),
      maxTokensPerSnippet: z.number(),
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
                publishedAt: "2026-12-17T14:30:00+01:00",
                publishedDate: "2026-12-10",
              },
              ...Array.from({ length: 4 }, (_, index) => ({
                type: "text",
                url: `https://outlet-${slot}.example.com/story-${index}`,
                name: `Q${slot} Story ${index}`,
                content: `Details ${slot}-${index}`,
                ...(index === 0 && slot === 0
                  ? { publishedDate: "2026-12-17" }
                  : {}),
                ...(index === 0 && slot === 1 ? { date: "2026-12-16" } : {}),
                ...(index === 1 ? { publishedAt: "2026-02-31" } : {}),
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
      depths: seenBodies.map((body) => body.depth),
      maxResults: seenBodies.map((body) => body.maxResults),
      maxTokensPerSnippet: seenBodies.map((body) => body.maxTokensPerSnippet),
      fromDates: seenBodies.map((body) => body.fromDate),
      totalHits: hits.length,
      firstHit: hits[0],
      interleavedTitles: hits.slice(1, 4).map((hit) => hit.title),
      dates: [hits[1]?.publishedAt, hits[2]?.publishedAt, hits[4]?.publishedAt],
    }).toStrictEqual({
      fetchCalls: 3,
      depths: ["fast", "fast", "fast"],
      maxResults: [5, 5, 5],
      maxTokensPerSnippet: [300, 300, 300],
      fromDates: [expectedFromDate, expectedFromDate, expectedFromDate],
      totalHits: 8,
      firstHit: {
        title: "Shared 0",
        url: "https://nato.int/news/shared",
        host: "nato.int",
        excerpt: "Shared content 0",
        publishedAt: "2026-12-17T13:30:00.000Z",
      },
      interleavedTitles: ["Q0 Story 0", "Q1 Story 0", "Q2 Story 0"],
      dates: ["2026-12-17", "2026-12-16", undefined],
    });
    await expect(connect.webSearchPolicy()).resolves.toBeNull();
    await expect(events()).resolves.toMatchObject([
      {
        action: "web.search",
        detail: { chat: scope.chat, count: 8, queries: 3 },
        cost: { amount: 0.015, currency: "USD" },
      },
    ]);
  });

  it("uses maxResults 5 per query and caps merged hits at 8 for 2-query batches", async () => {
    const connect = connectWith({
      ...configured,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "10",
    });
    const seenMaxResults: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed = z
        .object({ q: z.string(), maxResults: z.number() })
        .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      seenMaxResults.push(parsed.maxResults);
      return await Promise.resolve(
        Response.json({
          results: Array.from({ length: 6 }, (_, index) => ({
            type: "text",
            url: `https://two-${parsed.q.replaceAll(/\s+/gu, "-")}.example.com/item-${index}`,
            name: `${parsed.q} #${index}`,
            content: `Body ${index}`,
          })),
        })
      );
    });
    const hits = await connect.webSearch(
      await request(Date.now(), ["english news", "dutch news"])
    );
    expect(seenMaxResults).toStrictEqual([5, 5]);
    expect(hits).toHaveLength(8);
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

  it("opens one page as text without its pictures and addresses, cut at a fair length, and audits its domain and cost alone", async () => {
    const http = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        markdown: `![logo](https://x.example/l.png)\n# Prices\n[Business](https://x.example/?q=(a)) is 29 euros. See https://x.example/more now.\n${"a".repeat(30_000)}`,
        favicon: "https://docs.example.com/favicon.ico",
      })
    );
    const page = await connectWith(standard).webOpen(
      await openRequest("https://docs.example.com/pricing#top")
    );
    expect({ ...page, text: page.text.slice(0, 44) }).toStrictEqual({
      url: "https://docs.example.com/pricing",
      host: "docs.example.com",
      title: "Prices",
      text: "# Prices\nBusiness is 29 euros. See  now.\naaa",
      length: 30_041,
    });
    expect(page.text).toHaveLength(20_000);
    expect(http).toHaveBeenCalledExactlyOnceWith(
      "https://api.linkup.so/v1/fetch",
      expect.objectContaining({
        redirect: "manual",
        body: JSON.stringify({
          url: "https://docs.example.com/pricing",
          renderJs: true,
        }),
      })
    );
    const audit = await events();
    expect(audit).toMatchObject([
      {
        action: "web.open",
        detail: { chat: scope.chat, count: 1, domain1: "example.com" },
        cost: { amount: 0.005, currency: "USD" },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("pricing");
  });

  it("opens no page for a search's grant, twice for one grant, at an address that isn't public or under terms that may not cover it", async () => {
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => await Promise.resolve(Response.json({ markdown: "Hello" }))
      );
    const connect = connectWith({
      ...standard,
      WEB_SEARCH_DAILY_MILLIDOLLARS: "50",
    });
    const good = await openRequest("https://docs.example.com/");
    const search = await request();
    const eu = { ...scope, url: good.url };
    const pageGrant = await signWebGrant(env.CAPABILITY_SIGNING_KEY, eu);
    await Promise.all(
      [
        connectWith(configured).webOpen({ ...eu, grant: pageGrant }),
        // Nor does a page's grant search.
        connectWith(configured).webSearch({ ...search, grant: pageGrant }),
      ].map(async (asked) => {
        await expect(asked).rejects.toThrow(Error);
      })
    );
    await Promise.all(
      [
        { ...good, grant: search.grant },
        { ...good, url: "https://docs.example.com/other" },
        ...(await Promise.all(
          [
            "http://docs.example.com/",
            "https://docs.example.com:8443/",
            "https://user@docs.example.com/",
            "https://127.0.0.1/",
            "https://169.254.169.254/",
            "https://1.1.1.1/",
            "https://acme.joingrasp.app/",
            "https://[::1]/",
            "https://db.internal/",
            "https://localhost./",
          ].map(openRequest)
        )),
      ].map(async (invalid) => {
        await expect(connect.webOpen(invalid)).rejects.toThrow(Error);
      })
    );
    expect(http).not.toHaveBeenCalled();
    await expect(connect.webOpen(good)).resolves.toMatchObject({
      title: "docs.example.com",
      text: "Hello",
    });
    await expect(connect.webOpen(good)).rejects.toThrow(Error);
    expect(http).toHaveBeenCalledOnce();
  });

  it.each([
    ["a page Linkup refuses", () => new Response(null, { status: 400 }), 0],
    ["a page without text", () => Response.json({ markdown: " " }), 0.005],
    [
      "a page too large to read",
      () => Response.json({ markdown: "x".repeat(1024 * 1024) }),
      0.005,
    ],
  ] as const)(
    "says only that it failed for %s",
    async (_, response, amount) => {
      vi.spyOn(globalThis, "fetch").mockImplementationOnce(
        async () => await Promise.resolve(response())
      );
      await expect(
        connectWith(standard).webOpen(
          await openRequest("https://docs.example.com/")
        )
      ).rejects.toThrow(Error);
      await expect(events()).resolves.toMatchObject([
        { action: "web.open_failed", detail: { count: 0 }, cost: { amount } },
      ]);
    }
  );
});
