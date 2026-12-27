import { directoryErrors } from "@grasp-os/shared/directory";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { asFetchAnswers } from "./redirects.ts";

// Which Entra tenant a domain belongs to, asked of Microsoft's public
// OpenID discovery for core's onboarding, which pins another account's
// connection to it (src/directory/tenant-discovery.ts). The ways it can fail,
// tried here, Microsoft faked at the fetch:
//
// - A domain that isn't one steering the request elsewhere: another path
//   on Microsoft's host, or another host.
// - A redirect followed to wherever it points.
// - An issuer on another host, or with no tenant's id, read as a tenant.
// - A tenant that is no organization's (personal Microsoft accounts', as a
//   consumer mail domain's discovery names it) taken as the company's.
// - Microsoft not answering, or not with JSON, failing in a way core
//   can't tell the admin about.

const tenant = "8c0f2f3e-6b1a-4a7e-9d2b-3f4e5a6b7c8d";

/** The requests that left connect, as Microsoft gets them. */
const asked: { url: string; redirect: string }[] = [];

/** Microsoft answering every request with `answer`, given the domain asked of. */
const microsoftAnswers = (answer: (domain: string) => Response) => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    asked.push({ url: request.url, redirect: request.redirect });
    return await asFetchAnswers(request, () =>
      answer(new URL(request.url).pathname.split("/")[1] ?? "")
    );
  });
};

/** The code the lookup of `domain` failed with, or the tenant it found. */
const lookUp = async (domain: unknown): Promise<string> => {
  const looking = exports.default.microsoftTenant(domain);
  try {
    return await looking;
  } catch (error) {
    return directoryErrors.codeOf(error) ?? String(error);
  }
};

const discovery = (issuer: string): Response =>
  Response.json({ issuer, token_endpoint: `${issuer}/token` });

describe("finding a domain's Entra tenant", () => {
  afterEach(() => {
    asked.length = 0;
    vi.restoreAllMocks();
  });

  it("asks Microsoft's discovery for the domain alone, and reads the tenant from its issuer", async () => {
    microsoftAnswers(() =>
      discovery(`https://login.microsoftonline.com/${tenant}/v2.0`)
    );
    expect({
      found: await lookUp(" Acme.Test "),
      asked,
    }).toStrictEqual({
      found: tenant,
      asked: [
        {
          url: "https://login.microsoftonline.com/acme.test/v2.0/.well-known/openid-configuration",
          redirect: "manual",
        },
      ],
    });
  });

  it("refuses what isn't a domain without asking anyone", async () => {
    microsoftAnswers(() =>
      discovery(`https://login.microsoftonline.com/${tenant}/v2.0`)
    );
    const refused = await Promise.all(
      [
        "not a domain",
        "acme.test/../../common",
        "evil.test#",
        "someone@acme.test",
        "evil.test:443",
        "",
        null,
        42,
      ].map(lookUp)
    );
    expect({ refused, asked }).toStrictEqual({
      refused: Array.from({ length: 8 }, () => "directory.invalid"),
      asked: [],
    });
  });

  it("follows no redirect, and reads no tenant from another host's issuer, an answer that isn't one, or the issuer of personal accounts", async () => {
    const answers: Record<string, () => Response> = {
      "redirect.test": () =>
        new Response(null, {
          status: 302,
          headers: {
            location: `https://evil.test/${tenant}/v2.0/.well-known/openid-configuration`,
          },
        }),
      "unknown.test": () =>
        Response.json({ error: "invalid_tenant" }, { status: 400 }),
      "elsewhere.test": () => discovery(`https://evil.test/${tenant}/v2.0`),
      "common.test": () =>
        discovery("https://login.microsoftonline.com/common/v2.0"),
      "page.test": () => new Response("<html>not JSON</html>"),
      "personal.test": () =>
        discovery(
          "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0"
        ),
    };
    microsoftAnswers((domain) =>
      (answers[domain] ?? (() => new Response(null, { status: 500 })))()
    );
    const found = await Promise.all(Object.keys(answers).map(lookUp));
    expect({
      found,
      hosts: new Set(asked.map(({ url }) => new URL(url).host)),
    }).toStrictEqual({
      found: Array.from({ length: 6 }, () => "directory.unknown_domain"),
      hosts: new Set(["login.microsoftonline.com"]),
    });
  });

  it("says Microsoft didn't answer when the request fails", async () => {
    microsoftAnswers(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    await expect(lookUp("acme.test")).resolves.toBe(
      "directory.provider_failed"
    );
  });
});
