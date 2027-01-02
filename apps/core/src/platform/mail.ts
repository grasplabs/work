import { mailErrorCode, passingMailErrors } from "@grasp-os/mail/codes";
import { deploymentConfig } from "@grasp-os/shared/config";
import {
  mailFromSchema,
  mailInboxSchema,
} from "@grasp-os/shared/deployment-config";
import type { MailFrom } from "@grasp-os/shared/deployment-config";

// Sending one email, as the mail outbox (mail-outbox.ts) hands it over:
// from `MAIL_FROM`, through the `EMAIL` binding. The binding is the adapter
// interface, as core's R2 bindings are (on-prem/r2.ts): hosted, the admin
// binds it to the gateway's `Mail` entrypoint (apps/gateway), which sends
// from the stage's one sender through Email Sending and answers as
// `send_email` does; in local dev it is Email Sending's own binding. Where
// it is unbound, as on plain workerd, or `MAIL_FROM` is unset, nothing is
// sent and the mail fails with the reason: never silently.
//
// What Email Sending answers, sorted here: its rate limit, or the
// gateway's per organization, holds the mail back for a minute (`busy`);
// a daily limit, its or the gateway's per organization, until it frees
// up (`capped`, with the limit when the gateway says it; the outbox says
// how long, mail-outbox.ts); a passing failure
// is tried again later (`retry`); anything else ends the mail (`failed`),
// a suppressed recipient, an unverified sender and mail staff stopped
// (`E_ACCOUNT_SUSPENDED`) among them, with the code as the reason. Neither the mail's words nor its recipient are logged
// here: a mail can carry someone's interview link.

/** One email, as it goes out: its words are already filled in. */
export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where a reply goes, when not to `MAIL_FROM`. */
  replyTo?: string;
  /** A `mailto:` or `https:` address that stops these mails (`List-Unsubscribe`). */
  unsubscribe?: string;
  /** The mail's language (`Content-Language`). */
  language?: string;
  /**
   * Whether it is a guest's sign-in code: the gateway neither holds those
   * to the organization's daily limit nor counts them (its
   * src/mail-quota.ts).
   */
  signInCode?: true;
}

/** What sends mail: the `EMAIL` binding's `send`, or on-prem's own. */
export interface MailTransport {
  send: (message: EmailMessageBuilder) => Promise<EmailSendResult>;
}

/** What became of one try at sending. */
export type SendOutcome =
  | { outcome: "sent"; messageId: string }
  | { outcome: "busy"; reason: string }
  | { outcome: "capped"; reason: string; limit: number | null }
  | { outcome: "retry"; reason: string }
  | { outcome: "failed"; reason: string };

/** Nothing sends mail here: no `EMAIL` bound. */
const noSender = "mail.no_sender";
/** Nobody to send it from: `MAIL_FROM` unset, or not one core takes. */
export const noFrom = "mail.no_from";

/** Email Sending's code for a send past its rate limit, or the gateway's. */
const rateLimited = "E_RATE_LIMIT_EXCEEDED";

/** Email Sending's code for a send past its daily quota, or the gateway's daily limit. */
export const dailyLimited = "E_DAILY_LIMIT_EXCEEDED";

/** Email Sending's code for an account it paused: the gateway's for mail staff stopped. */
export const mailStopped = "E_ACCOUNT_SUSPENDED";

/** Email Sending's code when the sender address isn't verified or allowed here. */
export const senderNotVerified = "E_SENDER_NOT_VERIFIED";

/** Email Sending's code when the recipient's address is suppressed upstream. */
export const recipientSuppressed = "E_RECIPIENT_SUPPRESSED";

/** Why a mail failed where nothing was the matter with whom it went to: it never left, and can go once a sender is there. */
export const neverLeft: readonly string[] = [
  noSender,
  noFrom,
  mailStopped,
  senderNotVerified,
];

/**
 * Whether the deployment's mail goes out, as one try says: sent (or
 * refused only over the recipient upstream, which passed the sender), or
 * refused because staff stopped it; undefined for a try that says neither.
 * Every send notes it (the onboarding store's `noteMailFlow`), for the
 * company's admin's notice.
 */
