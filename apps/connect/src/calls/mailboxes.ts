import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { sharedMailboxSchema } from "@grasp-os/shared/connection-audience";
import type { Json } from "@grasp-os/shared/json";

import type { Connection } from "../connectors/connections.ts";
import type { McpTool } from "../mcp/mcp.ts";

// Which mailboxes a chat's agent reaches (GRA-724, GRA-2405): the
// connection's own, and the further mailboxes the account may open that
// its company pointed it at for its person (core's
// connections/shared-mailboxes.ts, in the capability core signs). A native mail
// tool takes, as its resource (its manifest's `mail` and `resource`), any
// mailbox the account may open, so it is checked here, where the call's mailbox
// is known.
//
// A connection's own mailbox is its person's own on a personal connection
// (connect refuses anyone else's personal connection before this,
// `connect.not_owner`), and on a company connection it is the company's,
// open to whoever the connection is open to: core signs a capability for
// the chat's agent on a company connection only while its one audience
// holds the person (core's permissions/ungranted-reads.ts), as it does for
// every other tool of it. Its own addresses are those the provider gives the
// account, never ones it merely sends as (`accountSenders`): its sign-in's
// address and name, as its checked ID token says them, and those its mailbox
// receives at (connectors/account-addresses.ts).
//
// The ways it can fail, which the tests start from: a further mailbox the
// account opens read without a pointer, or by someone it doesn't name;
// another case or spelling of an address, or an alias such as Google's
// `me`, passing for one; a held sort run, once confirmed, on a mailbox its
// pointer no longer names.
//
// Apps and independent workflows aren't held to it: each acts under a
// permission an admin approved, either scoped to one mailbox, which the
// call must name as its resource, or granted on the whole connection,
// which reaches any mailbox its account may open (policy.ts
// `checkResourceScope`).
//
// The call's `connection.call` event names the mailbox (GRA-2460), for
// every caller of a native mail tool: the one the call named, read once
// here, so what the audit log says and what the agent was held to are the
// same. Only a mailbox named by its address, of at most 254 characters, so
// it fits an event: one of the connection's own, as connect compares them
// (its account's address and name as the provider gives them, which the
// address grammar doesn't check), a pointed one, or another that is an
// address by the grammar. An alias, an ID or anything else leaves it out.
// The log, which is never purged, has it in plain only where it is a
// mailbox for certain: the connection's own, a pointed one, or one the
// call reached; any other is text the caller chose, kept as its hash
// (audit.ts `auditCall`).

/**
 * `address` with only its ASCII letters in lower case, as the address
 * grammar compares them: never a Unicode fold, which takes the Kelvin sign
 * (U+212A) for a `k`, so a string the provider would read as another
 * mailbox passes for this one and goes to it unchanged.
 */
const folded = (address: string): string =>
  address.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase());

/** The addresses a connection's own account receives mail at. */
const ownAddresses = (
  connection: Pick<
    Connection,
    "accountEmail" | "accountName" | "accountAddresses"
  >
): Set<string> =>
  new Set(
    [
      connection.accountEmail,
      connection.accountName,
      ...(connection.accountAddresses ?? []),
    ]
      .filter((address) => address !== null)
      .map(folded)
  );

/** The longest address: what the address grammar allows in a path. */
const addressMaxLength = 254;

/** The mailbox a call of a native mail tool named (`mailboxOfCall`). */
export interface CallMailbox {
  /**
   * Its address, its ASCII letters in lower case, as connect compares it
   * (for the connection's own, an address or name as the provider gives
   * it): undefined when it names none, such as an alias or an ID.
   */
  address?: string;
  /** Whether it is the connection's own or one pointed at for its person. */
  known: boolean;
}

/**
 * The mailbox a call of a native mail tool names in its resource field,
 * read once: what its event records and what `requirePointedMailbox` holds
 * a chat's agent to. A mail tool that takes no mailbox reads the
 * connection's own (Gmail's `gmail.users.me.messages.list`): its account's
 * address, as the provider gives it. Undefined for any other tool.
 */
export const mailboxOfCall = (
  claims: Pick<CapabilityClaims, "mailboxes">,
  connection: Pick<
    Connection,
    "accountEmail" | "accountName" | "accountAddresses"
  >,
  tool: Pick<McpTool, "resourceField" | "mail">,
  input: Readonly<Record<string, Json>>
): CallMailbox | undefined => {
  const { mail, resourceField } = tool;
  if (mail !== true) {
    return undefined;
  }
  if (resourceField === undefined) {
    const own = connection.accountEmail;
    return own === null || own.length > addressMaxLength
      ? { known: true }
      : { address: folded(own), known: true };
  }
  const mailbox = Object.hasOwn(input, resourceField)
    ? input[resourceField]
    : undefined;
  if (typeof mailbox !== "string" || mailbox.length > addressMaxLength) {
    return { known: false };
  }
  // Compared as given, its ASCII letters in lower case, first: an address
  // the provider gave the account is its own whatever the address grammar
  // below takes.
  const wanted = folded(mailbox);
  const known =
    ownAddresses(connection).has(wanted) ||
    (claims.mailboxes ?? []).some((pointed) => folded(pointed) === wanted);
  // Any other is an address only by the grammar: an alias or an ID isn't.
  return known || sharedMailboxSchema.safeParse(mailbox).success
    ? { address: wanted, known }
    : { known: false };
};

/**
 * Refuses a chat agent's call of a native mail tool on a mailbox that is
 * neither the connection's own nor one its company pointed it at for its
 * person (`connect.mailbox_not_pointed`), and one that names no mailbox
 * by its address, such as an alias (`connect.mailbox_not_address`), as
 * `mailboxOfCall` read it.
 */
export const requirePointedMailbox = (
  claims: Pick<CapabilityClaims, "authority">,
  named: CallMailbox | undefined
): void => {
  // Only an agent is held to pointers: an App or independent workflow
  // goes by the permission it acts under, scoped to one mailbox (the
  // call's resource) or granted on the whole connection, and core signs it
  // no list. An agent's capability always carries the list, an empty one
  // when nothing is pointed: the capability's schema refuses one without.
  if (
    claims.authority.subject.type !== "agent" ||
    named === undefined ||
    named.known
  ) {
    return;
  }
  // Only an address is ever the connection's own or pointed at, so an
  // alias or an ID is told apart, for the agent to name the address.
  throw connectErrors.create(
    named.address === undefined
      ? "connect.mailbox_not_address"
      : "connect.mailbox_not_pointed"
  );
};
