import { cloudflareTransport } from "@grasp-os/mail/cloudflare";
import { mailError, sendMail } from "@grasp-os/mail/sender";
import type { MailTransport } from "@grasp-os/mail/sender";
import { smtpTransport } from "@grasp-os/mail/smtp";
import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { log } from "@grasp-os/shared/log";
import { platformMailSender, stageNamed } from "@grasp-os/shared/names";
import { connect } from "cloudflare:sockets";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

// The gateway's mail (@grasp-os/mail): every hosted organization's core
// sends its mail through its `EMAIL` binding, which the admin binds to
// this entrypoint with props naming the organization. The mail goes out
// from the stage's one sender (`platformMailSender`) through the stage's
// transport (`MAIL_TRANSPORT`): `cloudflare`, the `MAIL` binding, Email
// Sending, locked to that address; or `smtp`, a provider's submission
// server (`SMTP`, its password in Secrets Store), such as one that
// processes mail in the EU. No core holds a binding or a secret that
// sends mail, and none sends as another.
// It answers as the binding does, its errors carrying Email Sending's
// `code`, so core's mail outbox (core's src/mail.ts) is the same wherever
// it runs. Logged: the organization and what became of the mail, never an
// address, a subject or a word of it.

/** What the gateway's mail binds. */
interface MailEnv {
  STAGE: string;
  /** Which transport sends: `cloudflare` or `smtp`. */
  MAIL_TRANSPORT: string;
  MAIL: SendEmail;
  /** Where and as whom `smtp` logs in, but its password. */
  SMTP?: unknown;
  /** `smtp`'s password, from Secrets Store. */
  SMTP_PASSWORD?: { get: () => Promise<string> };
}

/** The `SMTP` var: the server, its port and the username. */
const smtpSchema = z.strictObject({
  host: z.string().min(1),
  port: z.union([z.literal(465), z.literal(587)]),
  username: z.string().min(1),
});

/**
 * The stage's transport, as its config names it. A transport set up only
 * in part sends nothing (`E_SENDER_DOMAIN_NOT_CONFIGURED`), and says so.
 */
const transportOf = async (env: MailEnv): Promise<MailTransport> => {
  if (env.MAIL_TRANSPORT === "cloudflare") {
    return cloudflareTransport(env.MAIL);
  }
  const settings = smtpSchema.safeParse(env.SMTP);
  if (
    env.MAIL_TRANSPORT !== "smtp" ||
    !settings.success ||
    env.SMTP_PASSWORD === undefined
  ) {
    throw mailError("E_SENDER_DOMAIN_NOT_CONFIGURED", "No transport set up");
  }
  return smtpTransport(connect, {
    ...settings.data,
    password: await env.SMTP_PASSWORD.get(),
  });
};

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
      const sent = await sendMail(
        await transportOf(this.env),
        platformMailSender(stage),
        message
      );
      log.info("gateway.mail_sent", { organization });
      return sent;
    } catch (error) {
      log.warn("gateway.mail_not_sent", { organization, code: codeOf(error) });
      throw error;
    }
  }
}
