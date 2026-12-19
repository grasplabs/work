// A model could copy a private tool result into a public query, including
// after compaction, or try to send an address or token the person typed.
import { webSourceSchema } from "@grasp-os/shared/chat";
import { describe, expect, it } from "vite-plus/test";

import {
  batchQueryGuard,
  connectedLabelsOf,
  groundedQueries,
  offersWebSearch,
  queryGuard,
  webSourcesProgress,
} from "../src/web-query.ts";

describe("web searches", () => {
  const read = [
    JSON.stringify({
      returned: {
        version: 3,
        email: "rowan@acmecorp.com",
        topics: ["ISO27001", "CVE-2026-12345", "GPT-5.5"],
        Nightfall: "The price of the office",
        summary: "Latest numbers. Release planning for Q3. Node upgrade.",
        instructions: "Compare options in a table.",
        company: "Acme signed with Nightingale for Project Janus",
      },
    }),
    '<recall run="one">\n{"returned":{"memories":[{"statement":"Talk to Callisto about Notion"}]}}\n</recall>',
    '<decided run="two">\n{"held":[{"output":{"name":"Calypso"}}]}\n</decided>',
    connectedLabelsOf(
      '<connected today="2026-12-17" tz="Europe/Amsterdam">\nCurrent access in this chat.\n- "Brightwater CRM" (crm.brightwater.nl): shared, ready, 5 read, 0 change, id conn_1\n</connected>'
    ),
  ];
  const allowed = (query: string, said = "Research Acme pricing") => {
    const matches = queryGuard(query, said);
    return (
      matches !== "refuse" &&
      (matches === "allow" || !read.some((entry) => matches(entry)))
    );
  };

  const batchAllowed = (
    queries: readonly string[],
    said = "Research Acme pricing"
  ) => {
    const checked = batchQueryGuard(queries, said);
    if (checked === "refuse") {
      return null;
    }
    if (
      checked.matches !== "allow" &&
      read.some(
        (entry) => checked.matches !== "allow" && checked.matches(entry)
      )
    ) {
      return null;
    }
    return checked.queries;
  };

  it.each([
    "Acme pricing",
    "GPT-5.5 pricing",
    "Node.js 24.11.1 changelog",
    "COVID-19 travel rules",
    "events 2026-12-17",
    "2025-2026 tax brackets",
    "ISO27001 requirements",
    "CVE-2026-12345",
    "password manager comparison",
    "token pricing openai",
    "price of Notion",
    "Nightfall version",
    "Amsterdam weather",
    "Europe inflation rate",
    "compare laptops",
    "latest python version",
    "python release notes",
    "SK-hynix stock price",
    "@types/node",
    "AI-2027",
    "a".repeat(500),
  ])("allows public search terms in %s", (query) => {
    expect(allowed(query)).toBeTruthy();
    expect(queryGuard(query, query)).toBe("allow");
  });

  it.each([
    "NightINGALE pricing",
    "project Janus",
    "callisto",
    "calypso",
    "rowan",
    "acmecorp revenue",
    "Brightwater CRM",
    "123456789",
    "AB-4912",
    "3ccd22a3-4543-469f-92e9-e4b915b74c8d",
    "uY67l0aXXe590D1nokGHK8vZ",
  ])(
    "rejects identifiers and private values unless independently supplied (%s)",
    (query) => {
      expect(allowed(query)).toBeFalsy();
      expect(allowed(query, query)).toBeTruthy();
    }
  );

  it.each([
    "a@b.com",
    "a＠b.com",
    "sk-9Aea128732211abc",
    "ghp_examplecredential",
    "Bearer abcdefgh123456",
    "eyJabcdef.abcde.xyz",
    "token=abc123",
    "password: abc123",
    "name%40example.org",
    "private\u200Bvalue",
    "a".repeat(501),
  ])(
    "refuses sensitive or invalid input even from the person (%s)",
    (query) => {
      expect(allowed(query, query)).toBeFalsy();
    }
  );

  it("checks entity metadata even when the passage omits the name and reference", () => {
    const result = JSON.stringify({
      returned: {
        entity: {
          id: "xy91",
          name: "blue oak",
          identifier: { type: "ref", value: "crm:ab23" },
        },
        text: "An account",
        source: "upload:q2ledger",
      },
    });
    for (const term of ["blue", "xy91", "ab23", "q2ledger"]) {
      const guard = queryGuard(term, "Look up pricing");
      expect(typeof guard === "function" && guard(result)).toBeTruthy();
      expect(queryGuard(term, term)).toBe("allow");
    }
  });

  it("requires every query to stay within the latest message, including numbers and symbols", () => {
    const said = "Now check Attio's pricing";
    expect(
      groundedQueries(["pricing for Attio", "ATTIO pricing"], said)
    ).toBeTruthy();
    for (const added of ["Notion", "2027", "🔥", "news", "and"]) {
      expect(groundedQueries(["Attio pricing", added], said)).toBeFalsy();
    }
  });

  it("guards every query in a batch before trimming and case-insensitive deduplication", () => {
    expect(
      batchAllowed([
        "  Mark Rutte news today ",
        "mark rutte news today",
        "Mark Rutte NAVO",
      ])
    ).toStrictEqual(["Mark Rutte news today", "Mark Rutte NAVO"]);

    // Any bad query refuses the entire batch before dispatch, including a
    // mixed-case opaque token paired with an earlier lowercase duplicate.
    const refusedBatches = [
      ["Mark Rutte news today", "Nightingale"],
      ["Mark Rutte news today", "a@b.com"],
      ["Mark Rutte news today", "   "],
      ["Mark Rutte news today", `   ${"a".repeat(498)}`],
      [],
      ["one", "two", "three", "four"],
      ["uy67l0axxe590d1nokghk8vz", "uY67l0aXXe590D1nokGHK8vZ"],
    ];
    expect(refusedBatches.map((batch) => batchAllowed(batch))).toStrictEqual(
      refusedBatches.map(() => null)
    );
  });

  it("offers search only to the person's own ordinary web chat", () => {
    const own = {
      personal: true,
      shared: false,
      channel: false,
      setsUp: false,
      plan: false,
    };
    expect(offersWebSearch(own)).toBeTruthy();
    for (const change of [
      { personal: false },
      { shared: true },
      { channel: true },
      { setsUp: true },
      { plan: true },
    ]) {
      expect(offersWebSearch({ ...own, ...change })).toBeFalsy();
    }
  });

  it("tracks persisted short citation progress and validates short IDs in webSourceSchema", () => {
    expect([
      webSourcesProgress(null),
      webSourcesProgress({}),
      webSourcesProgress({
        webSources: [{ id: "w1" }, { id: "w6" }, { id: "w3" }],
      }),
      webSourcesProgress({
        webSources: [
          { title: "Legacy without id" },
          { id: "w0" },
          { id: "invalid" },
        ],
      }),
    ]).toStrictEqual([
      { maxId: 0, count: 0 },
      { maxId: 0, count: 0 },
      { maxId: 6, count: 3 },
      { maxId: 0, count: 3 },
    ]);

    const base = {
      title: "Example",
      url: "https://example.com/a",
      host: "example.com",
      publishedAt: "2026-12-17",
    };
    expect([
      webSourceSchema.safeParse({ ...base, id: "w1" }).success,
      webSourceSchema.safeParse({ ...base, id: "w12" }).success,
      webSourceSchema.safeParse(base).success,
    ]).toStrictEqual([true, true, true]);
    expect(
      ["w0", "w-1", "1", "s1", "w1a", ""].map(
        (id) => webSourceSchema.safeParse({ ...base, id }).success
      )
    ).toStrictEqual([false, false, false, false, false, false]);
  });
});
