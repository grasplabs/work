import { z } from "zod";

// Grasp's one mail sender: what an organization's mail may be, and the one
// place it goes out from, through a transport (`MailTransport`). The
// gateway runs it for every hosted organization (apps/gateway, its `Mail`
// entrypoint). It takes a mail as core hands it over (`EMAIL.send`, core's
// src/mail.ts) and answers as Cloudflare's `send_email` binding does: the
// message id, or an error whose `code` is one of Email Sending's
// (`E_…`), which core's mail outbox sorts into tried again or failed. What
// it holds a mail to, whoever asked:
//
// - From the one sender it is given alone: a mail from any other address
//   is refused (`E_SENDER_NOT_VERIFIED`), so nobody's mail goes out as
//   another's.
// - To one recipient, with no copies (`E_TOO_MANY_RECIPIENTS`).
// - A subject, a text and an HTML body of at most `mailMaxBytes` together
//   (`E_CONTENT_TOO_LARGE`); answers go where its own reply-to says.
// - No header but `List-Unsubscribe` and `Content-Language`
//   (`E_HEADER_NOT_ALLOWED`).

/** Who a mail is from: a name, and an address on a sending domain. */
export interface MailFrom {
  name: string;
  address: string;
}

/** The headers a mail may carry besides those the transport sets. */
export const mailHeaders = ["List-Unsubscribe", "Content-Language"] as const;

/** One mail, as a transport sends it. */
export interface Mail {
  from: MailFrom;
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  /** Only `mailHeaders`, by name. */
  headers: Record<string, string>;
}

/** What sends a mail: a mail service, behind one call. */
export interface MailTransport {
  /** Sends `mail`, answering its message id; throws an error with an `E_…` `code`. */
  send: (mail: Mail) => Promise<{ messageId: string }>;
}

/** The most bytes a mail's subject, text and HTML hold together: far past any of core's. */
export const mailMaxBytes = 1024 * 1024;

/** An error as Email Sending throws it, with its `code`. */
export const mailError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

/** A mail as core hands it over, the binding's `EmailMessageBuilder`. */
const handedSchema = z.object({
  from: z.object({ name: z.string(), email: z.string() }),
  to: z.unknown(),
  cc: z.unknown().optional(),
  bcc: z.unknown().optional(),
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  replyTo: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

const encoder = new TextEncoder();

/** Bytes of `text` as UTF-8. */
const bytesOf = (text: string): number => encoder.encode(text).byteLength;

/** Whether `name` is one of `mailHeaders`. */
const isMailHeader = (name: string): name is (typeof mailHeaders)[number] =>
  mailHeaders.some((allowed) => allowed === name);

/**
 * `handed` as the mail `from` sends, or the error that refuses it: as
 * Email Sending's own refusals, each with its code.
 */
export const mailOf = (handed: unknown, from: MailFrom): Mail => {
  const parsed = handedSchema.safeParse(handed);
  if (!parsed.success) {
    throw mailError("E_VALIDATION_ERROR", "Not a mail the sender takes");
  }
  const message = parsed.data;
  if (message.from.email !== from.address) {
    throw mailError("E_SENDER_NOT_VERIFIED", "Not the sender's address");
  }
  if (
    typeof message.to !== "string" ||
    message.cc !== undefined ||
    message.bcc !== undefined
  ) {
    throw mailError("E_TOO_MANY_RECIPIENTS", "One recipient, no copies");
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (!isMailHeader(name)) {
      throw mailError(
        "E_HEADER_NOT_ALLOWED",
        "A header the sender sets none of"
      );
    }
    headers[name] = value;
  }
  if (
    bytesOf(message.subject) + bytesOf(message.text) + bytesOf(message.html) >
    mailMaxBytes
  ) {
    throw mailError("E_CONTENT_TOO_LARGE", "Larger than a mail may be");
  }
  return {
    from,
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    headers,
  };
};

/** Sends `handed` from `from` through `transport`, once it is a mail the sender takes (`mailOf`). */
export const sendMail = async (
  transport: MailTransport,
  from: MailFrom,
  handed: unknown
): Promise<{ messageId: string }> => await transport.send(mailOf(handed, from));
