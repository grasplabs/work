// A model could copy a private tool result into a public query, including
// after compaction, or try to send an address or token the person typed.
import { describe, expect, it } from "vite-plus/test";

import { queryGuard, offersWebSearch } from "../src/web-query.ts";

describe("web searches", () => {
  const read = [
    JSON.stringify({
      returned: {
        version: 3,
        email: "rowan@example.org",
        topics: ["ISO27001", "CVE-2026-12345", "GPT-5.5"],
        Nightfall: "The price of the office",
        company: "Acme signed with Nightingale for Project Janus",
      },
    }),
    '<recall run="one">\n{"returned":{"memories":[{"statement":"Talk to Callisto"}]}}\n</recall>',
    '<decided run="two">\n{"held":[{"output":{"name":"Calypso"}}]}\n</decided>',
  ];
  const allowed = (query: string, said = "Research Acme pricing") => {
    const matches = queryGuard(query, said);
    return matches !== "refuse" && (matches === "allow" || !read.some(matches));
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
});
