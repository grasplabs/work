import { isPlatformHost } from "@grasp-os/shared/names";
import {
  carriesAddress,
  isMetadataHost,
  isIpLiteral,
  isPrivateHost,
} from "@grasp-os/shared/private-hosts";

/**
 * `address` as a page anyone can open: on https, without credentials, at a
 * public name, its trailing dot dropped. None for any other.
 */
export const publicPageOf = (address: string): URL | undefined => {
  const url = URL.parse(address);
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (
    host === "" ||
    host.split(".").includes("") ||
    isPrivateHost(host) ||
    isMetadataHost(host) ||
    carriesAddress(host)
  ) {
    return undefined;
  }
  url.hostname = host;
  return url;
};

/**
 * `address` as one connect may ask for, itself or through Linkup: a page
 * anyone can open, by name, at https's own port, never Grasp's own host, and
 * at most `maxLength` characters without its hash.
 */
export const askablePageOf = (
  address: string,
  maxLength: number
): URL | undefined => {
  const url = publicPageOf(address);
  if (
    url === undefined ||
    url.port !== "" ||
    isIpLiteral(url.hostname) ||
    isPlatformHost(url.hostname)
  ) {
    return undefined;
  }
  url.hash = "";
  return url.href.length <= maxLength ? url : undefined;
};
