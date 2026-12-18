import { sha256Hex } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import { teammateRecipientOf } from "@grasp-os/shared/inbound-mail";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  teammateHandleSchema,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import type { SenderBadge } from "@grasp-os/shared/teammates";
import { inboundEmailMaxBytes } from "@grasp-os/shared/workflows";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Email } from "postal-mime";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import {
  teammateErasures,
  teammateFollowUpRuns,
  teammatePrincipals,
  users,
} from "../db/core/schema.ts";
import { agentOffice } from "../durable-objects.ts";
import {
  authenticationOf,
  domainOf,
} from "../workflows/authentication-results.ts";
import { runEngine } from "../workflows/engine.ts";
import type { InboundMessage } from "../workflows/inbound-email.ts";
import type { ReadMail } from "../workflows/mail-reading.ts";
import type { OfficePrincipalInfo } from "./office.ts";

// Inbound mail handler for `<handle>.<org>-<4digits>@graspmail.com`:
// - Looks up the active Teammate by exact managed address (never an erased or
//   paused Teammate, never one whose sponsor is inactive).
// - Verifies ARC/DMARC/SPF authentication headers from Cloudflare Email Routing.
// - Rejects malformed, oversized, looped, or unverified messages at SMTP time.
// - Routes verified replies into `AgentOffice.receiveInbound`, enforcing the
//   outside-mail known-thread guard.
// - Automatically cancels any active durable follow-up run (`WORKFLOW_RUNS`)
//   waiting on that thread when the prospect replies.

const messageIdPattern = /^<[^<>\s]+@[^<>\s]+>$/u;

const isAutoSubmitted = (parsed: Email): boolean => {
  const header = parsed.headers.find(
    ({ key }) => key.toLowerCase() === "auto-submitted"
  );
  const value = header?.value.split(";", 1)[0]?.trim().toLowerCase();
  return value !== undefined && value !== "no";
};

const isInternalDomain = async (
  env: Env,
  senderDomain: string
): Promise<boolean> => {
  const members = await drizzle(env.DB)
    .select({ email: users.email })
    .from(users)
    .limit(50)
    .all();
  return members.some(({ email }) => {
    const domain = domainOf(email);
    return domain !== null && domain === senderDomain;
  });
};

const badgeOf = async (
  env: Env,
  read: ReadMail,
  contact: string
): Promise<{ badge: SenderBadge; external: boolean }> => {
  const senderDomain = domainOf(contact);
  if (senderDomain === null) {
    return { badge: "unverified", external: true };
  }
  const auth = authenticationOf(read.parsed.headers, contact);
  const dmarcPassed =
    auth.dmarc?.result === "pass" && auth.dmarc.domain === senderDomain;
  const spfPassed = auth.spf?.result === "pass";
  const dkimPassed = auth.dkim?.result === "pass";
  if (!dmarcPassed && !(spfPassed && dkimPassed)) {
    return { badge: "unverified", external: true };
  }
  const internal = await isInternalDomain(env, senderDomain);
  return {
    badge: internal ? "verified" : "outside",
    external: !internal,
  };
};

const toPrincipalInfo = (
  row: typeof teammatePrincipals.$inferSelect
): OfficePrincipalInfo => {
  let calendarConnectionIds: string[] = [];
  try {
    calendarConnectionIds = z
      .array(z.string())
      .parse(JSON.parse(row.calendarConnectionIds));
  } catch {
    calendarConnectionIds = [];
  }
  return {
    id: teammateIdSchema.parse(row.id),
    name: row.name,
    handle: teammateHandleSchema.parse(row.handle),
    role: row.role,
    address: row.address,
    sponsor: row.sponsor,
    generation: row.generation,
    trustMode: row.trustMode,
    externalDisclosurePolicy: row.externalDisclosurePolicy,
    playbookSkillName: row.playbookSkillName,
    playbookVersion: row.playbookVersion,
    calendarConnectionIds,
  };
};

interface ValidatedInbound {
  readonly contact: string;
  readonly subject: string;
  readonly body: string;
  readonly messageId: string;
  readonly inReplyTo: string | null;
  readonly read: ReadMail;
}

const isMalformedFields = ({
  contact,
  envelopeFrom,
  body,
  messageId,
}: {
  contact: string | undefined;
  envelopeFrom: string;
  body: string;
  messageId: string | undefined;
}): boolean =>
  contact === undefined ||
  !z.email().max(254).safeParse(contact).success ||
  contact !== envelopeFrom.toLowerCase() ||
  body.length === 0 ||
  body.length > 20_000 ||
  messageId === undefined ||
  !messageIdPattern.test(messageId) ||
  messageId.length > 250;

const parseAndValidateInbound = async (
  message: InboundMessage,
  recipientAddress: string
): Promise<
  { ok: true; value: ValidatedInbound } | { ok: false; reason: string }
