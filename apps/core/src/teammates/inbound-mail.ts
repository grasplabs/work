import { sha256Hex } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import {
  teammateMailDomain,
  teammateRecipientOf,
} from "@grasp-os/shared/inbound-mail";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  inboundMailDomain,
  teammateMailDomainForStage,
} from "@grasp-os/shared/names";
import {
  teammateHandleSchema,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import type { SenderBadge } from "@grasp-os/shared/teammates";
import { inboundEmailMaxBytes } from "@grasp-os/shared/workflows";
import { and, eq, inArray, sql } from "drizzle-orm";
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
import { isErasedEmail } from "../erased-people.ts";
import { mailInbox } from "../mail.ts";
import {
  authenticationOf,
  domainOf,
} from "../workflows/authentication-results.ts";
import { runEngine } from "../workflows/engine.ts";
import type { InboundMessage } from "../workflows/inbound-email.ts";
import type { ReadMail } from "../workflows/mail-reading.ts";
import type { OfficePrincipalInfo } from "./office.ts";

// Inbound mail handler for `<handle>.<org>-<4digits>@<stage-domain>`:
// - Resolves stage-scoped managed mail domain (`graspmail.com` in prod/dev,
//   `graspmail-staging.com` in staging).
// - Looks up the active Teammate by exact managed address (never an erased or
//   paused Teammate, never one whose sponsor is inactive).
// - Verifies aligned ARC DMARC pass OR aligned SPF+DKIM pass from Cloudflare
//   Email Routing.
// - Classifies internal senders ONLY by exact lowercase email match against an
//   active member passing `memberMayAct` (never by domain matching!).
// - Rejects malformed, oversized, Auto-Submitted, loopback, or teammate-to-
//   teammate emails at SMTP time.
// - Passes `In-Reply-To` and `References` into `AgentOffice.receiveInbound`
//   so replies resolve through recorded `office_messages.message_id` lineage.
// - Automatically cancels any active durable follow-up run (`WORKFLOW_RUNS`)
//   waiting on the resolved thread when the prospect replies.

const messageIdPattern = /^<[^<>\s]+@[^<>\s]+>$/u;

/** Stage-scoped managed Teammate mail domain derived from Core's `MAIL_INBOX`. */
export const teammateMailDomainOf = (env: Env): string => {
  const inbox = mailInbox(env);
  if (inbox?.endsWith(`@${inboundMailDomain("staging")}`) === true) {
    return teammateMailDomainForStage("staging");
  }
  return teammateMailDomain;
};

const isAutoSubmitted = (parsed: Email): boolean => {
  const header = parsed.headers.find(
    ({ key }) => key.toLowerCase() === "auto-submitted"
  );
  const value = header?.value.split(";", 1)[0]?.trim().toLowerCase();
  return value !== undefined && value !== "no";
};

const parseReferences = (raw: string | undefined): string[] => {
  if (raw === undefined) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const token of raw.split(/\s+/u)) {
    const trimmed = token.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= 250 &&
      messageIdPattern.test(trimmed) &&
      !seen.has(trimmed)
    ) {
      seen.add(trimmed);
      ids.push(trimmed);
      if (ids.length >= 20) {
        break;
      }
    }
  }
  return ids;
};

/**
 * Checks whether `email` belongs to an active organization member who may act.
 * NEVER matches by domain alone — requires an exact lowercase email match on
 * an active non-removed, non-banned, non-erased member.
 */
export const isActiveInternalMemberEmail = async (
  env: Pick<Env, "DB">,
  email: string
): Promise<boolean> => {
  const normalized = email.trim().toLowerCase();
  const row = await drizzle(env.DB)
    .select({ id: users.id })
    .from(users)
    .where(
      and(sql`lower(${users.email}) = ${normalized}`, memberMayAct(users.id))
    )
    .get();
  return row !== undefined;
};

