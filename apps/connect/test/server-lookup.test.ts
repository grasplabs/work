import type { ServerSearch } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { auditEvents, connectWith, outcome, someone } from "./connect.ts";
import {
  addLinear,
  admin,
  dns,
  mcpInternet,
  sent,
  servers,
  signInServer,
} from "./mcp-connectors-harness.ts";

// An app's server looked for by its website (the threats are on
// src/server-lookup.ts): which addresses are asked and what counts as
// found, and the ways looking could be abused: by a member, with a text
// that is no company's domain, at a name that leads inside a network,
// through a redirect or another's metadata, by a server that never answers,
// and for an app that has a connector already.

mcpInternet();
const { events } = auditEvents();

const find = async (website: string, person = admin()): Promise<ServerSearch> =>
  await exports.default.findServer({ person, website });

/** The addresses asked, in order, DNS aside. */
const asked = (): string[] => sent.map(({ url }) => url);

/** Every request that left, the DNS lookups too. */
const requests = (): number => vi.mocked(globalThis.fetch).mock.calls.length;

/** What the log says of each search. */
const searches = async () => {
  const recorded = await events();
  return recorded.map(({ action, actor, detail }) => ({
    action,
    by: actor?.type,
    detail,
  }));
};

/** Stands a server up at `origin` that answers everything with `answer`. */
const everywhere = (origin: string, answer: () => Response): void => {
  dns.set(new URL(origin).hostname, ["34.120.10.4"]);
  servers.set(origin, answer);
};

/** What is found at a usual address whose server's metadata has `changes`. */
const foundWith = async (
  changes: Parameters<typeof signInServer>[1]
): Promise<ServerSearch["found"]> => {
  signInServer("https://mcp.example.com", changes);
  const { found } = await find("example.com");
  return found;
};

/** A server's answer to whoever has not signed in. */
const challenge = (header = "Bearer"): Response =>
  new Response(null, { status: 401, headers: { "www-authenticate": header } });

/**
 * Stands a host up at `origin` that asks for a sign-in at every path, and
 * whose one document of metadata, its origin's own, names `resource`.
 */
const signsInEverywhere = (origin: string, resource: string): void => {
  signInServer(origin, { path: "/", resource: { resource } });
  const root = servers.get(origin);
  servers.set(origin, async (request) => {
    const { pathname } = new URL(request.url);
    const answer = pathname.startsWith("/.well-known/")
      ? await root?.(request)
      : challenge();
    return answer ?? new Response("Not Found", { status: 404 });
  });
};

