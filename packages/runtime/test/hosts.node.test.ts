import { describe, expect, test } from "vite-plus/test";

import {
  filledHost,
  fitsTemplate,
  originHostOf,
  typedHostOf,
} from "../src/connector/hosts.ts";

// A host filled into a connector's template (connector/hosts.ts): what an
// admin types for it, what a vendor's token response names, and what
// connect's egress fills each request with. The ways it can lead
// somewhere else first: text a URL parser repairs into another host
// (userinfo, a port, a path, an escape, whitespace, a look-alike in
// another script); an address, or a name that leads to one (the
// machine's, a private network's, a cloud metadata service's, a wildcard
// DNS name); the platform's own hosts; and a host stored before any of
// this, which the egress must refuse as the boundary does.

const whole = "{host}";
const under = "{company}.books.example";

describe("a host as typed", () => {
  test.each([
    "erp.acme.example",
    "ERP.Acme.Example",
    "xn--80ak6aa92e.example",
    "a-b.acme.example",
  ])("%s is a bare host", (value) => {
    expect(typedHostOf(value)).toBe(value.toLowerCase());
  });

  test.each([
    // What a URL parser would repair, drop or re-encode.
    "https://erp.acme.example",
    "https:////erp.acme.example",
    "@erp.acme.example",
    ":@erp.acme.example",
    "user@erp.acme.example",
    "erp.acme.example:443",
    "erp.acme.example/",
    "erp.acme.example?",
    "erp.acme.example#",
    "erp.acme.example\\",
    "erp.acme\t.example",
    "erp.acme\n.example",
    " erp.acme.example",
    "erp%2eacme.example",
    "[::1]",
    // A look-alike in Cyrillic, which a parser turns into punycode.
    "erp.аcme.example",
    "erp.acme.example​",
    "",
    `${"a".repeat(250)}.com`,
  ])("%j is refused", (value) => {
    expect(typedHostOf(value)).toBeUndefined();
  });
});

describe("a host a token response names", () => {
  test.each(["https://Acme.books.example", "Acme.books.example"])(
    "%s is its bare host, in lower case",
    (value) => {
      expect(originHostOf(value)).toBe("acme.books.example");
    }
  );

  test.each([
    "http://acme.books.example",
    "https://acme.books.example/",
    "https://acme.books.example:8443",
    "https://u@acme.books.example",
    "https://acme%2ebooks.example",
  ])("%j is refused", (value) => {
    expect(originHostOf(value)).toBeUndefined();
  });
});

describe("a host filled into a template", () => {
  test.each([
    [whole, "erp.acme.example"],
    [under, "acme.books.example"],
  ])("%s takes %s", (template, host) => {
    expect(fitsTemplate(template, host)).toBeTruthy();
  });

  test.each([
    // Not one label under the template's fixed name.
    [under, "a.b.books.example"],
    [under, "books.example"],
    [under, "acme.books.example.evil.test"],
    // Addresses, in any notation a parser reads.
    [whole, "2130706433"],
    [whole, "0177.0.0.1"],
    [whole, "0x7f000001"],
    [whole, "127.0.0.1"],
    [whole, "[::1]"],
    // Names of the machine, a private network or a special use.
    [whole, "localhost"],
    [whole, "erp.localhost"],
    [whole, "erp.invalid"],
    [whole, "erp.local"],
    [whole, "erp.internal"],
    [whole, "erp.intranet"],
    [whole, "erp.lan"],
    [whole, "erp.home.arpa"],
    [whole, "erp.corp"],
    [whole, "erp.home"],
    // Cloud metadata services.
    [whole, "metadata.google.internal"],
    [whole, "metadata.goog"],
    [whole, "instance-data.ec2.internal"],
    // Names that carry an address for a wildcard DNS service.
    [whole, "169.254.169.254.nip.io"],
    [whole, "127.0.0.1.sslip.io"],
    [whole, "localtest.me"],
    [whole, "erp.lvh.me"],
    [whole, "169-254-169-254.attacker.example"],
    // The platform's own hosts, in either stage.
    [whole, "acme.joingrasp.app"],
    [whole, "acme.staging.joingrasp.app"],
    [whole, "joingrasp.app"],
    [whole, "x-acme.graspusercontent.com"],
    [whole, "x-acme.graspusercontent.dev"],
    [whole, "joingrasp.email"],
  ])("%s refuses %s", (template, host) => {
    expect(fitsTemplate(template, host)).toBeFalsy();
  });

  test("is refused by the egress as at the boundary, whatever was stored", () => {
    expect({
      fixed: filledHost("api.vendor.example", {}),
      fits: filledHost(whole, { [whole]: "erp.acme.example" }),
      local: filledHost(whole, { [whole]: "erp.localhost" }),
      metadata: filledHost(whole, { [whole]: "metadata.google.internal" }),
      wildcard: filledHost(whole, { [whole]: "10.0.0.1.nip.io" }),
      platform: filledHost(whole, { [whole]: "acme.joingrasp.app" }),
    }).toStrictEqual({
      fixed: "api.vendor.example",
      fits: "erp.acme.example",
      local: undefined,
      metadata: undefined,
      wildcard: undefined,
      platform: undefined,
    });
  });
});
