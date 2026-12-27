import type { McpManifest } from "@grasp-os/runtime/connector";
import {
  carriesAddress,
  isIpLiteral,
  isMetadataHost,
  isPrivateHost,
} from "@grasp-os/shared/private-hosts";
import { parse } from "tldts";

/**
 * The registrable domain of `url`'s host by the Public Suffix List's ICANN
 * section. None for a URL not on https, an IP address, a private, metadata
 * or address-carrying name (`@grasp-os/shared/private-hosts`, one rule for
 * every host connect reaches), a malformed name (an empty label), one under
 * no public suffix, or one under a metadata service's own domain.
 */
export const publicDomainOf = (url: URL): string | undefined => {
  if (url.protocol !== "https:") {
    return undefined;
  }
  const host = url.hostname.endsWith(".")
    ? url.hostname.slice(0, -1)
    : url.hostname;
  if (
    host.split(".").includes("") ||
    isIpLiteral(host) ||
    isPrivateHost(host) ||
    isMetadataHost(host) ||
    carriesAddress(host)
  ) {
    return undefined;
  }
  const { domain, isIcann } = parse(host, {
    allowPrivateDomains: false,
    extractHostname: false,
  });
  return isIcann === true && domain !== null && !isMetadataHost(domain)
    ? domain
    : undefined;
};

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
