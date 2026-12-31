// Hosts outside the public internet, and names that lead wherever their
// writer chose: one rule for every place that sends to, or opens, a host
// someone else named. An App's links and webhooks (app-link-limits.ts), a
// connector added by its URL (connect's mcp/mcp-discovery.ts), an
// organization's model endpoint (connect's ai/ai-endpoint-guard.ts) and an
// app's host typed per connection (runtime's connector/hosts.ts) each
// take what they need from here. Apart and with nothing imported: the
// runtime in every page's frame carries app-link-limits.ts, which reads
// it, and can't bring Zod along.
//
// Nothing here resolves a name: a public name that a DNS server answers
// with a private address can't be told from its text. What stops that is
// the network a request goes out on (Cloudflare's egress reaches public
// addresses only; on-prem, the network workerd is given), never this.

/** Names that reach only the person's own machine or network. */
const privateNames = new Set(["localhost"]);

/** Suffixes of names that reach only a private network. */
const privateSuffixes = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home",
  ".corp",
  ".home.arpa",
];

/** The four bytes of dotted-decimal IPv4 address `host`, if it is one. */
const ipv4Of = (host: string): readonly number[] | undefined => {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  const bytes = parts.map((part) =>
    /^(?:0|[1-9][0-9]{0,2})$/u.test(part) ? Number(part) : Number.NaN
  );
  return bytes.every((byte) => byte >= 0 && byte <= 255) ? bytes : undefined;
};

/**
 * The IPv4 ranges outside the public internet, as their first address and
 * prefix length: this network, private, shared (carrier-grade NAT),
 * loopback, link-local, IETF protocol assignments, benchmarking,
 * multicast and reserved.
 */
const privateIpv4Ranges: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
];

/** IPv4 address `bytes` as one number. */
const ipv4Number = (bytes: readonly number[]): number =>
  bytes.reduce((number, byte) => number * 256 + byte, 0);

/** Whether IPv4 address `bytes` is outside the public internet. */
const isPrivateIpv4 = (bytes: readonly number[]): boolean => {
  const address = ipv4Number(bytes);
  return privateIpv4Ranges.some(([first, prefix]) => {
    const size = 2 ** (32 - prefix);
    const start = ipv4Number(ipv4Of(first) ?? []);
    return address >= start && address < start + size;
  });
};

/** The 16-bit groups of one side of an IPv6 address's `::`. */
const groupsOf = (text: string | undefined): number[] =>
  text === undefined || text === ""
    ? []
    : text
        .split(":")
        .map((group) =>
          /^[0-9a-f]{1,4}$/u.test(group)
            ? Number.parseInt(group, 16)
            : Number.NaN
        );

/**
 * The eight 16-bit groups of IPv6 address `host` (without its brackets),
 * as the URL standard serializes one: lower-case hex, `::` at most once,
 * never a dotted tail.
 */
const ipv6Of = (host: string): readonly number[] | undefined => {
  const halves = host.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const head = groupsOf(halves[0]);
  const tail = groupsOf(halves[1]);
  const missing = 8 - head.length - tail.length;
  if (
    (halves.length === 1 && missing !== 0) ||
    (halves.length === 2 && missing < 1)
  ) {
    return undefined;
  }
  const groups = [
    ...head,
    ...Array.from({ length: missing }, () => 0),
    ...tail,
  ];
  return groups.every((group) => !Number.isNaN(group)) ? groups : undefined;
};

/** The IPv4 address in the last 32 bits of IPv6 address `groups`. */
const embeddedIpv4 = (groups: readonly number[]): readonly number[] =>
  groups.slice(6).flatMap((group) => [Math.floor(group / 256), group % 256]);

/** Whether `groups` begins with `prefix`, group for group. */
const beginsWith = (
  groups: readonly number[],
  prefix: readonly number[]
): boolean => prefix.every((group, index) => groups[index] === group);

