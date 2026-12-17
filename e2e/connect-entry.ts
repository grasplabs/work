import { logoDomainOf } from "../apps/connect/src/logo-dev.ts";
/**
 * Connect as the e2e stack runs it (e2e/connect-config.ts names this file as
 * its `main`): connect itself, unchanged (apps/connect/src/index.ts), with
 * Linear's MCP server beside it, connect's own faithful fake
 * (apps/connect/test/linear-mcp-fake.ts), at Linear's origin, which the
 * built-in Linear serves, at the copy's (`linearCopyOrigin`), which an admin
 * adds by its URL, and where a search by an app's website finds one
 * (`linearFoundOrigin`), so a person connects either without any request
 * leaving the machine: requests to those origins, and the DNS lookups of
 * their names, are answered here, in connect's own isolate; so are those to
 * the websites of the built-ins' vendors, for their logos, which have none
 * here; every other request goes out as it would. A person's approval comes
 * back as e2e/linear-consent.ts describes. Never deployed: no deployment's
 * connect has this entry.
 */
import {
  linearCopyOrigin,
  linearMcpFake,
  linearOrigin,
} from "../apps/connect/test/linear-mcp-fake.ts";
import { vendorServers } from "../apps/connect/vendor-servers.ts";
import { linearFoundOrigin } from "../apps/core/test/linear-service.ts";
import { consentedUrlOf } from "./linear-consent.ts";

/** Each fake by its origin. */
const fakes = new Map(
  [linearOrigin, linearCopyOrigin, linearFoundOrigin].map((origin) => [
    origin,
    linearMcpFake(origin),
  ])
);

/** Where connect asks DNS (apps/connect/src/mcp-discovery.ts). */
const dnsResolverHost = "cloudflare-dns.com";

/** Their names, which resolve to a public address. */
const linearHosts = new Set(
  [...fakes.keys()].map((origin) => new URL(origin).hostname)
);

/**
 * `request` as Linear's token endpoint is to take it: a code the test
 * gave as the person's approval (e2e/linear-consent.ts) is redeemed as the
 * code the fake issues once it approves the request the code carries.
 */
const consented = async (request: Request): Promise<Request> => {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/token") {
    return request;
  }
  const form = new URLSearchParams(await request.clone().text());
  const authorizationUrl = consentedUrlOf(form.get("code") ?? "");
  if (authorizationUrl === undefined) {
    return request;
  }
  const fake = fakes.get(new URL(authorizationUrl).origin);
  if (fake === undefined) {
    return request;
  }
  form.set("code", fake.consent(authorizationUrl).code);
  return new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: form.toString(),
  });
};

/**
 * The websites connect asks for the built-ins' logos (its src/logos.ts,
 * without logo.dev's key here): no page showing the catalog reaches them.
 */
const logoSites = new Set(
  vendorServers.flatMap((server) => {
    const domain = logoDomainOf(server);
    return domain === undefined ? [] : [`https://${domain}`];
  })
);

const outward = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const fake = fakes.get(url.origin);
  if (fake !== undefined) {
    return await fake.handle(await consented(new Request(input, init)));
  }
  if (logoSites.has(url.origin)) {
    return new Response(null, { status: 404 });
  }
  const name = url.searchParams.get("name") ?? "";
  if (url.hostname === dnsResolverHost && linearHosts.has(name)) {
    const type = url.searchParams.get("type") === "AAAA" ? 28 : 1;
    return Response.json({
      Status: 0,
      Answer: type === 1 ? [{ name, type, TTL: 60, data: "34.120.10.1" }] : [],
    });
  }
  return await outward(input, init);
};

// Every export wrangler.jsonc binds, as apps/connect/src/index.ts has
// them, by name (`export *` is a barrel the linter refuses).
export {
  CallWrites,
  Clock,
  ConnectorEgress,
  default,
  SyncIndex,
} from "../apps/connect/src/index.ts";
