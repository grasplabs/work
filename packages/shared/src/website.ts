import { parse } from "tldts";

import { websiteHostOf } from "./connectors.ts";
import { isIpLiteral } from "./private-hosts.ts";

/**
 * What an audit event may say of the `website` someone typed: the
 * registrable domain it is under, by the Public Suffix List, its private
 * section too (`example.vercel.app`), or the IP address or `localhost` it
 * is. Undefined for anything else. An event is never changed or deleted,
 * and a key, a password or a token pasted into the wrong field reads as a
 * host too (`sk_live_…`, `aaa.bbb.ccc`), a number as an IP address: so an
 * address counts only as it was typed, and a domain only without an
 * underscore, which no name anyone can register has (RFC 1123 §2.1) and a
 * key may (`sk_live_….io`).
 *
 * Apart from `connectors.ts`, which the frontend loads, for the size of the
 * list.
 */
export const recordedHostOf = (website: string): string | undefined => {
  const host = websiteHostOf(website);
  if (host === undefined) {
    return undefined;
  }
  if (host === "localhost" || (isIpLiteral(host) && website.includes(host))) {
    return host;
  }
  // Without the dot that may end a name (RFC 1034 §3.1), as the list has it.
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  const { domain, isIcann, isPrivate } = parse(name, {
    allowPrivateDomains: true,
    extractHostname: false,
  });
  return domain !== null &&
    !domain.includes("_") &&
    !name.split(".").includes("") &&
    (isIcann === true || isPrivate === true)
    ? domain
    : undefined;
};
