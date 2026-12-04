/**
 * The admin's Worker entry: TanStack Start's handler, behind the Access
 * check (src/access.ts). Every request the Worker sees, pages and server
 * functions alike, passes the check first; server code reads the verified
 * staff member from the request context. The built client files (JS, CSS)
 * are served before the Worker, behind Access at the edge only: they hold
 * nothing but the open-source app's code.
 *
 * The admin can have a hostname of its own (src/admin-host.ts). Its pages
 * are served from the root.
 *
 * The deploy pipeline is the deployer's, a Worker of its own, which the
 * admin reaches through its binding alone (src/deployer.ts).
 *
 * `/mcp` is the admin's MCP server for Grasp's staff (src/admin/mcp.ts),
 * behind the same Access check, as `/live` is, where staff's open pages
 * hear what changed (src/live.ts).
 */
import "@tanstack/react-start/server-only";
import type { Staff } from "@grasp-os/shared/deployer/access-token";
import handler from "@tanstack/react-start/server-entry";
import { env as workerEnv } from "cloudflare:workers";

import { withAccess } from "./access.ts";
import { adminHostRedirect } from "./admin-host.ts";
import { adminMcp, adminMcpPath } from "./admin/mcp.ts";
import { liveSocket, livePath } from "./live.ts";

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: { staff: Staff; accessToken: string } };
  }
}

const withStaff = withAccess(async (request, staff, accessToken) => {
  const { pathname } = new URL(request.url);
  if (pathname === adminMcpPath) {
    return await adminMcp(request, staff, accessToken, workerEnv);
  }
  if (pathname === livePath) {
    return await liveSocket(request);
  }
  return await handler.fetch(request, { context: { staff, accessToken } });
});

export default {
  // Past the Access check, a page may move to the admin's own hostname
  // (src/admin-host.ts), so nothing about it shows to anyone else.
  fetch: async (request: Request, env: Env) =>
    await withStaff(request, env, () => adminHostRedirect(request, env)),
} satisfies ExportedHandler<Env>;
