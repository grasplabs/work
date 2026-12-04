import { describe, expect, it } from "vite-plus/test";

import {
  companyNameOf,
  nameOfDomain,
  placeholderOrganizationName,
} from "../src/organization.ts";

describe("a domain's name", () => {
  it.each([
    ["noordkade.nl", "Noordkade"],
    ["acme.test", "Acme"],
    ["acme.co.uk", "Acme"],
    ["mail.acme.com", "Acme"],
    ["van-dijk.nl", "Van Dijk"],
    ["Bakkerij.NL", "Bakkerij"],
  ])("names %s %s", (domain, name) => {
    expect(nameOfDomain(domain)).toBe(name);
  });

  it.each(["", "localhost", "-.nl", "a_b.nl"])("names %j nothing", (domain) => {
    expect(nameOfDomain(domain)).toBeNull();
  });
});

describe("the company's name", () => {
  it("keeps a name the company gave", () => {
    expect(companyNameOf(" Noordkade Finance ", ["noordkade.nl"])).toBe(
      "Noordkade Finance"
    );
  });

  it("never shows the placeholder: the domain names it instead", () => {
    expect(companyNameOf(placeholderOrganizationName, ["acme.test"])).toBe(
      "Acme"
    );
    expect(companyNameOf("", ["acme.test"])).toBe("Acme");
  });

  it("takes the name staff gave the client before the domain's", () => {
    expect(
      companyNameOf(placeholderOrganizationName, ["joingrasp.com"], " Grasp ")
    ).toBe("Grasp");
    expect(
      companyNameOf("Noordkade Finance", ["noordkade.nl"], "Noordkade")
    ).toBe("Noordkade Finance");
  });

  it("is none when nothing gives a name", () => {
    expect(companyNameOf(placeholderOrganizationName, [])).toBeNull();
  });
});
