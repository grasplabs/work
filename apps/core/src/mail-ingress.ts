import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { requestErrors } from "@grasp-os/shared/errors";
import { readAtMost } from "@grasp-os/shared/http";
import { log } from "@grasp-os/shared/log";
import {
  mailFromHeader,
  mailIngressMaxBytes,
  mailIngressMaxSkewMs,
  mailRejectedStatus,
  mailSentAtHeader,
  mailSha256Header,
  mailSignatureHeader,
  mailSizeHeader,
  mailToHeader,
  verifyMail,
} from "@grasp-os/shared/mail-ingress";
import type { SignedMail } from "@grasp-os/shared/mail-ingress";
import { routerHostKey } from "@grasp-os/shared/router";

import { signInConfig } from "./auth/config.ts";
import { errorResponse } from "./errors.ts";
import { acceptedSecrets } from "./router-secret.ts";
import { receiveEmail } from "./workflows/inbound-email.ts";

// Raw mail over HTTP (@grasp-os/shared/mail-ingress): the router's mail
// sorter, or an on-prem mail bridge, hands core a message as Email
// Routing would, and core takes it with the same `receiveEmail`. Its
// answer is the message's disposition: 202 taken, 422 bounced for good
// (with the reason), anything else failed for now, for the sender to try
// again. A reply to a run's mail reports what Email Routing's own ARC set
// on top of the message says (workflows/authentication-results.ts), and
// that set's SPF result decides whether the envelope sender stands in for
// a From core can't read, for an email trigger's run as for a reply, and
// whether it makes a stamped message a run's own (`envelopeVouched`,
// workflows/mail-stamps.ts): a bridge with no Email Routing in front must
// seal what it hands over with an ARC set of its own, or remove every ARC
// set under Email Routing's authserv-id, as RFC 8601 5 asks of a border
// server, or a sender's own would be reported and believed. Core never
// trusts the bridge's own set, so behind one no envelope sender is
// vouched for: a run's mail to its deployment's own email triggers starts
// new roots there, bounded by each trigger's hourly limit alone.

/** A request's body, as the byte stream workerd gives it. */
const bodyOf = (request: Request): ReadableStream<Uint8Array> | null =>
  request.body;

/** `bytes` as a stream, as Email Routing hands a message's. */
const bytesStream = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(bytes);
      controller.close();
    },
  });

/** Why a delivery was refused. Logged; the sender only sees 403. */
type Refusal =
  | "not_configured"
  | "unsigned"
  | "stale"
  | "bad_signature"
  | "digest_mismatch";

const forbidden = (requestId: string, reason: Refusal): Response => {
  log.warn("mail.ingress_refused", { reason, requestId });
  return errorResponse(
    403,
    requestErrors.create("request.forbidden"),
    requestId
  );
};

/**
 * The client's own mail domain, as the router's map keys it: its hostname
 * (`SIGN_IN.origin`), the one domain the router sorts mail to it by.
 * Undefined while the deployment has none.
 */
const ownMailDomain = (env: Env): string | undefined => {
  const origin = signInConfig(env)?.origin;
  return origin === undefined
    ? undefined
    : routerHostKey(new URL(origin).hostname);
};

/**
 * Whether `to` is at `domain`, read as the router reads it: the domain
 * after its last `@` (and a local part), lowercase, without a trailing
 * dot. Exactly: no subdomain, parent or look-alike passes.
 */
const isAt = (to: string, domain: string): boolean => {
  const at = to.lastIndexOf("@");
  return at > 0 && routerHostKey(to.slice(at + 1)) === domain;
};

/**
 * Core's answer to signed `mail` that isn't for the client's own domain;
 * undefined when it is. Signed by the router isn't sorted right by it: a
 * wrong entry in its map would bring another client's mail here. Such
 * mail bounces, as sent again it would only come back here; without a
 * hostname of its own, core takes none for now.
 */
const misrouted = (
  env: Env,
  mail: SignedMail,
  requestId: string
): Response | undefined => {
  const domain = ownMailDomain(env);
  if (domain === undefined) {
    return forbidden(requestId, "not_configured");
  }
  if (isAt(mail.to, domain)) {
    return undefined;
  }
  log.warn("mail.ingress_refused", {
    reason: "foreign_recipient",
    requestId,
    message: mail.sha256,
  });
  return Response.json(
    { reason: "No such address." },
    { status: mailRejectedStatus }
  );
};

/** Whether any of core's router secrets signed `mail` as `signature`. */
const signedByRouter = async (
  env: Env,
  mail: SignedMail,
  signature: string
): Promise<boolean> => {
  // Checked with every accepted secret, so the time taken doesn't tell
  // which one matched.
  const results = await Promise.all(
    acceptedSecrets(env).map(
      async (secret) => await verifyMail(secret, mail, signature)
    )
  );
  return results.includes(true);
};

/**
 * Takes one message from the raw-mail ingress, after the router-secret
 * check: only a delivery signed for exactly this recipient, sender, body
 * and time, within `mailIngressMaxSkewMs`, and for an address at the
 * client's own hostname, reaches `receiveEmail`. Logs no address and
 * nothing the message says: its hash and size alone.
 */
export const mailIngressResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  const body = bodyOf(request);
  if (request.method !== "POST" || body === null) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  if (!env.ROUTER_SECRET) {
    return forbidden(requestId, "not_configured");
  }
  const { headers } = request;
  const to = headers.get(mailToHeader);
  const from = headers.get(mailFromHeader);
  const sha256 = headers.get(mailSha256Header);
  const sentAt = headers.get(mailSentAtHeader);
  const signature = headers.get(mailSignatureHeader);
  const size = Number(headers.get(mailSizeHeader) ?? Number.NaN);
  if (
    to === null ||
    from === null ||
    sha256 === null ||
    sentAt === null ||
    signature === null ||
    !Number.isSafeInteger(size)
  ) {
    return forbidden(requestId, "unsigned");
  }
  const sent = Date.parse(sentAt);
  if (
    Number.isNaN(sent) ||
    Math.abs(Date.now() - sent) > mailIngressMaxSkewMs
  ) {
    return forbidden(requestId, "stale");
  }
  const mail = { to, from, sha256, size, sentAt };
  if (!(await signedByRouter(env, mail, signature))) {
    return forbidden(requestId, "bad_signature");
  }
  const refused = misrouted(env, mail, requestId);
  if (refused !== undefined) {
    return refused;
  }
  // The signed size bounds the read; the bytes must be the signed ones.
  const raw = await readAtMost(body, Math.min(size, mailIngressMaxBytes));
  if (
    raw === undefined ||
    raw.byteLength !== size ||
    (await sha256HexOfBytes(raw)) !== sha256
  ) {
    return forbidden(requestId, "digest_mismatch");
  }

  const outcome: { rejected?: string } = {};
  await receiveEmail(
    {
      to,
      from,
      raw: bytesStream(raw),
      setReject: (reason) => {
        outcome.rejected = reason;
      },
    },
    env
  );
  log.info("mail.ingress_taken", {
    requestId,
    message: sha256,
    size,
    disposition: outcome.rejected === undefined ? "taken" : "bounced",
  });
  return outcome.rejected === undefined
    ? new Response(null, { status: 202 })
    : Response.json(
        { reason: outcome.rejected },
        { status: mailRejectedStatus }
      );
};
