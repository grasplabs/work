import { toBase32 } from "./encoding.ts";

// Whom a message is for, one rule wherever mail comes in. An organization
// receives mail at one address of its own, its inbox: hosted, its client
// id at its stage's inbound mail domain (`organizationInbox`,
// @grasp-os/shared/names), such as `acme@joingrasp.email`; on-prem,
// whichever address its install sets as core's `MAIL_INBOX`. Mail for
// something inside it adds `+` and a tag to the inbox's local part, as
// `acme+invoices@joingrasp.email`: the tag names what receives it there
// (a workflow's email trigger, a run's reply inbox), and the whole
// address goes to core, which reads the tag.
//
// Read as most mail servers read a subaddress (RFC 5233): the local part
// up to its first `+` is the inbox's, the rest the tag, all of it in lower
// case, so `ACME+Invoices@JoinGrasp.email` is `acme+invoices`. The domain
// is compared without a trailing dot, as DNS names are. Only printable
// ASCII is read: Unicode lower-cases some letters into ASCII ones (the
// Kelvin sign `K` into `k`), which would let another spelling name an
// inbox.
//
// Every tag is one the platform makes itself, never a name anyone chose
// (names can be guessed): a token tag (`tokenTag`), a one-letter marker
// that says what it is (`r` a run's reply inbox, `t` an email trigger),
// `-`, and 128 bits in base32, 28 characters in all. So every address the
// platform shows or sends fits RFC 5321's 64 characters before the `@`,
// by construction: an inbox's local part is at most `maxInboxNameLength`
// (35), which bounds new organizations' ids (`newClientIdSchema`) and an
// install's `MAIL_INBOX`. The bare inbox, with no tag, names nothing yet:
// mail to it bounces where core reads the tag (core's
// workflows/inbound-email.ts, `receiveEmail`).

/** The most characters an address may have before its `@` (RFC 5321 4.5.3.1.1). */
export const maxLocalPartLength = 64;

/** What a token tag's marker says it is: a run's reply inbox, or a trigger's random name. */
export const tokenMarkers = { reply: "r", trigger: "t" } as const;
export type TokenMarker = (typeof tokenMarkers)[keyof typeof tokenMarkers];

/** Bytes of a token tag's token: 128 bits. */
export const tokenTagBytes = 16;

/** Characters of a token tag: its marker, `-`, and 26 of base32. */
const tokenTagLength = 28;

/**
 * The most characters an inbox's local part may have, so that it with a
 * `+` and a token tag fits `maxLocalPartLength`.
 */
export const maxInboxNameLength = maxLocalPartLength - 1 - tokenTagLength;

/** A token tag: `marker`, `-`, and `token` (`tokenTagBytes` of it) in base32. */
export const tokenTag = (marker: TokenMarker, token: Uint8Array): string => {
  if (token.byteLength !== tokenTagBytes) {
    throw new TypeError("A token tag's token is 16 bytes");
  }
  return `${marker}-${toBase32(token)}`;
};

/** The shape of a token tag with `marker`, as a tag is read: in lower case. */
export const tokenTagPattern = (marker: TokenMarker): RegExp =>
  new RegExp(`^${marker}-[a-z2-7]{26}$`, "u");

/** Printable ASCII, all a recipient read by the rule may hold. */
const printableAscii = /^[!-~]+$/u;

/** A recipient read by the rule: its inbox, and the tag after the `+`. */
export interface InboundRecipient {
  /** The inbox it is at, `<local part up to the first +>@<domain>`, lower case. */
  inbox: string;
  /** What follows the `+`, lower case; null for mail to the inbox itself. */
  tag: string | null;
}

/**
 * `to`, an envelope recipient, read by the rule; undefined for anything
 * that names no inbox: anything but printable ASCII, no `@` or more than
 * one, an empty local part, inbox or domain, or a `+` with no tag after
 * it.
 */
export const inboundRecipientOf = (
  to: string
): InboundRecipient | undefined => {
  const at = to.indexOf("@");
  if (!printableAscii.test(to) || at <= 0 || at !== to.lastIndexOf("@")) {
    return undefined;
  }
  const local = to.slice(0, at).toLowerCase();
  const domain = to
    .slice(at + 1)
    .toLowerCase()
    .replace(/\.$/u, "");
  const plus = local.indexOf("+");
  const name = plus === -1 ? local : local.slice(0, plus);
  const tag = plus === -1 ? null : local.slice(plus + 1);
  if (name === "" || domain === "" || tag === "") {
    return undefined;
  }
  return { inbox: `${name}@${domain}`, tag };
};

/** The address inbox `inbox` receives mail for `tag` at: `<local>+<tag>@<domain>`. */
export const taggedAddress = (inbox: string, tag: string): string => {
  const at = inbox.lastIndexOf("@");
  return `${inbox.slice(0, at)}+${tag}@${inbox.slice(at + 1)}`;
};

/**
 * Single apex domain for production managed Teammate addresses across every
 * client: `<handle>.<org>-<4digits>@graspmail.com` (1 zone, infinite clients,
 * zero Cloudflare 30-subdomain Email Routing wall). Staging uses
 * `teammateMailDomainForStage("staging")` (`graspmail-staging.com`).
 */
export const teammateMailDomain = "graspmail.com";

/** Parsed components of a managed Teammate email address. */
export interface TeammateRecipient {
  /** Normalized full address (`<handle>.<org>-<4digits>@<domain>`). */
  readonly address: string;
  readonly handle: string;
  readonly organization: string;
  readonly digits: string;
  readonly domain: string;
}

const teammateLocalPartPattern =
  /^(?<handle>[a-z](?:[a-z0-9-]{0,22}[a-z0-9])?)\.(?<org>[a-z0-9](?:[a-z0-9-]{0,31}[a-z0-9])?)-(?<digits>\d{4})$/u;

/**
 * Parses a managed Teammate address `<handle>.<org>-<4digits>@<domain>`.
 * Subaddresses (`+tag`) are rejected. Local part is bounded to RFC 5321's 64 chars.
 */
export const teammateRecipientOf = (
  to: string,
  expectedDomain: string = teammateMailDomain
): TeammateRecipient | undefined => {
  const recipient = inboundRecipientOf(to);
  if (recipient === undefined || recipient.tag !== null) {
    return undefined;
  }
  const at = recipient.inbox.indexOf("@");
  if (at <= 0 || at > maxLocalPartLength) {
    return undefined;
  }
  const local = recipient.inbox.slice(0, at);
  const domain = recipient.inbox.slice(at + 1);
  if (domain !== expectedDomain.toLowerCase()) {
    return undefined;
  }
  const match = teammateLocalPartPattern.exec(local);
  if (
    match?.groups?.handle === undefined ||
    match.groups.org === undefined ||
    match.groups.digits === undefined
  ) {
    return undefined;
  }
  return {
    address: recipient.inbox,
    handle: match.groups.handle,
    organization: match.groups.org,
    digits: match.groups.digits,
    domain,
  };
};

/** Formats a canonical managed Teammate address `<handle>.<org>-<4digits>@<domain>`. */
export const formatTeammateAddress = (
  handle: string,
  organization: string,
  digits: string,
  domain: string = teammateMailDomain
): string => {
  const normalizedDomain = domain.toLowerCase();
  const candidate = `${handle.toLowerCase()}.${organization.toLowerCase()}-${digits}@${normalizedDomain}`;
  const parsed = teammateRecipientOf(candidate, normalizedDomain);
  if (parsed === undefined) {
    throw new RangeError(`Invalid teammate address components: ${candidate}`);
  }
  return parsed.address;
};
