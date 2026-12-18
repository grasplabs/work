import {
  carriesAddress,
  isMetadataHost,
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
