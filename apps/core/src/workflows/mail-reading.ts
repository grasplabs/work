import {
  addressesOf,
  mailboxOf,
} from "@grasp-os/runtime/connector/mail-addresses";
import type { Address } from "@grasp-os/runtime/connector/mail-addresses";
import PostalMime from "postal-mime";
import type { Email } from "postal-mime";

// How core reads a message that reaches it (inbound-email.ts): its MIME
// structure by postal-mime, and who it is from and to by RFC 5322's
// grammar (`mailboxOf`, `addressesOf`, which decode a name's encoded
// words with postal-mime), never by postal-mime's own address parser,
// which mends a header the grammar doesn't read into one it does. So the
// run's sender and recipients, the DMARC verdict and the loop check all
// rest on one reading. Imported where a message is read, never as core
// starts (GRA-1349): it brings postal-mime, about 90 KB.

/** A message read: its parts by postal-mime, its addresses by the grammar. */
export interface ReadMail {
  parsed: Email;
  /**
   * The message's one From mailbox: `null` unless it has exactly one From
   * header (every spelling of its name counted; RFC 5322 3.6 allows one)
   * that is exactly one mailbox by the grammar. A From of several
   * mailboxes or a group, or one the grammar doesn't read, names no one
   * sender, and no one domain for DMARC (RFC 7489 6.6.1).
   */
  from: Address | null;
  /** The mailboxes its To headers name, a group's members in its place. */
  to: Address[];
  /** The mailboxes its Cc headers name, likewise. */
  cc: Address[];
}

/**
 * The mailboxes of every header named exactly `key` (lower case, as
 * postal-mime gives it, so the obsolete `To :` is another header), in
 * order: one that isn't an address list names none.
 */
const listed = (parsed: Email, key: string): Address[] => {
  const addresses: Address[] = [];
  for (const header of parsed.headers) {
    if (header.key === key) {
      // One by one: a long list, spread as arguments, could pass the
      // engine's limit on them.
      for (const address of addressesOf(header.value)) {
        addresses.push(address);
      }
    }
  }
  return addresses;
};

/**
 * `raw` read (see above), or undefined for a message that doesn't parse.
 * `attached`: each message attached to it is an attachment, to be read by
 * itself, never its words among this one's own.
 */
export const readMail = async (
  raw: ArrayBuffer | Uint8Array,
  attached = false
): Promise<ReadMail | undefined> => {
  let parsed: Email;
  try {
    parsed = await PostalMime.parse(raw, {
      forceRfc822Attachments: attached,
    });
  } catch {
    return undefined;
  }
  const [fromHeader, ...otherFromHeaders] = parsed.headers.filter(
    ({ key }) => key.trim() === "from"
  );
  const from =
    fromHeader?.key === "from" && otherFromHeaders.length === 0
      ? mailboxOf(fromHeader.value)
      : null;
  return { parsed, from, to: listed(parsed, "to"), cc: listed(parsed, "cc") };
};
