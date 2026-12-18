import { cloudflareTransport } from "@grasp-os/mail/cloudflare";
import { mailError, mailOf, teammateMailOf } from "@grasp-os/mail/sender";
import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { teammateRecipientOf } from "@grasp-os/shared/inbound-mail";
import { log } from "@grasp-os/shared/log";
import {
  platformMailSender,
  stageNamed,
  teammateMailDomainForStage,
} from "@grasp-os/shared/names";
import { releasedAnswer } from "@grasp-os/shared/rpc-answers";
import { WorkerEntrypoint } from "cloudflare:workers";

import { quotaOf } from "./mail-quota.ts";
import type { QuotaEnv } from "./mail-quota.ts";

// The gateway's mail (@grasp-os/mail): every hosted organization's core
// sends its mail through its `EMAIL` binding, which the deployer binds to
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
// which core's outbox tries again a minute later. Then its day: the
// organization's own quota (mail-quota.ts) refuses a mail past its daily
// limit (`E_DAILY_LIMIT_EXCEEDED`, saying the `limit`; a guest's sign-in
// code, which core marks, is neither held to it nor counted) and every
// mail while staff stopped it (`E_ACCOUNT_SUSPENDED`). A mail the sender
// refuses counts towards neither; every one it hands Email Sending counts
// towards both, whatever Email Sending answers, but for a code's day. Logged: the organization, what became of the mail
// and Email Sending's message id for it, never an address, a subject or a
// word of it.

/** What the gateway's mail binds. */
interface MailEnv extends QuotaEnv {
  STAGE: string;
  MAIL: SendEmail;
  TEAMMATE_MAIL: SendEmail;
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

/** Email Sending's code for its own failure, which core tries again. */
const internalError = "E_INTERNAL_SERVER_ERROR";

/** The `E_…` code of what a send threw; Email Sending's own failure for none. */
const codeOf = (error: unknown): string => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" && /^E_[A-Z_]+$/u.test(code)
    ? code
    : internalError;
};

export class Mail extends WorkerEntrypoint<MailEnv> {
  /** Sends one of the organization's mails, as `send_email`'s `send` does. */
  async send(message: unknown): Promise<EmailSendResult> {
    const props: unknown = Reflect.get(this.ctx, "props");
    const organization = organizationOf(props);
    if (organization === undefined) {
      log.warn("gateway.mail_refused", { organization: "none" });
      throw mailError("E_SENDER_NOT_VERIFIED", "Not a sender here");
    }
    // The gateway's own setting: core tries the mail again once it's fixed.
    const stage = stageNamed(this.env.STAGE);
    if (stage === undefined) {
      log.error("gateway.mail_no_stage", { organization });
      throw mailError(internalError, "The gateway has no stage");
    }
    try {
      const fromField: unknown =
        typeof message === "object" && message !== null
          ? Reflect.get(message, "from")
          : undefined;
      const senderEmail: unknown =
        typeof fromField === "object" && fromField !== null
          ? Reflect.get(fromField, "email")
          : undefined;
      const teammateDomain = teammateMailDomainForStage(stage);
      const isTeammateSender =
        typeof senderEmail === "string" &&
        (teammateRecipientOf(senderEmail, teammateDomain) !== undefined ||
          teammateRecipientOf(senderEmail) !== undefined);
      const mail = isTeammateSender
        ? teammateMailOf(message, organization, teammateDomain)
        : mailOf(message, platformMailSender(stage));
      const { success } = await this.env.MAIL_LIMIT.limit({
        key: organization,
      });
      if (!success) {
        throw mailError(
          "E_RATE_LIMIT_EXCEEDED",
          "More mail than an organization sends a minute"
        );
      }
      const admission = await quotaOf(this.env, organization).admit(
        mail.signInCode
      );
      if (admission.outcome === "stopped") {
        throw mailError("E_ACCOUNT_SUSPENDED", "Its mail is stopped");
      }
      if (admission.outcome === "capped") {
        throw Object.assign(
          mailError("E_DAILY_LIMIT_EXCEEDED", "Its mail for today is sent"),
          { limit: admission.cap }
        );
      }
      // Route onboarding mail strictly through `MAIL` (locked to the stage's
      // single onboarding address) and managed Teammate mail strictly through
      // `TEAMMATE_MAIL` (validated above against org + stage teammate domain).
      const binding = isTeammateSender ? this.env.TEAMMATE_MAIL : this.env.MAIL;
      const sent = await cloudflareTransport(binding).send(mail);
      log.info("gateway.mail_sent", {
        organization,
        messageId: sent.messageId,
      });
      // As data: with Email Sending's disposer on it, it would hold this
      // call open until core let go of it.
      return releasedAnswer(sent);
    } catch (error) {
      // Answered in one shape whatever threw it: a fresh error with the
      // code as its own property, which crosses the binding back to core.
      // A daily limit's refusal says the limit, for the company's admin.
      const code = codeOf(error);
      const limit: unknown =
        typeof error === "object" && error !== null
          ? Reflect.get(error, "limit")
          : undefined;
      log.warn("gateway.mail_not_sent", { organization, code });
      throw Object.assign(
        mailError(code, "The mail wasn't sent"),
        typeof limit === "number" ? { limit } : {}
      );
    }
  }
}
