import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  teammateRecipientOf,
  teammateSuffix,
} from "@grasp-os/shared/inbound-mail";
import type { ThreadBadge } from "@grasp-os/shared/teammates";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import {
  teammateMailboxes,
  teammatePrincipals,
  users,
} from "../db/core/schema.ts";
import { agentOffice } from "../durable-objects.ts";
import { mailInbox } from "../mail.ts";
import {
  authenticationOf,
  domainOf,
} from "../workflows/authentication-results.ts";
import { readMessage } from "../workflows/inbound-email.ts";
import type { InboundMessage } from "../workflows/inbound-email.ts";
import type { ReadMail } from "../workflows/mail-reading.ts";

const badgeOf = async (
  env: Env,
  read: ReadMail,
  sender: string
): Promise<ThreadBadge> => {
  const { headers } = read.parsed;
  // Trusted DMARC already checks SPF or DKIM alignment. The return
  // path may be a mailing service's SRS or VERP address.
  const { dmarc } = authenticationOf(headers, sender);
  const domain = domainOf(sender);
  if (domain === null || dmarc?.result !== "pass" || dmarc.domain !== domain) {
    return "unverified";
  }
  const member = await drizzle(env.DB)
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, sender), memberMayAct(users.id)))
    .get();
  return member ? "verified" : "outside";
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
    original.length > 20_000 ||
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
        eq(teammatePrincipals.suffix, recipient.number ?? ""),
        memberMayAct(teammatePrincipals.sponsor)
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
  const parsedReply = contentOf(read);
  if (!parsedReply) {
    message.setReject("Only replies to an existing conversation are accepted.");
    return;
  }
  const { contact, original, subject, thread, messageId } = parsedReply;
  const badge = await badgeOf(env, read, contact);
  if (badge === "unverified" || (badge === "outside" && thread === undefined)) {
    message.setReject("Could not verify the sender.");
    return;
  }
  const id = await sha256Hex(
    JSON.stringify([recipient.address, contact, messageId])
  );
  const accepted = await agentOffice(env, mailbox.principal).receive({
    id,
    contact,
    original,
    subject,
    thread: thread ?? messageId,
    ...(badge === "verified" &&
    read.cc.some((a) => a.address.toLowerCase() === recipient.address) &&
    read.to.length === 1 &&
    read.to[0] &&
    z.email().safeParse(read.to[0].address).success
      ? { introduced: read.to[0].address.toLowerCase() }
      : {}),
    messageId,
    badge,
    address: recipient.address,
    principal: mailbox.principal,
    generation: mailbox.generation,
  });
  if (!accepted) {
    message.setReject("No matching conversation.");
  }
};