> => {
  const raw = await readAtMost(message.raw, inboundEmailMaxBytes);
  if (raw === undefined) {
    return { ok: false, reason: "The message is too large." };
  }
  const { readMail } = await import("../workflows/mail-reading.ts");
  const read = await readMail(raw);
  if (read === undefined) {
    return { ok: false, reason: "The message can't be read." };
  }
  const { parsed } = read;
  if (isAutoSubmitted(parsed)) {
    return { ok: false, reason: "Automated messages are not accepted." };
  }
  const contact = read.from?.address.toLowerCase();
  const body = parsed.text?.trim() ?? "";
  const subject = parsed.subject?.trim() ?? "";
  const inReplyTo = parsed.inReplyTo?.trim() ?? null;
  const { messageId } = parsed;
  if (
    isMalformedFields({
      contact,
      envelopeFrom: message.from,
      body,
      messageId,
    }) ||
    contact === undefined ||
    messageId === undefined
  ) {
    return { ok: false, reason: "Invalid or malformed message." };
  }
  if (contact === recipientAddress) {
    return { ok: false, reason: "Loopback mail is not accepted." };
  }
  return {
    ok: true,
    value: {
      contact,
      subject: subject.length > 0 ? subject : "(no subject)",
      body,
      messageId,
      inReplyTo,
      read,
    },
  };
};

const cancelWaitingFollowUp = async (
  env: Env,
  principalId: string,
  threadId: string,
  messageId: string,
  officeFollowUpRunId: string | null
): Promise<string | null> => {
  let activeFollowUp = officeFollowUpRunId;
  if (activeFollowUp === null) {
    const waitingRow = await drizzle(env.DB)
      .select({ id: teammateFollowUpRuns.id })
      .from(teammateFollowUpRuns)
      .where(
        and(
          eq(teammateFollowUpRuns.principal, principalId),
          eq(teammateFollowUpRuns.threadId, threadId),
          eq(teammateFollowUpRuns.status, "waiting")
        )
      )
      .get();
    activeFollowUp = waitingRow?.id ?? null;
  }
  if (activeFollowUp === null) {
    return null;
  }
  try {
    await runEngine(env).sendEvent(
      activeFollowUp,
      "prospect_reply",
      `reply:${messageId}`
    );
    return activeFollowUp;
  } catch (error) {
    log.warn("teammate.follow_up_cancel_failed", {
      principal: principalId,
      runId: activeFollowUp,
      ...errorFields(error),
    });
    return null;
  }
};

/**
 * Handles an inbound message addressed to a managed Teammate address
 * (`<handle>.<org>-<4digits>@graspmail.com`).
 * Returns `{ handled: true, ... }` when `message.to` is a teammate address,
 * or `{ handled: false }` for ordinary organization inbox / trigger mail.
 */
export const receiveTeammateEmail = async (
  message: InboundMessage,
  env: Env
): Promise<{
  handled: boolean;
  rejected: boolean;
  reason: string | null;
  proposalId: string | null;
  cancelledFollowUpRunId: string | null;
}> => {
  const recipient = teammateRecipientOf(message.to);
  if (recipient === undefined) {
    return {
      handled: false,
      rejected: false,
      reason: null,
      proposalId: null,
      cancelledFollowUpRunId: null,
    };
  }

  const reject = (reason: string) => {
    message.setReject(reason);
    return {
      handled: true,
      rejected: true,
      reason,
      proposalId: null,
      cancelledFollowUpRunId: null,
    };
  };

  const db = drizzle(env.DB);
  const [erased, principal] = await Promise.all([
    db
      .select({ principal: teammateErasures.principal })
      .from(teammateErasures)
      .where(eq(teammateErasures.address, recipient.address))
      .get(),
    db
      .select()
      .from(teammatePrincipals)
      .where(
        and(
          eq(teammatePrincipals.address, recipient.address),
          eq(teammatePrincipals.status, "active"),
          memberMayAct(teammatePrincipals.sponsor)
        )
      )
      .get(),
  ]);
  if (erased !== undefined || principal === undefined) {
    return reject("No such address.");
  }

  const validated = await parseAndValidateInbound(message, recipient.address);
  if (!validated.ok) {
    return reject(validated.reason);
  }
  const { contact, subject, body, messageId, inReplyTo, read } =
    validated.value;

  const { badge, external } = await badgeOf(env, read, contact);
  if (badge === "unverified") {
    return reject("Could not verify the sender.");
  }

  const threadId = inReplyTo ?? messageId;
  if (external && inReplyTo === null) {
    return reject("Only replies to an existing conversation are accepted.");
  }

  const hash = await sha256Hex(
    JSON.stringify([recipient.address, contact, messageId])
  );
  const id = `prop_${hash.slice(0, 32)}`;
  const office = agentOffice(env, principal.id);
  const result = await office.receiveInbound({
    id,
    principal: toPrincipalInfo(principal),
    contact,
    subject,
    body,
    messageId,
    threadId,
    inReplyTo,
    badge,
    external,
    allowNewThread: !external,
  });

  if (!result.accepted) {
    return reject("No matching conversation.");
  }

  const cancelledFollowUpRunId = await cancelWaitingFollowUp(
    env,
    principal.id,
    threadId,
    messageId,
    result.followUpRunId
  );

  return {
    handled: true,
    rejected: false,
    reason: null,
    proposalId: result.proposal?.id ?? null,
    cancelledFollowUpRunId,
  };
};
