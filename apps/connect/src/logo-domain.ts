import type { McpManifest } from "@grasp-os/runtime/connector";
import { publicDomainOf } from "@grasp-os/shared/public-domain";

/**
 * Logo.dev receives only the server's registrable domain by the Public
 * Suffix List's ICANN section (`acme-mna.mcp.vendor.com` is `vendor.com`), so no subdomain,
 * which may name a tenant or an internal project, leaves the deployment.
 * None for a server inside the company's network, or at a host without a
 * public domain ({@link publicDomainOf}).
 */
export const logoDomainOf = (mcp: McpManifest): string | undefined => {
  if (mcp.network === "company") {
    return undefined;
  }
  const url = URL.parse(mcp.url);
  return url === null ? undefined : publicDomainOf(url);
};
