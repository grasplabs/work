import { webAddressesIn } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import { describe, expect, it } from "vite-plus/test";

import type { McpServerTool, McpTool } from "../src/mcp.ts";
import {
  checkResourceScope,
  composioTool,
  hasSideEffect,
} from "../src/policy.ts";

// What connect takes a tool to be, as pure logic: a native connector's
// tool as its manifest declares it, a Composio server's as the admin's
// rule for it says, whatever the server declares.

const readMailbox: McpTool = {
  name: "mail.read",
  readOnly: true,
  resourceField: "mailbox",
  inputProperties: ["mailbox", "query", "sharedMailbox"],
};

const resource = "anna@acme.test";

/** The code a scope check refuses with, or "ok". */
const scope = (
  input: Record<string, Json>,
  tool: McpTool = readMailbox
): string => {
  try {
    checkResourceScope(resource, tool, input);
    return "ok";
  } catch (error) {
    return connectErrors.codeOf(error) ?? String(error);
  }
};

/** A Composio server's tool, as connect reads it: no hints at all. */
const serverTool: McpServerTool = {
  name: "mail.read",
  inputProperties: ["mailbox", "query", "sharedMailbox"],
  inputSchema: {},
};

describe("a tool", () => {
  it("is a read only when declared read-only", () => {
    const write = { ...readMailbox, readOnly: false };
    expect([
      hasSideEffect(readMailbox, false),
      hasSideEffect(write, false),
    ]).toStrictEqual([false, true]);
  });

  it("on a Composio server is what the admin's rule says", () => {
    const byName = composioTool(serverTool, {
      read: false,
      class: "change-company",
      resource: undefined,
    });
    const asRead = composioTool(serverTool, {
      read: true,
      class: "read-company",
      resource: "sharedMailbox",
    });
    expect([
      hasSideEffect(byName, false),
      byName.resourceField,
      hasSideEffect(asRead, false),
      asRead.resourceField,
    ]).toStrictEqual([true, undefined, false, "sharedMailbox"]);
  });

  it("is a side effect when a read of it visits a web address", () => {
    expect(hasSideEffect(readMailbox, true)).toBeTruthy();
  });
});

// Which web addresses a call names (the runtime's tool-rules.ts), with no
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

describe("a call for one resource", () => {
  it("goes through when the declared property names exactly that resource", () => {
    expect([
      scope({ mailbox: resource }),
      scope({ mailbox: resource, query: "invoices" }),
    ]).toStrictEqual(["ok", "ok"]);
  });

  it("is refused when the input reaches for another resource", () => {
    const escapes = [
      scope({ mailbox: "ceo@acme.test" }),
      scope({ mailbox: "Anna@acme.test" }),
      scope({}),
      // Another spelling of the property, or a second property naming a
      // resource that the tool's schema doesn't declare.
      scope({ mailbox: resource, Mailbox: "ceo@acme.test" }),
      scope({ mailbox: resource, mailbox_: "ceo@acme.test" }),
      scope({ mailbox: resource, owner: "ceo@acme.test" }),
    ];
    expect(escapes).toStrictEqual(
      escapes.map(() => "connect.resource_out_of_scope")
    );
  });

  it("is refused when the tool doesn't say plainly where its resource is", () => {
    const tools: McpTool[] = [
      { ...readMailbox, resourceField: undefined },
      { ...readMailbox, resourceField: "mailbox.address" },
      { ...readMailbox, resourceField: "mailbox[0]" },
      { ...readMailbox, resourceField: "folder" },
      { ...readMailbox, inputProperties: undefined },
    ];
    const refused = tools.map((tool) =>
      scope({ mailbox: resource, "mailbox.address": resource }, tool)
    );
    expect(refused).toStrictEqual(
      tools.map(() => "connect.resource_out_of_scope")
    );
  });

  it("is refused on a Composio tool whose rule names no resource", () => {
    const tool = composioTool(serverTool, {
      read: true,
      resource: undefined,
      class: "read-company",
    });
    expect(scope({ mailbox: resource }, tool)).toBe(
      "connect.resource_out_of_scope"
    );
  });

  it("goes through on a Composio tool held by the property its rule names", () => {
    const tool = composioTool(serverTool, {
      read: true,
      resource: "mailbox",
      class: "read-company",
    });
    expect([
      scope({ mailbox: resource }, tool),
      scope({ mailbox: "ceo@acme.test" }, tool),
    ]).toStrictEqual(["ok", "connect.resource_out_of_scope"]);
  });

  it("isn't restricted when the capability covers the whole connection", () => {
    expect(() => {
      checkResourceScope(null, readMailbox, { mailbox: "ceo@acme.test" });
    }).not.toThrow();
  });
});
