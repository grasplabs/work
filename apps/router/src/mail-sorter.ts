import { readAtMost } from "@grasp-os/shared/http";
import { inboundRecipientOf } from "@grasp-os/shared/inbound-mail";
import { log } from "@grasp-os/shared/log";
import {
  inboundMailMaxBytes,
  mailIngressRequest,
  mailRejectedStatus,
} from "@grasp-os/shared/mail-ingress";
import {
  clientDomain,
  inboundMailDomain,
  stageNamed,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import { newClientIdSchema } from "@grasp-os/shared/router";

import { routeFor, toCore } from "./routes.ts";

/**
 * The host of the client whose inbox `to` is for in `stage`: an address
 * at the stage's inbound mail domain whose inbox's local part
 * (@grasp-os/shared/inbound-mail: before any `+`, in lower case) is a
 * client id (`newClientIdSchema`), `<id>.<clientDomain>`, which the
 * hostname map is then asked for. Undefined for any other domain, or a
 * local part no client can have as its id, a reserved one included, so no
 * mail reaches the admin's, the auth relay's or another platform host
 * whatever the map holds; and for a router whose STAGE names no stage.
 * Only the recipient is read, and only its inbox chooses the client.
 */
const clientHostOfMail = (
  to: string,
  stage: Stage | undefined
): string | undefined => {
  const recipient = inboundRecipientOf(to);
  if (stage === undefined || recipient === undefined) {
    return undefined;
  }
  const at = recipient.inbox.lastIndexOf("@");
  const id = recipient.inbox.slice(0, at);
  return recipient.inbox.slice(at + 1) === inboundMailDomain(stage) &&
    newClientIdSchema.safeParse(id).success
    ? `${id}.${clientDomain(stage)}`
    : undefined;
};

/** The most of core's reason for a bounce the sender is told. */
const maxBounceReason = 500;

/**
 * The reason the sender reads for a message core bounced: core's own, as
 * its answer gives it, or a plain one when that isn't a short string.
 */
const bounceReason = (answer: unknown): string => {
  const reason: unknown =
    typeof answer === "object" && answer !== null
      ? Reflect.get(answer, "reason")
      : undefined;
  return typeof reason === "string" &&
    reason !== "" &&
    reason.length <= maxBounceReason
    ? reason
    : "The message can't be delivered.";
};

/**
 * Sorts the mail Email Routing hands the router (one catch-all on the
 * stage's inbound mail domain, `inboundMailDomain`) to the client whose
 * inbox it is for, and to no other: unknown, the message bounces
 * (`clientHostOfMail`). Passes the raw message on to that client's core,
 * signed for exactly its whole recipient, tag and all, its sender and
 * bytes (@grasp-os/shared/mail-ingress), and keeps nothing of it. Core's
 * answer is the message's: taken, bounced with core's reason, or
 * anything else failed for now (thrown), so Email Routing tells the
 * sender to try again. Logs the client's host, the message's hash and
 * size, never an address or what it says; nothing of a message it
 * bounces as unknown.
 */
export const sortMail = async (
  message: ForwardableEmailMessage,
  env: Env
): Promise<void> => {
  const host = clientHostOfMail(message.to, stageNamed(env.STAGE));
  // Thrown when the map or the key can't be read: failed for now, never
  // sent anywhere else.
  const route = host === undefined ? null : await routeFor(host, env);
  if (host === undefined || route === null) {
    log.info("router.mail_unrouted", {});
    message.setReject("No such address.");
    return;
  }
  const raw =
    message.rawSize > inboundMailMaxBytes
      ? undefined
      : await readAtMost(message.raw, inboundMailMaxBytes);
  if (raw === undefined) {
    log.info("router.mail_too_large", { host, size: message.rawSize });
    message.setReject("The message is too large.");
    return;
  }
  const { mail, request } = await mailIngressRequest(
    `https://${host}`,
    route.secret,
    {
      to: message.to,
      from: message.from,
      raw,
      sentAt: new Date().toISOString(),
    }
  );
  const response = await toCore(route, request, env);
  const fields = {
    host,
    message: mail.sha256,
    size: mail.size,
    status: response.status,
  };
  if (response.status === mailRejectedStatus) {
    log.info("router.mail_bounced", fields);
    message.setReject(bounceReason(await response.json().catch(() => null)));
    return;
  }
  await response.body?.cancel();
  if (response.status !== 202) {
    log.error("router.mail_failed", fields);
    throw new Error(
      `Core didn't take message ${mail.sha256} (${response.status})`
    );
  }
  log.info("router.mail_delivered", fields);
};
