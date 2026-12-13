import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { fetchClientGrid } from "../src/admin/deployer-reads.ts";
import worker from "../src/server.ts";

mockAccess();

const adminHost = "admin.grasp.test";

/**
 * A request to the admin at `url`, as Access passes on a staff member's:
 * signed in to its MCP's application at `/mcp`, to its pages' elsewhere.
 */
const asStaff = async (url: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  const application = new URL(url).pathname === "/mcp" ? "mcp" : "pages";
  headers.set(
    "cf-access-jwt-assertion",
    await accessJwt("staff@grasp.test", { application })
  );
  return new Request(url, { ...init, headers });
};

/** How the admin answers `request`, on its own hostname. */
const answer = async (request: Request) =>
  await worker.fetch(request, { ...env, ADMIN_HOST: adminHost });

/** Where server function `fn` is served, as its build names it. */
const serverFnId = (
  fn: ((...args: never[]) => unknown) & { serverFnMeta?: { id: string } }
): string => fn.serverFnMeta?.id ?? "";

/** The nonce `response`'s policy lets inline scripts run with. */
const nonceOf = (response: Response): string =>
  /'nonce-(?<nonce>[^']+)'/u.exec(
    response.headers.get("content-security-policy") ?? ""
  )?.groups?.nonce ?? "";

/** The headers that keep a browser's hands off what the admin answers. */
const securityHeadersOf = (response: Response) => ({
  caching: response.headers.get("cache-control"),
  policy: response.headers
    .get("content-security-policy")
    ?.replace(nonceOf(response), "<nonce>"),
  sniffing: response.headers.get("x-content-type-options"),
  transport: response.headers.get("strict-transport-security"),
  referrer: response.headers.get("referrer-policy"),
  opener: response.headers.get("cross-origin-opener-policy"),
});

const secured = {
  caching: "no-store",
  policy: [
    "default-src 'self'",
    "script-src 'self' 'nonce-<nonce>'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  sniffing: "nosniff",
  transport: "max-age=31536000; includeSubDomains",
  referrer: "strict-origin-when-cross-origin",
  opener: "same-origin",
};

describe("the admin's security headers", () => {
  it("keep the page from being stored, framed, sniffed or sent over http, and let only its own scripts run", async () => {
    const [homeRequest, organizationsRequest] = await Promise.all([
      asStaff(`https://${adminHost}/`),
      asStaff(`https://${adminHost}/organizations`),
    ]);
    const [first, second] = await Promise.all([
      answer(homeRequest),
      answer(organizationsRequest),
    ]);
    expect(first.status).toBe(200);
    expect(securityHeadersOf(first)).toStrictEqual(secured);
    // Every inline script of the document carries this answer's nonce,
    // the page's own and the router's, and no other answer has it.
    const html = await first.text();
    const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>/gu)].map(
      ([tag]) => /\bnonce="(?<nonce>[^"]*)"/u.exec(tag)?.groups?.nonce
    );
    expect(inline.length).toBeGreaterThan(1);
    expect(new Set(inline)).toStrictEqual(new Set([nonceOf(first)]));
    expect(nonceOf(second)).not.toBe(nonceOf(first));
    await second.body?.cancel();
  });

  it("are on every other answer too: a server function's, the MCP's, a page moved to the admin's hostname, refusals and a failure", async () => {
    const id = serverFnId(fetchClientGrid);
    const [
      serverFnRequest,
      mcpRequest,
      movedPageRequest,
      liveRequest,
      missingServerFnRequest,
    ] = await Promise.all([
      asStaff(`https://${adminHost}/_serverFn/${id}`, {
        headers: {
          "x-tsr-serverFn": "true",
          "sec-fetch-site": "same-origin",
          accept: "application/json",
        },
      }),
      asStaff(`https://${adminHost}/mcp`),
      asStaff("https://ops.grasp.test/organizations"),
      asStaff(`https://${adminHost}/live`),
      asStaff(`https://${adminHost}/_serverFn/no-such-function`, {
        headers: {
          "x-tsr-serverFn": "true",
          "sec-fetch-site": "same-origin",
        },
      }),
    ]);
    const responses = await Promise.all([
      answer(serverFnRequest),
      answer(mcpRequest),
      answer(movedPageRequest),
      answer(new Request(`https://${adminHost}/`)),
      answer(liveRequest),
      answer(missingServerFnRequest),
    ]);
    const answers = await Promise.all(
      responses.map(async (response) => {
        await response.body?.cancel();
        return [response.status, securityHeadersOf(response)];
      })
    );
    expect(answers).toStrictEqual([
      [200, secured],
      [405, secured],
      [302, secured],
      [403, secured],
      [403, secured],
      [500, secured],
    ]);
  });

  it("ask for https only when they came over it, as a browser ignores it over http", async () => {
    const response = await worker.fetch(new Request("http://localhost/"), {
      ...env,
      DEV_ACCESS_EMAIL: "dev@grasp.test",
    });
    await response.body?.cancel();
    expect(securityHeadersOf(response)).toStrictEqual({
      ...secured,
      transport: null,
    });
  });
});
