// The hosts a connector declares (its manifest's `hosts`, its routes'
// hosts, the hosts its credential goes to), and how connect fills a host
// that differs per connection.

import { isPlatformHost } from "@grasp-os/shared/names";
import {
  carriesAddress,
  isMetadataHost,
  isPrivateHost,
} from "@grasp-os/shared/private-hosts";

/**
 * A provider host, as the egress handler compares it: a lowercase DNS name
 * with at least two labels and a top-level label that starts with a letter,
 * so never an IP address, a port or userinfo.
 */
export const hostPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/** One DNS label, as a template's `{name}` or a redirect host's `*` stands for. */
export const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/**
 * A host filled per connection: `{name}.<host>`, one DNS label under a
 * fixed name (`{company}.example.com`), or `{name}` alone, a whole
 * host only an admin sets, on a shared connection. A connector's code
 * sends its requests to the template's stand-in (`requestHost`); only
 * connect's egress fills it, with the host the connection signed in with
 * for it (`filledHost`).
 */
const hostTemplatePattern =
  /^\{(?<name>[a-z][a-z0-9]{0,31})\}(?:\.(?<suffix>.+))?$/u;

/**
 * A declared host's template: the name of its value, and the fixed name
 * under it (null for a whole host). Undefined for a fixed host, or a
 * template whose fixed name isn't a host.
 */
export const hostTemplateOf = (
  host: string
): { name: string; suffix: string | null } | undefined => {
  const groups = hostTemplatePattern.exec(host)?.groups;
  if (groups?.name === undefined) {
    return undefined;
  }
  const suffix = groups.suffix ?? null;
  return suffix === null || hostPattern.test(suffix)
    ? { name: groups.name, suffix }
    : undefined;
};

/**
 * A host as someone types it: ASCII letters, digits, hyphens and dots
 * alone, never a scheme, a slash, a port, userinfo, a `%` escape,
 * whitespace, or a character outside ASCII, which a URL parser would
 * quietly repair, drop or turn into punycode (an internationalized name
 * is typed in its `xn--` form). Checked as typed, before any parser sees
 * it.
 */
const typedHostPattern = /^[A-Za-z0-9.-]{1,253}$/u;

/**
 * The host typed as `value`, in lower case; none for anything that isn't
 * a bare host as typed (`typedHostPattern`). It still has to fit its
 * template (`fitsTemplate`).
 */
export const typedHostOf = (value: string): string | undefined =>
  typedHostPattern.test(value) ? value.toLowerCase() : undefined;

/** A host or an HTTPS origin, as a vendor's token response names one, its host bare. */
const originPattern = /^(?:https:\/\/)?(?<host>[A-Za-z0-9.-]{1,253})$/iu;

/**
 * The host a token response names the company's own by (`hostsFrom`): a
 * bare host, or `https://` and one (no port, path or userinfo), in lower
 * case; none for anything else. It still has to fit its template.
 */
export const originHostOf = (value: string): string | undefined => {
  const host = originPattern.exec(value)?.groups?.host;
  return host === undefined ? undefined : typedHostOf(host);
};

/** Names that never reach a host of a vendor's (RFC 6761). */
const specialNames = /(?:^|\.)(?:invalid|localhost)$/u;

/**
 * Whether `host`, a DNS name filled into a template, may be a vendor's
 * server: not a special-use name, a private network's or the machine's
 * own (`.local`, `.internal`, `localhost`), a cloud metadata service's,
 * a name that carries an address for a wildcard DNS service to answer
 * with (`10.0.0.1.nip.io`), nor a name in the platform's zones
 * (`isPlatformHost`: its cores, admin, relay, Apps and inbound mail). The
 * account's storage endpoint (`*.r2.cloudflarestorage.com`) is not one:
 * it answers only requests signed with the account's own keys, which no
 * connection carries. The one rule a typed host meets when it is given
 * and every request meets again in the egress, so what is stored can't
 * lead anywhere this refuses. Names aren't resolved here: a public name
 * that leads to a private address is stopped by the network a request
 * goes out on.
 */
export const reachableHost = (host: string): boolean =>
  hostPattern.test(host) &&
  !specialNames.test(host) &&
  !isPrivateHost(host) &&
  !isMetadataHost(host) &&
  !carriesAddress(host) &&
  !isPlatformHost(host);

/**
 * The host a connector's code sends a declared host's requests to: a
 * fixed host itself; for a template, its name and fixed name under
 * `.invalid` (RFC 6761), which never resolves, as `company.example.com.invalid`
 * for `{company}.example.com`. fetch refuses a host with the template's
 * braces in it, and connector code never learns the host: egress fills it.
 */
export const requestHost = (declared: string): string => {
  const template = hostTemplateOf(declared);
  if (template === undefined) {
    return declared;
  }
  return template.suffix === null
    ? `${template.name}.invalid`
    : `${template.name}.${template.suffix}.invalid`;
};

/**
 * Whether `host` is one template `declared` stands for: a DNS name a
 * vendor's server may have (`reachableHost`), one label in front of the
 * template's fixed name, or any such host for a whole host's template.
 */
export const fitsTemplate = (declared: string, host: string): boolean => {
  const template = hostTemplateOf(declared);
  if (template === undefined || !reachableHost(host)) {
    return false;
  }
  return (
    template.suffix === null ||
    (host.endsWith(`.${template.suffix}`) &&
      dnsLabel.test(host.slice(0, -(template.suffix.length + 1))))
  );
};

/**
 * The host `declared` stands for on a connection that signed in with
 * `hosts` (each template's host): itself if fixed, a template's host if
 * the connection has one that fits it.
 */
export const filledHost = (
  declared: string,
  hosts: Readonly<Record<string, string>>
): string | undefined => {
  if (hostPattern.test(declared)) {
    return declared;
  }
  const host = Object.hasOwn(hosts, declared) ? hosts[declared] : undefined;
  return host !== undefined && fitsTemplate(declared, host) ? host : undefined;
};
