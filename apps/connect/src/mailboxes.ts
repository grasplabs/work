import { capabilityErrors } from "@grasp-os/shared/capability";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors, sharedMailboxSchema } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";

import type { Connection } from "./connections.ts";
import type { McpTool } from "./mcp.ts";

// Which mailboxes a chat's agent reaches (GRA-724, GRA-2405): the
// connection's own, and the further mailboxes the account may open that
// its company pointed it at for its person (core's shared-mailboxes.ts,
// in the capability core signs). A native mail tool takes, as its
// resource (its manifest's `mail` and `resource`), any mailbox the account
// may open, so it is checked here, where the call's mailbox is known.
//
// A connection's own mailbox is its person's own on a personal connection
// (connect refuses anyone else's personal connection before this,
// `connect.not_owner`), and on a company connection it is the company's,
// open to whoever the connection is open to: core signs a capability for
// the chat's agent on a company connection only while its one audience
// holds the person (core's ungranted-reads.ts), as it does for every other
// tool of it. Its own addresses are those the provider gives the account,
// never ones it merely sends as (`accountSenders`): its sign-in's address
// and name, as its checked ID token says them, and those its mailbox
// receives at (account-addresses.ts).
//
// The ways it can fail, which the tests start from: a further mailbox the
// account opens read without a pointer, or by someone it doesn't name;
// another case or spelling of an address, or an alias such as Google's
// `me`, passing for one; a held sort run, once confirmed, on a mailbox its
// pointer no longer names.
//
// Apps and workflows aren't bound by it: their permissions name the
// mailbox they may use as the call's resource.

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

/**
 * Refuses a chat agent's call of a native mail tool on a mailbox that is
 * neither the connection's own nor one its company pointed it at for its
 * person (`connect.mailbox_not_pointed`), one that names no mailbox by its
 * address, such as an alias (`connect.mailbox_not_address`), and one whose
 * capability names no mailboxes (`capability.invalid`).
 */
export const requirePointedMailbox = (
  claims: Pick<CapabilityClaims, "authority" | "mailboxes">,
  connection: Pick<
    Connection,
    "accountEmail" | "accountName" | "accountAddresses"
  >,
  tool: Pick<McpTool, "resourceField" | "mail">,
  input: Readonly<Record<string, Json>>
): void => {
  const { mail, resourceField } = tool;
  const { mailboxes } = claims;
  if (
    claims.authority.subject.type !== "agent" ||
    mail !== true ||
    resourceField === undefined
  ) {
    return;
  }
  // Core signs the mailboxes into every capability of a chat's agent
  // (core's bindings.ts), none among them when nothing is pointed at.
  if (mailboxes === undefined) {
    throw capabilityErrors.create("capability.invalid", { reason: "scope" });
  }
  const mailbox = Object.hasOwn(input, resourceField)
    ? input[resourceField]
    : undefined;
  if (typeof mailbox !== "string") {
    throw connectErrors.create("connect.mailbox_not_address");
  }
  // Compared as given, its ASCII letters in lower case, first: an address
  // the provider gave the account is its own whatever the address grammar
  // below takes.
  const wanted = folded(mailbox);
  if (
    ownAddresses(connection).has(wanted) ||
    mailboxes.some((pointed) => folded(pointed) === wanted)
  ) {
    return;
  }
  // Only an address is ever the connection's own or pointed at, so an
  // alias or an ID is told apart, for the agent to name the address.
  throw connectErrors.create(
    sharedMailboxSchema.safeParse(mailbox).success
      ? "connect.mailbox_not_pointed"
      : "connect.mailbox_not_address"
  );
};
