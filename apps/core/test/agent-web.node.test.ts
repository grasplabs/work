// A model could copy a private tool result into a public query, including
// after compaction, or try to send an address or token the person typed.
import { describe, expect, it } from "vite-plus/test";

import { queryGuard, offersWebSearch } from "../src/web-query.ts";

describe("web searches", () => {
  it("searches only public terms, allowing terms the person used independently", () => {
    const said = "Research Acme pricing";
    const read = ["Acme signed with Nightingale for Project Janus"];
    const allowed = (query: string) => {
      const matches = queryGuard(query, said);
      return matches !== null && !read.some(matches);
    };
    expect(allowed("Acme pricing")).toBeTruthy();
    for (const query of [
      "NightINGALE pricing",
      "project Janus",
      "a@b.com",
      "a＠b.com",
      "sk-9Aea128732211abc",
      "123456789",
      "AB-4912",
      "name%40example.org",
      "3ccd22a3-4543-469f-92e9-e4b915b74c8d",
      "private\u200Bvalue",
    ]) {
      expect(allowed(query)).toBeFalsy();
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
});
