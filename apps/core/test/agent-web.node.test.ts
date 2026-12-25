// A model could copy a private tool result into a public query, including
// after compaction, or try to send an address or token the person typed.
import { webSourceSchema } from "@grasp-os/shared/chat";
import { describe, expect, it } from "vite-plus/test";

import {
  batchQueryGuard,
  connectedLabelsOf,
  groundedQueries,
  offersWebSearch,
  opaqueAddress,
  queryGuard,
  queryRefusal,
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
      (matches === "allow" ||
        read.every((entry) => matches(entry).length === 0))
    );
  };

  const batch = (
    queries: readonly string[],
    said = "Research Acme pricing",
    options?: { gone: boolean }
  ) => {
    const guarded = batchQueryGuard(queries, said);
    for (const entry of read) {
      guarded.look(entry, options);
    }
    return { passed: guarded.passed(), refused: guarded.refused() };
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
      expect(typeof guard === "function" && guard(result)).toContain(term);
      expect(queryGuard(term, term)).toBe("allow");
    }
  });

  it("ignores common name words but matches distinctive names even without accents", () => {
    const readNames = JSON.stringify([
      { name: "The Finance Team" },
      { name: "Pricing tracker" },
      { name: "rené" },
    ]);
    const copies = (query: string, value = readNames) => {
      const match = queryGuard(query, "Look this up");
      return typeof match === "function" && match(value).length > 0;
    };
    expect(copies("the pricing")).toBeFalsy();
    expect(copies("finance")).toBeTruthy();
    expect(copies("Rene")).toBeTruthy();
    expect(copies("Rene", "Contact René today")).toBeTruthy();
    expect(copies("pricing", JSON.stringify({ id: "pricing" }))).toBeTruthy();
  });

  it("requires every word and symbol in each query to come from the latest message", () => {
    const said = "Now check the pricing for Ａttio－2027 and Attio's plans";
    expect(
      groundedQueries(
        ["pricing for Attio", "ATTIO-2027", "Attio's plans", "Attio Attio"],
        said
      )
    ).toBeTruthy();
    expect(groundedQueries([], said)).toBeFalsy();
    for (const added of [
      "Notion",
      "2028",
      "🔥",
      "news",
      "Attio the a of an to",
      "pricing the the",
      "Attio Attio Attio",
      "pricing pricing",
      "pricing.",
      "pricing,",
      "「pricing」",
      "pricing--",
      "pricing’",
      "＂pricing＂",
    ]) {
      expect(groundedQueries(["Attio pricing", added], said)).toBeFalsy();
    }
  });

  it("guards each query of a batch by itself, before trimming and case-insensitive deduplication", () => {
    const news = "Mark Rutte news today";
    expect(
      batch([`  ${news} `, "mark rutte news today", "Mark Rutte NAVO"])
    ).toStrictEqual({ passed: [news, "Mark Rutte NAVO"], refused: [] });
    expect(
      [
        [news, "Nightingale revenue"],
        [news, "a@b.com"],
        [news, "   "],
        [news, `   ${"a".repeat(498)}`],
        // An opaque token beside an earlier duplicate in lower case.
        ["uy67l0axxe590d1nokghk8vz", "uY67l0aXXe590D1nokGHK8vZ"],
        // One that is opaque by its case alone.
        ["aabbccddeeffgghhiijj", "aAbBcCdDeEfFgGhHiIjJ"],
        ["one", "two", "three", "four"],
        [],
      ].map((queries) => batch(queries))
    ).toStrictEqual([
      { passed: [news], refused: [["Nightingale"]] },
      { passed: [news], refused: [[]] },
      { passed: [news], refused: [[]] },
      { passed: [news], refused: [[]] },
      { passed: [], refused: [[], []] },
      { passed: [], refused: [[]] },
      { passed: [], refused: [[], [], [], []] },
      { passed: [], refused: [] },
    ]);
  });

  it("names every copied word as the query has it, and none of what was read", () => {
    const [words = []] = batch(["nightingale CALLISTÒ office lease"]).refused;
    expect(words).toStrictEqual(["nightingale", "CALLISTÒ"]);
    const refusal = queryRefusal([words]);
    expect(refusal).toContain('"nightingale", "CALLISTÒ"');
    expect(refusal).not.toMatch(/Acme|Janus|Notion|lease|Callisto|read/u);
    // Beside one that is refused without a name, both are told.
    expect(queryRefusal([words, []])).toMatch(
      /^Refused for words .*Search only the public part\./u
    );
    // Two ordinary words that stand together in a read are named together.
    const phrase = queryGuard("Copper thistle prices", "Look this up");
    expect(
      typeof phrase === "function" && phrase("The code is copper thistle.")
    ).toStrictEqual(["Copper thistle"]);
  });

  it("refuses without a name what the model is shown no more, an address, a number or an identifier", () => {
    const gone = batch(["Nightingale revenue"], undefined, { gone: true });
    expect(gone).toStrictEqual({ passed: [], refused: [[]] });
    // A number that was read silences the name beside it too.
    const numbered = batchQueryGuard(["Nightingale XY91"], "Look this up");
    numbered.look("Ask Nightingale for room XY91.");
    expect(numbered.refused()).toStrictEqual([[]]);
    for (const { refused } of [
      gone,
      batch(["rowan@acmecorp.com"]),
      batch(["AB-4912"]),
      batch(["uY67l0aXXe590D1nokGHK8vZ"]),
    ]) {
      expect(queryRefusal(refused)).toBe(
        "Search only the public part. Leave out personal details, identifiers and anything read from tools or the Brain."
      );
    }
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

  it("allows names from an approved routine brief while still refusing untyped identifiers and opaque tokens", () => {
    const brief =
      "Each morning check Nightfall, AC-98231, 123456789, a9f4c2e8b1d073659284 and 550e8400-e29b-41d4-a716-446655440000.";
    const typed = "Follow our competitors every day at eight.";

    expect(queryGuard("Nightfall", brief, typed)).toBe("allow");
    const withCommon = queryGuard("Nightfall pricing", brief, typed);
    expect(
      typeof withCommon === "function" &&
        read.every((entry) => withCommon(entry).length === 0)
    ).toBeTruthy();
    const named = batchQueryGuard(["Nightfall"], brief, typed);
    expect({ reads: named.reads, passed: named.passed() }).toStrictEqual({
      reads: false,
      passed: ["Nightfall"],
    });
    for (const query of [
      "AC-98231 status",
      "123456789 invoice",
      "a9f4c2e8b1d073659284",
      "550e8400-e29b-41d4-a716-446655440000",
    ]) {
      expect(queryGuard(query, brief, typed)).toBe("refuse");
      expect(batchQueryGuard([query], brief, typed).refused()).toStrictEqual([
        [],
      ]);
    }
    expect(queryGuard("AC-98231", brief, "Check AC-98231")).toBe("allow");
  });

  it.each([
    "https://app.example.com/in/9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c",
    "https://app.example.com/open?t=Ab3cD4eF5_gH6iJ7kL8-mN9oP0qR1",
    "https://example.com/wp-login.php?action=rp&key=Ab3cD4eF5gH6iJ7kL8mN&login=ann",
    // By the name of a value, written in any way.
    "https://app.example.com/?token=k9mP2xQ7",
    "https://app.example.com/?lang=nl&reset_token=abc",
    "https://app.example.com/?utm_source=mail&accessToken=abc",
    "https://app.example.com/open%3Ftoken%3Dabc",
    // By the step it stands behind, whatever stands around that.
    "https://app.example.com/verify/0b5d2bd2-7b07-402d-8a1f-9c3e5d7b1a2f",
    "https://app.example.com/password-reset/0b5d2bd2-7b07-402d-8a1f-9c3e5d7b1a2f",
    "https://app.example.com/verifyEmail?c=0b5d2bd2-7b07-402d-8a1f-9c3e5d7b1a2f",
    "https://app.example.com/verify.php?code=0b5d2bd2-7b07-402d-8a1f-9c3e5d7b1a2f",
    "https://app.example.com/verify?utm_source=email&code=k9mP2xQ7vL4n",
    "https://app.example.com/magic/k9mP2xQ7vL4nR8wT",
    "https://app.example.com/confirm-email?c=ABC-1x2_Yz9-Qw8eR7",
    "https://app.example.com/login?code=4%2F0AeaYSHB-x9Kq2Lm7",
    // By the token itself: one word beside it is no title.
    "https://app.example.com/in/tok_9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c",
    "https://files.example.com/dl/9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c.pdf",
  ])("takes %s for a link that signs in or confirms something", (address) => {
    expect(opaqueAddress(address)).toBeTruthy();
  });

  it.each([
    "https://news.example.com/economie/6301234/prijzen-stijgen-met-10-procent-in-2026.html",
    "https://news.example.com/article/ai-act-europe-0e5c1bd2a2b5f2d9e1a0f3c4b5d6e7f8",
    "https://news.example.com/ai-act?utm_source=x&fbclid=IwZXh0bgNhZW0CMTEAAR0x9Kq2Lm7Tz3Rw8Vb1Nc5Yd",
    "https://jobs.example.com/acme/0b5d2bd2-7b07-402d-8a1f-9c3e5d7b1a2f/apply",
    "https://shop.example.com/p/HP-ProBook-450-G10-i5-1335U-16GB-512GB-SSD-W11P",
    "https://shop.example.com/nl/p/9300000155123456/?color=oak&page=2",
    "https://docs.example.com/rest/pulls?apiVersion=2026-11-28",
    "https://hotel.example.com/nl/ann.html?checkin=2026-12-28&checkout=2026-12-30",
    "https://fr.example.com/wiki/Pr%C3%A9sentation_g%C3%A9n%C3%A9rale",
    "https://de.example.com/wiki/Kraftfahrzeughaftpflichtversicherung",
    "https://help.example.com/reset/how-do-i-reset-my-password?lang=nl",
    "https://help.example.com/password-reset/how-to-reset-it",
    "https://news.example.com/2026/12/20/ai-act/?guce_referrer_sig=AQAAAKk3Lm9Qr2Tv7Wz5Bc1Df4Gh",
    "https://de.example.com/suche?guenstig=1&seite=2",
    "https://example.com/blog/what-is-a-token",
  ])("takes %s for an ordinary page", (address) => {
    expect(opaqueAddress(address)).toBeFalsy();
  });
});