describe("an app's server, looked for by its website", () => {
  it("is found at the first usual address that has one, with where people sign in, and nothing is registered or kept", async () => {
    dns.set("login.example.net", ["34.120.10.5"]);
    signInServer("https://mcp.example.com", {
      resource: { resource_name: "Example for teams" },
      issuer: {
        authorization_endpoint: "https://login.example.net/authorize",
        registration_endpoint: "https://mcp.example.com/register",
      },
    });
    signInServer("https://api.example.com");

    const found = await find(" https://www.Example.com/ ");
    const { results } = await env.DB.prepare("SELECT id FROM connectors").all();

    expect({
      found,
      kept: results,
      asked: asked(),
      recorded: await searches(),
    }).toStrictEqual({
      found: {
        domain: "example.com",
        found: {
          url: "https://mcp.example.com/mcp",
          name: "Example for teams",
          signIn: "registers",
          tokenHost: "mcp.example.com",
          authorizationHost: "login.example.net",
        },
      },
      kept: [],
      asked: [
        "https://mcp.example.com/mcp",
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
        "https://mcp.example.com/.well-known/oauth-authorization-server",
      ],
      // Who asked, the domain and the address found: no word of the server's.
      recorded: [
        {
          action: "connector.looked_up",
          by: "person",
          detail: {
            host: "example.com",
            server: "https://mcp.example.com/mcp",
            signIn: "registers",
            outcome: "found",
          },
        },
      ],
    });
  });

  it("is looked for at three addresses, in turn, and nowhere else", async () => {
    dns.set("mcp.example.com", ["34.120.10.4"]);
    dns.set("api.example.com", ["34.120.10.4"]);
    const nowhere = await find("example.com");
    const all = asked();
    const last = signInServer("https://api.example.com");
    const atLast = await find("example.com");
    const root = signInServer("https://mcp.example.com", { path: "/" });
    const atRoot = await find("example.com");

    expect({
      nowhere,
      all,
      atLast: atLast.found?.url,
      atRoot: atRoot.found?.url,
    }).toStrictEqual({
      nowhere: { domain: "example.com", found: null },
      all: [
        "https://mcp.example.com/mcp",
        "https://mcp.example.com/",
        "https://api.example.com/mcp",
      ],
      atLast: last,
      atRoot: root,
    });
    await expect(searches()).resolves.toContainEqual({
      action: "connector.looked_up",
      by: "person",
      detail: { host: "example.com", outcome: "none" },
    });
  });

  it.each([
    { answers: "401 to everything", answer: () => challenge() },
    {
      answers: "200 to everything",
      answer: () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    },
    {
      answers: "a redirect to a server elsewhere",
      answer: () => Response.redirect("https://mcp.elsewhere.com/mcp", 307),
    },
    {
      answers: "metadata on another origin",
      answer: () =>
        challenge(
          'Bearer resource_metadata="https://mcp.elsewhere.com/.well-known/oauth-protected-resource/mcp"'
        ),
    },
  ])(
    "is not one that answers $answers, and no other host is asked",
    async ({ answer }) => {
      signInServer("https://mcp.elsewhere.com");
      everywhere("https://mcp.example.com", answer);
      everywhere("https://api.example.com", answer);

      const { found } = await find("example.com");

      expect({
        found,
        elsewhere: asked().filter((url) => url.includes("elsewhere")),
      }).toStrictEqual({ found: null, elsewhere: [] });
    }
  );

  it("is only one whose metadata names that exact address, with a sign-in Grasp can use on the public internet", async () => {
    dns.set("inside.example.net", ["10.0.0.7"]);

    expect({
      parent: await foundWith({
        resource: { resource: "https://mcp.example.com" },
      }),
      other: await foundWith({
        resource: { resource: "https://mcp.elsewhere.com/mcp" },
      }),
      unsafe: await foundWith({
        issuer: { code_challenge_methods_supported: ["plain"] },
      }),
      inside: await foundWith({
        resource: { authorization_servers: ["https://inside.example.net"] },
      }),
      askedInside: asked().filter((url) => url.includes("inside")),
    }).toStrictEqual({
      parent: null,
      other: null,
      unsafe: null,
      inside: null,
      askedInside: [],
    });
  });

  it("is not an address whose host names itself whole, though the one to add it by may", async () => {
    signsInEverywhere("https://api.example.com", "https://api.example.com");
    const { found: api } = await find("example.com");
    const typed = await exports.default.checkServer({
      person: admin(),
      url: "https://api.example.com/mcp",
    });
    // Its server is at its root, so that is where it is found.
    signsInEverywhere("https://mcp.example.com", "https://mcp.example.com");
    const { found: root } = await find("example.com");

    expect({ api, typed: typed.signIn, root: root?.url }).toStrictEqual({
      api: null,
      typed: "client",
      root: "https://mcp.example.com/",
    });
  });

  it.each([
    { leads: "a private address", records: ["10.0.0.7"] },
    { leads: "loopback", records: ["127.0.0.1"] },
    { leads: "a metadata service", records: ["169.254.169.254"] },
    {
      leads: "a private address beside a public one",
      records: { A: ["34.120.10.4"], AAAA: ["fd00::1"] },
    },
  ])(
    "is never asked at a name that leads to $leads, and still found at the next",
    async ({ records }) => {
      signInServer("https://mcp.example.com");
      dns.set("mcp.example.com", records);
      const next = signInServer("https://api.example.com");

      const { found } = await find("example.com");

      expect({
        found: found?.url,
        inside: asked().filter((url) => url.includes("mcp.example.com")),
      }).toStrictEqual({ found: next, inside: [] });
    }
  );

  it.each([
    "10.0.0.8",
    "1.1.1.1",
    "2130706433",
    "0x7f.1",
    "0177.0.0.1",
    "[::1]",
    "[::ffff:127.0.0.1]",
    "localhost",
    "foo.localhost",
    "intranet",
    "printer.local",
    "metadata.google.internal",
    "10.0.0.1.nip.io",
    "com",
    "co.uk",
    "vercel.app",
    "example.vercel.app",
    // The dot that may end a name hides no host's shared domain.
    "example.vercel.app.",
    // Two dots end no name, and would hide it from the list.
    "example.vercel.app..",
    "myorg.herokuapp.com..",
    "myorg.workers.dev..",
    "example.com..",
    "example..com",
    // No name a company can register has an underscore; a key may.
    "sk_live_abc.io",
    "sk_live_abc.vercel.app",
    // Not a top-level domain of the public internet.
    "example.test",
    // "exаmple.com" with a Cyrillic letter, as typed and in punycode.
    "exаmple.com",
    "xn--exmple-4nf.com",
  ])(
    "isn't looked for at %s, which is no company's own domain",
    async (website) => {
      await expect(outcome(find(website))).resolves.toBe(
        "connection.website_refused"
      );
      expect(requests()).toBe(0);
    }
  );

  it.each([
    "me@example.com",
    // In two parts, so no secret scanner takes it for a real one.
    ["https://me:secret", "example.com"].join("@"),
    "example.com:8443",
    "example.com/pricing",
    "example.com?to=elsewhere",
    "example.com#top",
    "ftp://example.com",
    "example .com",
    "",
    // Longer than a name may be.
    `${"a.".repeat(125)}com.com`,
  ])("isn't looked for at %j, which is no domain alone", async (website) => {
    await expect(outcome(find(website))).resolves.toBe("connection.invalid");
    expect(requests()).toBe(0);
  });

  it.each([
    // Under a suffix of the public list, a shared one too: that domain.
    { website: "exаmple.com", host: "xn--exmple-4nf.com" },
    { website: "a-key.example.vercel.app", host: "example.vercel.app" },
    { website: "10.0.0.1.nip.io", host: "nip.io" },
    { website: "10.0.0.8", host: "10.0.0.8" },
    { website: "https://[::1]/", host: "[::1]" },
    { website: "localhost", host: "localhost" },
    // Nothing of what may be a secret pasted into the wrong field: a key, a
    // token of three parts, a number the URL parser reads as an address.
    { website: "sk_live_AbCdEf0123456789", host: undefined },
    { website: "ghp_AbCdEf0123456789", host: undefined },
    { website: "aaa.bbb.ccc", host: undefined },
    { website: "sk_live_abc.io", host: undefined },
    { website: "sk_live_abc.vercel.app", host: undefined },
    {
      website: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
      host: undefined,
    },
    { website: "12345678", host: undefined },
    { website: "aaa.example.com..", host: undefined },
  ])(
    "records $host of $website, refused for an admin and a member",
    async ({ website, host }) => {
      const refused = [
        await outcome(find(website)),
        await outcome(find(website, someone("user"))),
      ];

      expect({ refused, recorded: await searches() }).toStrictEqual({
        refused: ["connection.website_refused", "role.forbidden"],
        recorded: ["connection.website_refused", "role.forbidden"].map(
          (reason) => ({
            action: "connector.looked_up",
            by: "person",
            detail: {
              ...(host !== undefined && { host }),
              outcome: "refused",
              reason,
            },
          })
        ),
      });
    }
  );

  it("is for admins alone, and a member's search is recorded with its domain", async () => {
    // What is under the domain is dropped, whatever it is.
    const member = await outcome(
      find("sk_live_abc.example.com", someone("user"))
    );

    expect({
      member,
      requests: requests(),
      recorded: await searches(),
    }).toStrictEqual({
      member: "role.forbidden",
      requests: 0,
      recorded: [
        {
          action: "connector.looked_up",
          by: "person",
          detail: {
            host: "example.com",
            outcome: "refused",
            reason: "role.forbidden",
          },
        },
      ],
    });
  });

  it("is the connector that is on its domain already, a built-in or one added, with nothing asked", async () => {
    // Added at an address the search itself would never ask.
    const url = signInServer("https://tools.example.com", {
      issuer: { registration_endpoint: "https://tools.example.com/register" },
    });
    const signsIn = servers.get("https://tools.example.com");
    servers.set("https://tools.example.com", async (request) =>
      new URL(request.url).pathname === "/register"
        ? Response.json({ client_id: "grasp" }, { status: 201 })
        : ((await signsIn?.(request)) ?? new Response(null, { status: 404 }))
    );
    const connector = await addLinear(admin(), url, "Example");
    vi.mocked(globalThis.fetch).mockClear();

    await expect(find("linear.app")).rejects.toMatchObject({
      code: "connection.connector_exists",
      details: { connector: "linear", name: "Linear" },
    });
    await expect(find("www.example.com")).rejects.toMatchObject({
      code: "connection.connector_exists",
      details: { connector, name: "Example" },
    });
    expect(requests()).toBe(0);
  });

  it("is given up on at one deadline for every address, with nothing asked after it", async () => {
    const deadlines: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const deadline = new AbortController();
      if (ms === 10_000) {
        deadlines.push(deadline);
      }
      return deadline.signal;
    });
    const { promise: reached, resolve: reach } = Promise.withResolvers<null>();
    signInServer("https://api.example.com");
    dns.set("mcp.example.com", ["34.120.10.4"]);
    servers.set("https://mcp.example.com", async (request) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      request.signal.addEventListener("abort", () => {
        reject(new Error("Aborted"));
      });
      reach(null);
      return await promise;
    });
    // In this test's own context, where its deadlines are the ones above.
    const search = connectWith({}).findServer({
      person: admin(),
      website: "example.com",
    });
    await reached;
    for (const deadline of deadlines) {
      deadline.abort();
    }

    await expect(search).resolves.toStrictEqual({
      domain: "example.com",
      found: null,
    });
    expect({ deadlines: deadlines.length, asked: asked() }).toStrictEqual({
      deadlines: 1,
      asked: ["https://mcp.example.com/mcp"],
    });
  });
});
