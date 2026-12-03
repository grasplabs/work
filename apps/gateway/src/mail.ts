import { cloudflareTransport } from "@grasp-os/mail/cloudflare";
import { mailError, mailOf } from "@grasp-os/mail/sender";
import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { log } from "@grasp-os/shared/log";
import { platformMailSender, stageNamed } from "@grasp-os/shared/names";
import { WorkerEntrypoint } from "cloudflare:workers";

// The gateway's mail (@grasp-os/mail): every hosted organization's core
// sends its mail through its `EMAIL` binding, which the admin binds to
// this entrypoint with props naming the organization. The mail goes out
// from the stage's one sender (`platformMailSender`) through the `MAIL`
// binding, Cloudflare's Email Sending, locked to that address: no core
// holds a binding or a secret that sends mail, and none sends as another.
// It answers as the binding does, its errors carrying Email Sending's
// `code`, so core's mail outbox (core's src/mail.ts) is the same wherever
// it runs.
//
// The sending domain is every organization's, so one organization's mail
// is held to `MAIL_LIMIT` a minute (wrangler.jsonc says how many, and
// why), counted by Cloudflare per organization: past it, the mail is
// refused as Email Sending refuses a burst (`E_RATE_LIMIT_EXCEEDED`),
// which core's outbox tries again later with a backoff. Only a mail the
// sender takes counts. Logged: the organization, what became of the mail
// and Email Sending's message id for it, never an address, a subject or a
// word of it.

/** What the gateway's mail binds. */
interface MailEnv {
  STAGE: string;
  MAIL: SendEmail;
  MAIL_LIMIT: RateLimit;
}

/** The organization a binding's props name, or undefined for none. */
const organizationOf = (props: unknown): string | undefined => {
  const organization: unknown =
    typeof props === "object" && props !== null
      ? Reflect.get(props, "organization")
      : undefined;
  return typeof organization === "string" && clientIdPattern.test(organization)
    ? organization
    : undefined;
};

/** The `E_…` code of what a send threw, or `unknown`. */
const codeOf = (error: unknown): string => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" ? code : "unknown";
};

export class Mail extends WorkerEntrypoint<MailEnv> {
  /** Sends one of the organization's mails, as `send_email`'s `send` does. */
  async send(message: unknown): Promise<EmailSendResult> {
    const props: unknown = Reflect.get(this.ctx, "props");
    const organization = organizationOf(props);
    const stage = stageNamed(this.env.STAGE);
    if (organization === undefined || stage === undefined) {
      log.warn("gateway.mail_refused", {
        organization: organization ?? "none",
      });
      throw mailError("E_SENDER_NOT_VERIFIED", "Not a sender here");
    }
    try {
      const mail = mailOf(message, platformMailSender(stage));
      const { success } = await this.env.MAIL_LIMIT.limit({
        key: organization,
      });
      if (!success) {
        throw mailError(
          "E_RATE_LIMIT_EXCEEDED",
          "More mail than an organization sends a minute"
        );
      }
      const sent = await cloudflareTransport(this.env.MAIL).send(mail);
      log.info("gateway.mail_sent", {
        organization,
        messageId: sent.messageId,
      });
      return sent;
    } catch (error) {
      log.warn("gateway.mail_not_sent", { organization, code: codeOf(error) });
      throw error;
    }
  }
}
