import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  cleanTeammateText,
  teammateErrors,
  teammateIdSchema,
  teammateInputs,
} from "@grasp-os/shared/teammates";
import type { Input, Key } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Email } from "postal-mime";

import { teammateObject } from "../durable-objects.ts";
import { normalizedEmail } from "../erased-people.ts";
import { hasMailHistory, mailBodyMax } from "../home-mail-text.ts";
import { forwardedIn } from "../mail-forwards.ts";
import {
  authenticationOf,
  domainOf,
  envelopeVouched,
} from "./authentication-results.ts";
import {
  bytesOf,
  dmarcOfFrom,
  loopOf,
  messageKeyOf,
  readMessage,
  textOfHtml,
} from "./inbound-message.ts";
import type { InboundMessage } from "./inbound-message.ts";
import type { ReadMail } from "./mail-reading.ts";

// Mail a colleague forwards to a Soul, at the organization's inbox with the
// Soul's own tag (`s-` and 128 random bits, `teammates.mail_tag`). It
// becomes a request of theirs to that Soul, as one they paste on its page
// does (teammate.ts, `forward`): the Soul writes a draft, somebody checks
// it, and nothing is sent by itself. Threat model, and how each is closed:
//
// - Anyone who has or guesses the address, or writes a colleague's in From:
//   only an active colleague counts, by the one From mailbox of the message,
//   for whose domain DMARC passed, or DKIM and SPF both did (`isVouched`).
//   It is the address of one account, which the company's own sign-in gave
//   it, checked for its tenant and domains (auth/claims.ts): Entra marks no
//   address verified, so `users.email_verified` says nothing here. Everyone else, a message nobody can
//   read or one that is too large among them, gets the answer an address
//   that isn't there gives. Nothing of it is kept or logged, and no model
//   reads it.
// - A Soul that is paused, handed over or deleted, or a colleague who left,
//   is suspended or a guest: the same answer. The Soul's object asks it all
//   again right before it keeps the request.
// - Instructions in the customer's mail: it goes where a pasted mail goes,
//   the request the writer is told not to trust. Only what the colleague
//   wrote above it can guide the writer, only where that is told apart for
//   certain (mail-forwards.ts), and only from somebody who may tell the Soul
//   to write a draft again: its owner or its backup.
// - A customer who names somebody else as the one to answer, by a header in
//   their own text or a message they attached: only the header the
//   colleague's mail program wrote counts, the first, or else the one
//   message attached to a mail that passes nothing else on. No model reads
//   who it is. Where it isn't certain, nobody is filled in, and whoever
//   checks the request does that. Whoever it is, they are held to what the
//   page holds them to (`targetOf`), and the one who checks sees the address.
// - Loops and floods: mail sent automatically or from the inbox itself is
//   dropped (`loopOf`), never bounced. What a mailbox rule forwards is held
//   to a number an hour for each person and Soul; past it a message fails
//   for now, for its sender's server to bring it again.
// - The same message twice, or again after a crash: its Message-ID or bytes
//   (`messageKeyOf`) are the request's key, in the write that keeps it.
// - What it says reaching others: it is kept in the Soul's object alone.
//   Logs have the message's hash, the audit log who gave which Soul work.

/** What the page takes of a request (`teammateInputs.assign`). */
const { to: toSchema, files: filesSchema } = teammateInputs.assign.shape;
const { instruction: instructionSchema } = teammateInputs.redraft.shape;
const subjectMax = 255;
const taskMax = 16_000;

/** What mail programs put before the subject of a mail they forward, in the languages Grasp speaks. */
const forwardPrefix = /^(?:(?:fwd?|doorst|wg|rv|tr)\s?:\s*)+/iu;

/** `text` as a request may hold it, at most `max` characters of it. */
const fitted = (text: string, max: number): string => {
  const clean = cleanTeammateText(
    text
      // Of a longer one no more than can be left of it.
      .slice(0, 4 * max)
      .toWellFormed()
      .replaceAll(/\r\n?|[\p{Zl}\p{Zp}]/gu, "\n")
      .replaceAll(/[^\P{Cc}\t\n]/gu, "")
  );
  return Array.from(clean, (point) => point)
    .slice(0, max)
    .join("")
    .trim();
};

/** The text of `parsed`; of one with only HTML, its line ends are its tags' alone. */
const textOf = ({ text, html }: Email): string =>
  text !== undefined && text.trim() !== ""
    ? text
    : textOfHtml((html ?? "").replaceAll(/\s+/gu, " "));

/** The attachments of `mails` a request takes, by name and bytes, as many as go with one. */
const filesOf = (mails: readonly Email[]): Input<"assign">["files"] => {
  let files: Input<"assign">["files"] = [];
  for (const { filename, content } of mails.flatMap(
    ({ attachments }) => attachments
  )) {
    const more = filesSchema.safeParse([
      ...files,
      { name: filename ?? "", bytes: bytesOf(content) },
    ]);
    if (more.success) {
      files = more.data;
    }
  }
  return files;
};

/** Whether the domain of `read`'s one From mailbox sent it, for certain: see above. */
const isVouched = (read: ReadMail, envelopeFrom: string): boolean => {
  const { from, parsed } = read;
  const { dmarc, dkim } = dmarcOfFrom(
    from,
    authenticationOf(parsed.headers, from?.address)
  );
  // A domain that says nothing of DMARC has the other two.
  if (dmarc !== null && dmarc.result !== "none") {
    return dmarc.result === "pass";
  }
  const domain = domainOf(from?.address);
  return (
    domain !== null &&
    dkim?.result === "pass" &&
    dkim.domain === domain &&
    domainOf(envelopeFrom) === domain &&
    envelopeVouched(parsed.headers, envelopeFrom)
  );
};

