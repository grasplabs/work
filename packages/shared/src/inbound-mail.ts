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
// is compared without a trailing dot, as DNS names are.

/** A recipient read by the rule: its inbox, and the tag after the `+`. */
export interface InboundRecipient {
  /** The inbox it is at, `<local part up to the first +>@<domain>`, lower case. */
  inbox: string;
  /** What follows the `+`, lower case; null for mail to the inbox itself. */
  tag: string | null;
}

/**
 * `to`, an envelope recipient, read by the rule; undefined for anything
 * that names no inbox: no `@` or more than one, an empty local part,
 * inbox or domain, or a `+` with no tag after it.
 */
export const inboundRecipientOf = (
  to: string
): InboundRecipient | undefined => {
  const at = to.indexOf("@");
  if (at <= 0 || at !== to.lastIndexOf("@")) {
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
