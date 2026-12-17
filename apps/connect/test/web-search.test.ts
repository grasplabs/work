// Threat model: a script or another chat reuses a grant, policy changes
// after offering the tool, parallel calls overspend, or an upstream response
// leaks a secret through redirects, unsafe links, errors or the audit log.
import { signWebGrant } from "@grasp-os/shared/capability";
import { env } from "cloudflare:workers";
import {
  afterEach,
  describe,
  beforeEach,
  expect,
  it,
  vi,
} from "vite-plus/test";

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
  workspace: "person:alice",
  chat: "chat-one",
  policyRevision: "eu-zdr-approved",
};
const request = async (now = Date.now()) => ({
  ...scope,
  query,
  grant: await signWebGrant(
    env.CAPABILITY_SIGNING_KEY,
    { ...scope, query },
    now
  ),
});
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
        DURABLE_OBJECT_JURISDICTION: "none",
        LINKUP_PROCESSING_POLICY: "standard",
      }).webSearchPolicy()
    ).resolves.toBe("standard");
  });

  it("rejects forged, stale, re-scoped and substituted calls before spending", async () => {
    const connect = connectWith(configured);
    const call = await request();
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected"));
    await Promise.all(
      [
        { ...call, grant: "invalid" },
        { ...call, grant: `${call.grant}a` },
        await request(Date.now() - 60_000),
        { ...call, actor: "bob" },
        { ...call, chat: "other" },
        { ...call, workspace: "other" },
        { ...call, query: "another query" },
      ].map(async (invalid) => {
        await expect(connect.webSearch(invalid)).rejects.toThrow(Error);
      })
    );
    expect(http).not.toHaveBeenCalled();
    await expect(events()).resolves.toStrictEqual([]);
  });

  it("reserves once across competing calls, refunds failures without permitting replay and audits only domains", async () => {
    const connect = connectWith(configured);
    const failed = await request();
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(query, { status: 500 }))
      .mockImplementation(
        async () =>
          await Promise.resolve(
            Response.json({
              results: [
                "https://docs.example.com/weather?city=test",
                "http://example.org",
                "https://user@example.com",
                "https://localhost",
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
  });

  it("sends a fixed Standard request and records only registrable domains and costs", async () => {
    const http = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        results: [
          {
            name: "Weather",
            url: "https://docs.example.com/weather?city=test",
            type: "text",
            content: query,
          },
        ],
      })
    );
    await connectWith(configured).webSearch(await request());
    expect(http).toHaveBeenCalledWith(
      "https://api.linkup.so/v1/search",
      expect.objectContaining({
        redirect: "manual",
        body: JSON.stringify({
          q: query,
          depth: "standard",
          outputType: "searchResults",
          includeImages: false,
        }),
      })
    );
    const audit = await events();
    expect(audit.map((each) => each.detail)).toStrictEqual([
      { count: 1, domain1: "example.com" },
    ]);
    expect(audit.map((each) => each.cost?.amount)).toStrictEqual([0.005]);
    expect(JSON.stringify(audit)).not.toContain(query);
    expect(JSON.stringify(audit)).not.toContain("city");
  });

  it("refuses redirects and oversized responses even when the JSON would parse", async () => {
    const connect = connectWith(configured);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.redirect("https://example.com"))
      .mockResolvedValueOnce(
        Response.json({ results: [], padding: "x".repeat(65_536) })
      );
    await expect(connect.webSearch(await request())).rejects.toThrow(Error);
    await expect(connect.webSearch(await request())).rejects.toThrow(Error);
  });
});