/**
 * Verifies Cloudflare Email Routing ARC authentication alignment AND exact
 * active-member email match. Every unaligned sender is rejected as `unverified`;
 * every non-member sender (even at the company's domain!) is classified as
 * `outside` (`external: true`).
 */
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
  const dmarcAligned =
    auth.dmarc?.result === "pass" && auth.dmarc.domain === senderDomain;
  const spfDkimAligned =
    auth.spf?.result === "pass" &&
    auth.spf.domain === senderDomain &&
    auth.dkim?.result === "pass" &&
    auth.dkim.domain === senderDomain;
  if (!dmarcAligned && !spfDkimAligned) {
    return { badge: "unverified", external: true };
  }
  const internal = await isActiveInternalMemberEmail(env, contact);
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
  readonly references: readonly string[];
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
  recipientAddress: string,
  stageDomain: string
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
  const rawInReplyTo = parsed.inReplyTo?.trim();
  const inReplyTo =
    rawInReplyTo !== undefined &&
    rawInReplyTo.length <= 250 &&
    messageIdPattern.test(rawInReplyTo)
      ? rawInReplyTo
      : null;
  const references = parseReferences(parsed.references);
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
  if (
    teammateRecipientOf(contact, stageDomain) !== undefined ||
    teammateRecipientOf(contact, teammateMailDomain) !== undefined
  ) {
    return {
      ok: false,
      reason: "Teammate-to-teammate loops are not accepted.",
    };
  }
  return {
    ok: true,
    value: {
      contact,
      subject: subject.length > 0 ? subject : "(no subject)",
      body,
      messageId,
      inReplyTo,
      references,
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
  const waitingRows = await drizzle(env.DB)
    .select({ id: teammateFollowUpRuns.id })
    .from(teammateFollowUpRuns)
    .where(
      and(
        eq(teammateFollowUpRuns.principal, principalId),
        eq(teammateFollowUpRuns.threadId, threadId),
        inArray(teammateFollowUpRuns.status, ["queued", "running", "waiting"])
      )
    )
    .all();
  const runIds = [
    ...new Set([
      ...(officeFollowUpRunId === null ? [] : [officeFollowUpRunId]),
      ...waitingRows.map(({ id }) => id),
    ]),
  ];
  if (runIds.length === 0) {
    return null;
  }
  let firstCancelled: string | null = null;
  for (const runId of runIds) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- cancel every active follow-up on this thread
      await runEngine(env).sendEvent(
        runId,
        "prospect_reply",
        `reply:${messageId}`
      );
      firstCancelled ??= runId;
    } catch (error) {
      log.warn("teammate.follow_up_cancel_failed", {
        principal: principalId,
        runId,
        ...errorFields(error),
      });
    }
  }
  return firstCancelled;
};

/**
 * Handles an inbound message addressed to a managed Teammate address
 * (`<handle>.<org>-<4digits>@<stage-domain>`).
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
  const stageDomain = teammateMailDomainOf(env);
  const recipient = teammateRecipientOf(message.to, stageDomain);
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

  const validated = await parseAndValidateInbound(
    message,
    recipient.address,
    stageDomain
  );
  if (!validated.ok) {
    return reject(validated.reason);
  }
  const { contact, subject, body, messageId, inReplyTo, references, read } =
    validated.value;

  if (await isErasedEmail(env, contact)) {
    return reject("No matching conversation.");
  }

  const { badge, external } = await badgeOf(env, read, contact);
  if (badge === "unverified") {
    return reject("Could not verify the sender.");
  }

  if (external && inReplyTo === null && references.length === 0) {
    return reject("Only replies to an existing conversation are accepted.");
  }

  const fallbackThreadId = inReplyTo ?? references.at(-1) ?? messageId;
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
    threadId: fallbackThreadId,
    inReplyTo,
    references,
    badge,
    external,
    allowNewThread: !external,
  });

  if (!result.accepted) {
    return reject("No matching conversation.");
  }

  const resolvedThreadId = result.threadId ?? fallbackThreadId;
  const cancelledFollowUpRunId = await cancelWaitingFollowUp(
    env,
    principal.id,
    resolvedThreadId,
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