export const mailFlowOf = (sent: SendOutcome): boolean | undefined => {
  if (
    sent.outcome === "sent" ||
    (sent.outcome === "failed" && sent.reason === recipientSuppressed)
  ) {
    return true;
  }
  return sent.outcome === "failed" && sent.reason === mailStopped
    ? false
    : undefined;
};

/** Who the deployment's mail is from (`MAIL_FROM`); undefined while unset. */
export const mailFrom = (env: Pick<Env, "MAIL_FROM">): MailFrom | undefined =>
  deploymentConfig(mailFromSchema, "MAIL_FROM", env.MAIL_FROM);

/** The domain the deployment's mail is from (`MAIL_FROM`'s address); null while unset. */
export const mailDomain = (env: Pick<Env, "MAIL_FROM">): string | null =>
  mailFrom(env)?.address.split("@").at(-1)?.toLowerCase() ?? null;

/**
 * The one address the organization receives mail at (`MAIL_INBOX`, plain
 * text, @grasp-os/shared/inbound-mail); undefined while unset or not one,
 * when no mail reaches it.
 */
export const mailInbox = (env: Pick<Env, "MAIL_INBOX">): string | undefined =>
  mailInboxSchema.safeParse(env.MAIL_INBOX).data;

/** The deployment's mail sender, or undefined where nothing is bound. */
const transportOf = (
  env: Partial<Pick<Env, "EMAIL">>
): MailTransport | undefined => env.EMAIL;

/**
 * Whether the deployment can send mail where it runs: something is bound
 * to send it (`EMAIL`), as nothing is on-prem without a sender. A sender
 * left unset (`MAIL_FROM`) is a setting to fix, not the hosting: each mail
 * then fails, saying so.
 */
export const mailSends = (env: Partial<Pick<Env, "EMAIL">>): boolean =>
  transportOf(env) !== undefined;

/**
 * Sends `mail` once, and says what became of it. Throws nothing: what the
 * binding threw is sorted into `retry` or `failed`, and an error without
 * Email Sending's code (the binding unreachable, say) is tried again.
 */
export const sendMail = async (
  env: Partial<Pick<Env, "EMAIL">> & Pick<Env, "MAIL_FROM">,
  mail: OutgoingMail
): Promise<SendOutcome> => {
  const transport = transportOf(env);
  if (transport === undefined) {
    return { outcome: "failed", reason: noSender };
  }
  const from = mailFrom(env);
  if (from === undefined) {
    return { outcome: "failed", reason: noFrom };
  }
  const headers: Record<string, string> = {};
  if (mail.unsubscribe !== undefined) {
    headers["List-Unsubscribe"] = `<${mail.unsubscribe}>`;
  }
  if (mail.language !== undefined) {
    headers["Content-Language"] = mail.language;
  }
  try {
    // A sign-in code says so beside what Email Sending reads, which only
    // the gateway's `Mail` takes.
    const message: EmailMessageBuilder & { signInCode?: true } = {
      from: { name: from.name, email: from.address },
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      ...(mail.replyTo === undefined ? {} : { replyTo: mail.replyTo }),
      headers,
      ...(mail.signInCode === true ? { signInCode: true } : {}),
    };
    const { messageId } = await transport.send(message);
    return { outcome: "sent", messageId };
  } catch (error) {
    const code = mailErrorCode(error);
    if (code === undefined) {
      return { outcome: "retry", reason: "mail.unreachable" };
    }
    if (code === rateLimited) {
      return { outcome: "busy", reason: code };
    }
    if (code === dailyLimited) {
      const limit: unknown =
        typeof error === "object" && error !== null
          ? Reflect.get(error, "limit")
          : undefined;
      return {
        outcome: "capped",
        reason: code,
        limit: Number.isSafeInteger(limit) ? Number(limit) : null,
      };
    }
    return passingMailErrors.has(code)
      ? { outcome: "retry", reason: code }
      : { outcome: "failed", reason: code };
  }
};
