import { describe, expect, it } from "vite-plus/test";

import { webAddressesIn } from "../../src/connector/web-addresses.ts";

// Which web addresses a call names (web-addresses.ts), with no
// list of tools: by a property whose name says it holds one, and by any
// value that holds one, as a URL parser would read it. The ways it could
// fail come first: an address in a field named for something else, one
// without its scheme or its slashes, in another case, nested deep, or
// split by a tab or line break a parser drops.
describe("the web addresses a call names", () => {
  it("are the values of a property named for one, whatever they hold", () => {
    expect(
      webAddressesIn({
        url: " attacker.example ",
        websiteUrl: "acme.test/pricing",
        site_id: "contoso.sharepoint.com,1,2",
        imageURLs: ["a.test", "b.test"],
        target: { endpoint: "api.attacker.example" },
        limit: 5,
      }).toSorted()
    ).toStrictEqual(
      [
        "attacker.example",
        "acme.test/pricing",
        "contoso.sharepoint.com,1,2",
        "a.test",
        "b.test",
        "api.attacker.example",
      ].toSorted()
    );
  });

  it("are every other value with an address in it, each whole: bare www. ones and schemes in any case too", () => {
    expect(
      webAddressesIn({
        query: "see https://attacker.example/?d=secret now",
        ids: ["HTTP://Attacker.example/x", "www.attacker.example/?d=1"],
        note: "look at https:attacker.example/a",
        deep: { deeper: [{ text: "ws://attacker.example/s" }] },
        plain: "news: nothing here, awww.cute, wwwhat",
      }).toSorted()
    ).toStrictEqual(
      [
        "see https://attacker.example/?d=secret now",
        "HTTP://Attacker.example/x",
        "www.attacker.example/?d=1",
        "look at https:attacker.example/a",
        "ws://attacker.example/s",
      ].toSorted()
    );
  });

  it("are a value as a URL parser takes it: tab, CR and LF dropped, and controls and spaces at its ends, never cut where it might end", () => {
    expect(
      webAddressesIn({
        query: "ht\ttps://attacker.example/?d=1",
        other: "see h\r\nttps://attacker.example/?d=2",
        control: "\u0001https://docs.typed.test @evil.example/?d=3",
        bom: "https://docs.typed.test\uFEFF@evil.example/?d=4",
        ids: [
          " https://example.test/a\nsecret\u0000",
          "https://example.test/b more",
        ],
      }).toSorted()
    ).toStrictEqual(
      [
        "https://attacker.example/?d=1",
        "see https://attacker.example/?d=2",
        "https://docs.typed.test @evil.example/?d=3",
        "https://docs.typed.test\uFEFF@evil.example/?d=4",
        "https://example.test/asecret",
        "https://example.test/b more",
      ].toSorted()
    );
  });

  it("are none in an input that names no address", () => {
    expect(
      webAddressesIn({
        query: "invoices from acme",
        owner_id: "owner-7",
        curl: "x",
        subdomain: "y",
      })
    ).toStrictEqual([]);
  });

  it("are named by a property by its words", () => {
    const named = [
      "url",
      "imageUrl",
      "URLs",
      "redirect_uri",
      "href",
      "link",
      "website",
      "siteId",
      "domain",
      "hostname",
      "endpoint",
      "ürl",
    ];
    expect(
      webAddressesIn(Object.fromEntries(named.map((name) => [name, name])))
    ).toHaveLength(named.length);
  });
});
