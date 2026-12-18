import {
  teammateMailDomain,
  teammateRecipientOf,
} from "@grasp-os/shared/inbound-mail";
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
// - To one address, with no copies, its reply-to one address too: never a
//   list, a name or a line break that would add a recipient or a header.
// - A subject on one line, and no header but `List-Unsubscribe` and
//   `Content-Language`, each with a value of its one form.
// - Anything else is `E_VALIDATION_ERROR`, as Email Sending answers an
//   invalid address or a malformed mail. Core's outbox ends a mail failed
//   on that code: it is never tried again.
// - At most `mailMaxBytes` together (`E_CONTENT_TOO_LARGE`).
// - A guest's sign-in code may say so (`signInCode`), for whoever counts
//   the organization's mail (the gateway's quota); no transport sends it on.

/** Who a mail is from: a name, and an address on a sending domain. */
export interface MailFrom {
  name: string;
  address: string;
}

/** One mail, as a transport sends it. */
export interface Mail {
  from: MailFrom;
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  /** Only `List-Unsubscribe` and `Content-Language`. */
  headers: Record<string, string>;
  /** Whether it is a guest's sign-in code, as core marks it: not sent on. */
  signInCode: boolean;
}

/** What sends a mail: a mail service, behind one call. */
export interface MailTransport {
  /** Sends `mail`, answering its message id; throws an error with an `E_…` `code`. */
  send: (mail: Mail) => Promise<{ messageId: string }>;
}

/** The most bytes a mail's addresses, subject, text, HTML and headers hold together: far past any of core's. */
export const mailMaxBytes = 1024 * 1024;

/** An error as Email Sending throws it, with its `code`. */
export const mailError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

/** One address alone: no name, no list, nothing after it. */
const addressSchema = z.email().max(254);

/** A mail as core hands it over, the binding's `EmailMessageBuilder`. */
const handedSchema = z.object({
  from: z.object({ name: z.string(), email: z.string() }),
  to: addressSchema,
  cc: z.never().optional(),
  bcc: z.never().optional(),
  // One header line: no control character, CR and LF among them, nor
  // Unicode's line and paragraph separators. 998 characters is Email
  // Sending's own limit.
  subject: z
    .string()
    .max(998)
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u),
  text: z.string(),
  html: z.string(),
  replyTo: addressSchema.optional(),
  signInCode: z.boolean().optional(),
  headers: z
    .strictObject({
      // One `mailto:` or `https:` address in angle brackets, as core's
      // (`<mailto:…?subject=Unsubscribe>`): printable ASCII, no space and
      // no second `<…>`.
      "List-Unsubscribe": z
        .string()
        .max(512)
        .regex(/^<(?:mailto:|https:\/\/)[!-;=?-~]+>$/u)
        .optional(),
      // One language tag (`en`, `pt-BR`).
      "Content-Language": z
        .string()
        .max(35)
        .regex(/^[a-z]{2,3}(?:-[\da-z]{1,8})*$/iu)
        .optional(),
    })
    .optional(),
});

const encoder = new TextEncoder();

/** Bytes of `texts` together, as UTF-8. */
const bytesOf = (texts: readonly string[]): number =>
  texts.reduce((sum, text) => sum + encoder.encode(text).byteLength, 0);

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
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  const { to, replyTo, subject, text, html, signInCode = false } = message;
  if (
    bytesOf([
      to,
      replyTo ?? "",
      subject,
      text,
      html,
      ...Object.entries(headers).flat(),
    ]) > mailMaxBytes
  ) {
    throw mailError("E_CONTENT_TOO_LARGE", "Larger than a mail may be");
  }
  return {
    from,
    to,
    subject,
    text,
    html,
    ...(replyTo === undefined ? {} : { replyTo }),
    headers,
    signInCode,
  };
};

/** Single angle-bracketed Message-ID for `In-Reply-To`. */
const messageIdHeaderPattern = /^<[!-;=?A-~]{1,240}@[!-;=?A-~]{1,240}>$/u;

/** Space-separated Message-IDs for `References`. */
const referencesHeaderPattern =
  /^<[!-;=?A-~]{1,240}@[!-;=?A-~]{1,240}>(?: <[!-;=?A-~]{1,240}@[!-;=?A-~]{1,240}>){0,19}$/u;

/** A managed Teammate mail handed by core (`<handle>.<org>-<4digits>@graspmail.com`). */
const teammateHandedSchema = z.object({
  from: z.object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\p{Cc}\u2028\u2029]*$/u),
    email: addressSchema,
  }),
  to: addressSchema,
  cc: z.never().optional(),
  bcc: z.never().optional(),
  subject: z
    .string()
    .max(998)
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u),
  text: z.string(),
  html: z.string(),
  replyTo: addressSchema.optional(),
  headers: z
    .strictObject({
      "In-Reply-To": z
        .string()
        .max(512)
        .regex(messageIdHeaderPattern)
        .optional(),
      References: z
        .string()
        .max(2048)
        .regex(referencesHeaderPattern)
        .optional(),
      "Auto-Submitted": z.enum(["auto-generated", "auto-replied"]).optional(),
      "Content-Language": z
        .string()
        .max(35)
        .regex(/^[a-z]{2,3}(?:-[\da-z]{1,8})*$/iu)
        .optional(),
    })
    .optional(),
});

/**
 * Validates an outbound email from a managed Teammate address belonging to
 * `organization` (`<handle>.<organization>-<4digits>@<domain>`).
 * Refuses any address belonging to another organization or stage domain
 * (`E_SENDER_NOT_VERIFIED`).
 */
export const teammateMailOf = (
  handed: unknown,
  organization: string,
  domain: string = teammateMailDomain
): Mail => {
  const parsed = teammateHandedSchema.safeParse(handed);
  if (!parsed.success) {
    throw mailError("E_VALIDATION_ERROR", "Not a mail the sender takes");
  }
  const message = parsed.data;
  const sender = teammateRecipientOf(message.from.email, domain);
  if (sender === undefined || sender.organization !== organization) {
    throw mailError("E_SENDER_NOT_VERIFIED", "Not the sender's address");
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  const { to, replyTo, subject, text, html } = message;
  if (
    bytesOf([
      to,
      replyTo ?? "",
      subject,
      text,
      html,
      ...Object.entries(headers).flat(),
    ]) > mailMaxBytes
  ) {
    throw mailError("E_CONTENT_TOO_LARGE", "Larger than a mail may be");
  }
  return {
    from: { name: message.from.name, address: sender.address },
    to,
    subject,
    text,
    html,
    replyTo: replyTo ?? sender.address,
    headers,
    signInCode: false,
  };
};