/**
 * Whether IPv6 address `groups` is outside the public internet:
 * unspecified, loopback and IPv4-compatible (`::/96`), an IPv4-mapped
 * (`::ffff:0:0/96`) or NAT64 (`64:ff9b::/96`) address of a private IPv4
 * one, unique local (`fc00::/7`), link-local (`fe80::/10`), site-local
 * (`fec0::/10`) or multicast (`ff00::/8`).
 */
const isPrivateIpv6 = (groups: readonly number[]): boolean => {
  const first = groups[0] ?? 0;
  const mapsPrivate =
    (beginsWith(groups, [0, 0, 0, 0, 0, 0xff_ff]) ||
      beginsWith(groups, [0x64, 0xff_9b, 0, 0, 0, 0])) &&
    isPrivateIpv4(embeddedIpv4(groups));
  return (
    beginsWith(groups, [0, 0, 0, 0, 0, 0]) ||
    mapsPrivate ||
    (first >= 0xfc_00 && first <= 0xfd_ff) ||
    first >= 0xfe_80
  );
};

/**
 * Whether host `host` (as a parsed URL's `hostname` has it: lower case,
 * punycode, an IPv6 address in brackets) reaches only the person's own
 * machine or a private network: loopback, private, link-local, shared,
 * multicast and reserved addresses, `localhost` and private-use names,
 * and a name of one label, which only a local resolver answers. Public
 * names that resolve to private addresses can't be told without
 * resolving them, which nothing here does: the browser navigates there,
 * core never does.
 */
export const isPrivateHost = (host: string): boolean => {
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  if (name.startsWith("[") && name.endsWith("]")) {
    const groups = ipv6Of(name.slice(1, -1));
    return groups === undefined || isPrivateIpv6(groups);
  }
  const ipv4 = ipv4Of(name);
  if (ipv4 !== undefined) {
    return isPrivateIpv4(ipv4);
  }
  return (
    !name.includes(".") ||
    privateNames.has(name) ||
    privateSuffixes.some(
      (suffix) => name === suffix.slice(1) || name.endsWith(suffix)
    )
  );
};

/** Whether host `host` (a parsed URL's `hostname`) is an IP address. */
export const isIpLiteral = (host: string): boolean =>
  (host.startsWith("[") && host.endsWith("]")) || ipv4Of(host) !== undefined;

/** Cloud metadata services, by every name and address they answer at. */
const metadataHosts: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "[fd00:ec2::254]",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
  "instance-data.ec2.internal",
]);

/**
 * Whether `host` (a parsed URL's `hostname`, without a trailing dot) is a
 * cloud metadata service's, which hands out the machine's credentials.
 */
export const isMetadataHost = (host: string): boolean =>
  metadataHosts.has(host) || host.endsWith(".metadata.goog");

/**
 * Wildcard DNS services, which answer a name with the address written in
 * it (`10.0.0.1.nip.io`, `7f000001.nip.io`), in any of their forms.
 */
const wildcardDnsSuffixes = [
  "nip.io",
  "sslip.io",
  "xip.io",
  "nip.direct",
  "traefik.me",
  "localtest.me",
  "lvh.me",
  "vcap.me",
  "localhost.direct",
  "local.gd",
];

/** Four numeric labels in a row, anywhere in a name: `x.10.0.0.1.example`. */
const dottedQuadInName = /(?:^|\.)\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?:\.|$)/u;

/** A label that is a dashed quad, as `169-254-169-254.example` writes one. */
const dashedQuadLabel = /(?:^|[.-])\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}(?:[.-]|$)/u;

/**
 * Whether `host`, a name rather than an address, carries an address in it
 * for a DNS server to answer with: a wildcard DNS service's name, or one
 * with a dotted or dashed quad among its labels. Such a name leads
 * wherever its writer chose, a private or metadata address included, and
 * nothing here can resolve it to see.
 */
export const carriesAddress = (host: string): boolean =>
  !isIpLiteral(host) &&
  (wildcardDnsSuffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  ) ||
    dottedQuadInName.test(host) ||
    dashedQuadLabel.test(host));