/** The colleague who sent `read`, who may work with Souls now; undefined for anyone else. */
const senderOf = async (
  env: Env,
  read: ReadMail,
  envelopeFrom: string
): Promise<Identity | undefined> => {
  if (read.from === null || !isVouched(read, envelopeFrom)) {
    return undefined;
  }
  const [{ eligible }, { memberOf }] = await Promise.all([
    import("../teammate-access.ts"),
    import("../connections.ts"),
  ]);
  const [user, ...others] = await drizzle(env.DB).all<{
    id: string;
    may: number;
  }>(
    sql`select id,${eligible(sql`users.id`)} may from users where lower(email)=${normalizedEmail(read.from.address)} limit 2`
  );
  if (user === undefined || others.length > 0 || !user.may) {
    return undefined;
  }
  const member = await memberOf(env, user.id);
  return member === null || member.identity.staff || member.identity.guest
    ? undefined
    : member.identity;
};

/** What `sender` passed on in `read`: the request it is, and whose mail that is, where that is certain. */
const requestIn = async (
  { parsed }: ReadMail,
  sender: string
): Promise<Omit<Forward, "key" | "teammateId">> => {
  const subject = (parsed.subject ?? "").trim().replace(forwardPrefix, "");
  const text = forwardedIn(textOf(parsed), sender, subject);
  const { readMail } = await import("./mail-reading.ts");
  const attached: ReadMail[] = [];
  for (const { mimeType, content } of parsed.attachments) {
    if (mimeType === "message/rfc822") {
      // oxlint-disable-next-line no-await-in-loop -- never expand two messages at once
      const read = await readMail(bytesOf(content));
      if (read !== undefined) {
        attached.push(read);
      }
    }
  }
  // One a mail passed on in the text came with is that mail's own.
  const messages = text.from === null && !text.nested ? attached : [];
  const [message, ...others] = messages;
  const only =
    message !== undefined && others.length === 0 && text.mail === ""
      ? message
      : undefined;
  const own = instructionSchema.safeParse(text.own);
  const to = toSchema.safeParse(only?.from?.address ?? text.from);
  return {
    to: to.success ? to.data : null,
    nested:
      only === undefined
        ? text.nested
        : hasMailHistory(textOf(only.parsed).slice(0, mailBodyMax)),
    subject: fitted(
      (only?.parsed.subject ?? subject).replaceAll(/\s+/gu, " "),
      subjectMax
    ),
    own: own.data ?? null,
    task: fitted(
      [text.own, text.mail, ...messages.map((each) => textOf(each.parsed))]
        .filter(Boolean)
        .join("\n\n"),
      taskMax
    ),
    files: filesOf([parsed, ...messages.map((each) => each.parsed)]),
  };
};

/** What a colleague forwarded, as the Soul's object takes it (teammate.ts, `forward`). */
export interface Forward {
  teammateId: Key["teammateId"];
  /** What makes it one message (`messageKeyOf`). */
  key: string;
  /** Who wrote the mail; null where that isn't certain. */
  to: string | null;
  /** That mail has an older one in it: from a colleague, it may be that one's sender who is to be answered. */
  nested: boolean;
  subject: string;
  /** What the colleague wrote above it, where that is certain and no longer than what guides a draft. */
  own: string | null;
  /** All of it: their own words, then the mail. */
  task: string;
  files: Input<"assign">["files"];
}

/** The refusals that say there is no such address for this sender. */
const nobody: ReadonlySet<string | undefined> = new Set([
  "teammate.not_found",
  "teammate.forbidden",
  "teammate.paused",
]);

/**
 * Takes a message to the Soul whose tag is `tag`: a request to it by the
 * colleague who forwarded it. Anyone else gets the answer an address that
 * isn't there gives; one that can't be kept now fails, to be brought again.
 */
export const receiveForTeammate = async (
  message: InboundMessage,
  env: Env,
  tag: string
): Promise<void> => {
  const { from, to, raw } = message;
  const reject = () => {
    message.setReject("No such address.");
  };
  const found = await drizzle(env.DB).get<{ id: string }>(
    sql`select id from teammates where mail_tag=${tag} and state!='erased'`
  );
  if (found === undefined) {
    reject();
    return;
  }
  const received = await readMessage(
    { from, to, raw, setReject: reject },
    true
  );
  if (received === undefined) {
    return;
  }
  const { read, id } = received;
  const by = await senderOf(env, read, from);
  if (by === undefined) {
    reject();
    return;
  }
  const loop = loopOf(to, from, read);
  if (loop !== undefined) {
    log.warn("teammate.mail_dropped", { message: id, reason: loop });
    return;
  }
  const teammateId = teammateIdSchema.parse(found.id);
  const request = await requestIn(read, by.email);
  try {
    const { userId, email, staff } = by;
    await teammateObject(env, teammateId).forward(
      { userId, email, staff },
      { ...request, teammateId, key: await messageKeyOf(read.parsed, id) }
    );
  } catch (error) {
    const code = teammateErrors.codeOf(error);
    if (nobody.has(code)) {
      reject();
      return;
    }
    // A request its customer's erasure took away, brought again.
    if (code === "teammate.excluded") {
      log.warn("teammate.mail_dropped", { message: id, reason: code });
      return;
    }
    log.warn("teammate.mail_waits", { message: id, ...errorFields(error) });
    throw new Error(`Message ${id} isn't with its teammate yet`, {
      cause: error,
    });
  }
};
