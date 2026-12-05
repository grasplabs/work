/**
 * The admin's own check of Cloudflare Access (threat model R19, CO1, CO5).
 * Access stands in front of the admin, but the Worker trusts nothing it
 * hasn't verified itself: every request must carry an Access JWT signed by
 * the team's keys, for the admin's application at its path, or it is
 * refused. `/mcp` has an application of its own, which outside MCP
 * clients sign in to: its tokens are taken there alone, and every other
 * path takes only the pages' application's, so an outside MCP client's
 * sign-in can't call a server function, open a page or a live socket.
 */
import "@tanstack/react-start/server-only";
import { devStaff, staffOfToken } from "@grasp-os/shared/deployer/access-token";
import type { AccessEnv, Staff } from "@grasp-os/shared/deployer/access-token";
import { loopbackHosts } from "@grasp-os/shared/router";

const assertionHeader = "cf-access-jwt-assertion";

/** Methods that change nothing, so a cross-site request can't abuse them. */
const safeMethods: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/**
 * Where TanStack Start serves server functions (its default base). Start
 * guards these against cross-site calls itself (src/start.ts).
 */
const serverFunctionBase = "/_serverFn/";

/** Where the admin's MCP is served (src/admin/mcp.ts). */
const mcpPath = "/mcp";

/**
 * Whether a request is an MCP client's call of the admin's MCP: a POST to
 * its path with a JSON body and no `Origin`. MCP clients send no `Origin`,
 * and a browser sends one on every POST, so no page elsewhere can make
 * one with a staff member's Access cookie; a browser's own POST from the
 * admin keeps its `Origin` and takes the rule below.
 */
const isMcpRequest = (request: Request, url: URL): boolean =>
  url.pathname === mcpPath &&
  request.method === "POST" &&
  request.headers.get("origin") === null &&
  (request.headers.get("content-type") ?? "")
    .toLowerCase()
    .startsWith("application/json");

/**
 * Whether a request could be a cross-site forgery (CSRF), on top of
 * Access's SameSite cookie: a non-GET request whose `Origin` isn't the
 * admin's own (a missing `Origin` counts as foreign; browsers send it on
 * every non-GET request), other than an MCP client's call. Server
 * functions are left to Start's own check (src/start.ts), which refuses
 * any call, GET included, a page elsewhere could make.
 */
const isForgeable = (request: Request): boolean => {
  const url = new URL(request.url);
  if (
    url.pathname.startsWith(serverFunctionBase) ||
    isMcpRequest(request, url)
  ) {
    return false;
  }
  return (
    !safeMethods.has(request.method) &&
    request.headers.get("origin") !== url.origin
  );
};

const forbidden = (): Response => new Response("Forbidden", { status: 403 });

/**
 * Wraps the admin's handler so it runs only for a verified staff member,
 * whom it's handed with their Access JWT, to forward where it's verified
 * again (the deployer's reads). Fails closed: without the Access settings
 * every request is refused.
 */
export const withAccess =
  (
    handler: (
      request: Request,
      staff: Staff,
      token: string
    ) => Promise<Response>
  ) =>
  async (
    request: Request,
    env: AccessEnv,
    /** Answers a verified request before the handler does, when it returns one. */
    first: () => Response | null = () => null
  ): Promise<Response> => {
    if (isForgeable(request)) {
      return forbidden();
    }
    // The development identity holds only for requests addressed to this
    // machine. Anywhere else the variable is misconfigured: refuse
    // everything rather than guess which check was meant.
    if (
      devStaff(env) !== null &&
      !loopbackHosts.has(new URL(request.url).hostname)
    ) {
      return forbidden();
    }
    const token = request.headers.get(assertionHeader) ?? "";
    const application =
      new URL(request.url).pathname === mcpPath ? "mcp" : "pages";
    const staff = await staffOfToken(token, env, [application]);
    if (staff === null) {
      return forbidden();
    }
    return first() ?? (await handler(request, staff, token));
  };
