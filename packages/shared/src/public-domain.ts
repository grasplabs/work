import { parse } from "tldts";

import {
  carriesAddress,
  isIpLiteral,
  isMetadataHost,
  isPrivateHost,
} from "./private-hosts.ts";

/**
 * The registrable domain of `url`'s host by the Public Suffix List's ICANN
 * section. None for a URL not on https, an IP address, a private, metadata
 * or address-carrying name (`private-hosts.ts`, one rule for every host
 * connect reaches), a malformed name (an empty label), one under no public
 * suffix, or one under a metadata service's own domain.
 *
 * Connect's (its logos, the servers a company suggests to Grasp's catalog)
 * and the admin's server's (those servers, listed): apart from what a
 * browser loads, for the size of the list.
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
