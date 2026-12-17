import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  teammateRecipientOf,
  teammateSuffix,
} from "@grasp-os/shared/inbound-mail";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import {
  teammateMailboxes,
  teammatePrincipals,
  users,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { agentOffice } from "../durable-objects.ts";
import { mailInbox } from "../mail.ts";
import {
  authenticationOf,
  domainOf,
} from "../workflows/authentication-results.ts";
import { readMessage } from "../workflows/inbound-email.ts";
import type { InboundMessage } from "../workflows/inbound-email.ts";
import type { ReadMail } from "../workflows/mail-reading.ts";

const senderOf = async (env: Env, read: ReadMail, sender: string) => {
  const { headers } = read.parsed;
  // Trusted DMARC already checks SPF or DKIM alignment. The return
  // path may be a mailing service's SRS or VERP address.
  const { dmarc } = authenticationOf(headers, sender);
  const domain = domainOf(sender);
  if (domain === null || dmarc?.result !== "pass" || dmarc.domain !== domain) {
    return null;
  }
  const member = await drizzle(env.DB)
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, sender), memberMayAct(users.id)))
    .get();
  return { memberId: member?.id };
};

const messageIdPattern = /^<[!-;=?-~]+@[a-z0-9.-]+>$/iu;
const validId = (id: string | undefined): id is string =>
  id !== undefined &&
  id.length <= 250 &&
  messageIdPattern.test(id) &&
  id.split("@").length === 2;

const contentOf = (read: ReadMail) => {
  const { parsed } = read;
  const from = read.from?.address.toLowerCase();
  const domain = domainOf(from);
  const contact =
    from !== undefined && domain !== null
      ? from.slice(0, from.lastIndexOf("@") + 1) + domain
      : undefined;
  const original = parsed.text?.trim();
  const subject = parsed.subject ?? "";
  const { inReplyTo: thread, messageId } = parsed;
  if (
    contact === undefined ||
    !z.email().safeParse(contact).success ||
    original === undefined ||
    original.length === 0 ||
    (thread !== undefined && !validId(thread)) ||
    !validId(messageId) ||
    new TextEncoder().encode(subject).length > 950 ||
    /[\p{Cc}\u2028\u2029]/u.test(subject) ||
    parsed.headers.some(
      (h) => h.key === "auto-submitted" && h.value.toLowerCase() !== "no"
    )
  ) {
    return null;
  }
  return { contact, original, subject, thread, messageId };
};
const participants = async (
  env: Env,
  read: ReadMail,
  mailbox: string,
  sender: string
) => {
  if (!read.cc.some((a) => a.address.toLowerCase() === mailbox)) {
    return [];
  }
  const addresses = [...read.to, ...read.cc]
    .map(({ address }) => address.toLowerCase())
    .filter(
      (address) =>
        address !== sender &&
        address !== mailbox &&
        z.email().safeParse(address).success
    );
  const colleagues = await drizzle(env.DB)
    .select({ email: users.email })
    .from(users)
    .where(and(inList(users.email, addresses), memberMayAct(users.id)));
  const internal = new Set(colleagues.map(({ email }) => email));
  return addresses.filter((address) => !internal.has(address));
};

const tooLong = ({ parsed }: ReadMail) =>
  (parsed.text?.trim().length ?? 0) > 20_000;

// Only colleagues can introduce a conversation. Outside mail must match both sender and parent.
export const receiveTeammateMail = async (
  message: InboundMessage,
  env: Env
) => {
  const recipient = teammateRecipientOf(message.to);
  const inbox = mailInbox(env);
  if (
    !recipient ||
    inbox === undefined ||
    !recipient.address.endsWith(teammateSuffix(inbox, recipient.number ?? ""))
  ) {
    message.setReject("No such address.");
    return;
  }
  const mailbox = await drizzle(env.DB)
    .select({
      principal: teammateMailboxes.principal,
      generation: teammatePrincipals.generation,
    })
    .from(teammateMailboxes)
    .innerJoin(
      teammatePrincipals,
      eq(teammateMailboxes.principal, teammatePrincipals.id)
    )
    .where(
      and(
        eq(teammateMailboxes.address, recipient.address),
        eq(teammateMailboxes.retired, false),
        ne(teammatePrincipals.status, "revoked"),
        eq(teammatePrincipals.suffix, recipient.number ?? "")
      )
    )
    .get();
  if (!mailbox) {
    message.setReject("No such address.");
    return;
  }
  const result = await readMessage(message);
  if (!result) {
    return;
  }
  const { read } = result;
  if (tooLong(read)) {
    message.setReject(
      "This email is too long. Shorten it to 20,000 characters or fewer and try again."
    );
    return;
  }
  const parsedReply = contentOf(read);
  if (!parsedReply) {
    message.setReject("Only replies to an existing conversation are accepted.");
    return;
  }
  const { contact, original, subject, thread, messageId } = parsedReply;
  const sender = await senderOf(env, read, contact);
  if (!sender || (sender.memberId === undefined && thread === undefined)) {
    message.setReject("Could not verify the sender.");
    return;
  }
  const id = await sha256Hex(
    JSON.stringify([recipient.address, contact, messageId])
  );
  const introduction =
    sender.memberId === undefined
      ? undefined
      : {
          memberId: sender.memberId,
          contacts: await participants(env, read, recipient.address, contact),
        };
  if (introduction && !introduction.contacts.length) {
    message.setReject(
      "Copy this address on an email to the people you want to introduce."
    );
    return;
  }
  const accepted = await agentOffice(env, mailbox.principal).receive(
    {
      id,
      contact,
      original,
      subject,
      thread: thread ?? messageId,
      messageId,
      badge: introduction ? "verified" : "outside",
      address: recipient.address,
      principal: mailbox.principal,
      generation: mailbox.generation,
    },
    introduction
  );
  if (!accepted) {
    message.setReject("No matching conversation.");
  }
};
