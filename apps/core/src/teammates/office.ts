import { createAuditEvent } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  computeProposalHash,
  forcedAsksFirstReasonSchema,
  teammateAudienceSchema,
  teammateDeliveryReceiptSchema,
  teammateDraftEvidenceSchema,
  teammateErrors,
  teammateProposalStatusSchema,
  teammateRequesterSchema,
  teammateTrustModeSchema,
  trustPromotionRequirements,
} from "@grasp-os/shared/teammates";
import type {
  ExternalDisclosurePolicy,
  ForcedAsksFirstReason,
  SenderBadge,
  TeammateAudience,
  TeammateCursorPage,
  TeammateDeliveryReceipt,
  TeammateDraftEvidence,
  TeammateHandle,
  TeammateId,
  TeammateProposal,
  TeammateProposalStatus,
  TeammateRequester,
  TeammateThreadMessage,
  TeammateThreadSummary,
  TeammateTrustMode,
  TeammateWaitingProposal,
} from "@grasp-os/shared/teammates";
import { and, eq, exists, lt, ne, notExists, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import migrations from "../db/agent-office/migrations/migrations.js";
import {
  personErasures,
  teammateErasures,
  teammatePendingProposals,
  teammatePrincipals,
} from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { migrateOnWake } from "../db/migrate.ts";
import { CoreObject, withOwnObject } from "../durable-objects.ts";
import { emailHashOf, erasedAddress, isErasedEmail } from "../erased-people.ts";
import { ObjectOutbox } from "../object-outbox.ts";
import { draftTeammateReply, verifyEvidenceBeforeSend } from "./draft.ts";
import {
  isActiveInternalMemberEmail,
  teammateMailDomainOf,
} from "./inbound-mail.ts";
import { appendPlaybookGuidance, formatPlaybookSkill } from "./playbook.ts";

// Hardened AgentOffice Durable Object:
// - Sole authority for a Teammate's playbook, threads, messages, proposals,
//   and dispatch recovery jobs.
// - Atomic state transitions + audit outbox writes inside `transactionSync`,
//   followed immediately by `this.#audit.deliverSoon()`.
// - Monotonic generation fence: pause, sponsor change, trust demotion, or
//   policy change immediately advances `generation` and invalidates stale
//   `pending` AND not-yet-sent `approved` proposals.
// - Direct `waitUntil` dispatch on approval with a 60s `in_flight` lease and
//   synchronous alarm arming before any await; DO alarm strictly for crash
//   recovery, audit drain, and bounded jittered retries on pre-commit rate limits.
// - Exact text hash binding on approval; fresh immutable revision minted on
//   retry after definitive failure (refused across generation/sponsor changes);
//   unified `unknown_outcome` handling (including `E_INTERNAL_SERVER_ERROR` and
//   expired leases) surfaced directly in Home.
// - Full GDPR erasure tombstone guards (`office_meta.erased_at` +
//   `office_erased_people`) checked across inbound, proposal creation,
//   follow-ups, and post-send recording; audit outbox still drains after erasure.

/** Max retry attempts for explicit pre-commit rate-limit refusals. */
const maxDispatchAttempts = 3;

/** Realistic lease duration (ms) for an `in_flight` external dispatch before crash recovery. */
const dispatchLeaseMs = 60_000;

/** Backup recovery wake delay (ms) if `waitUntil` dies before claiming a pending job. */
const initialRecoveryDelayMs = 15_000;

/** Max autonomous outbound replies per thread in a rolling 24h window before forcing asks_first. */
export const maxAutoRepliesPerThread24h = 5;

/** RFC 5322 angle-bracketed Message-ID pattern accepted by `teammateMailOf`. */
const rfcMessageIdPattern = /^<[!-;=?A-~]{1,240}@[!-;=?A-~]{1,240}>$/u;

/** Normalizes any bare or angle-bracketed Message-ID into canonical `<id@domain>`. */
const normalizeMessageId = (
  raw: string | null | undefined,
  fallbackDomain?: string
): string | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const bare = trimmed.replaceAll(/^<+|>+$/gu, "");
  if (bare.length === 0) {
    return null;
  }
  if (bare.includes("@")) {
    return `<${bare}>`;
  }
  return fallbackDomain === undefined ? trimmed : `<${bare}@${fallbackDomain}>`;
};

/** Exponential backoff for transient alarm/sync failures (5s -> 15s -> 45s -> 60s capped). */
const transientBackoffMs = (attempts: number): number =>
  Math.min(60_000, 5000 * 3 ** Math.max(0, Math.min(attempts, 4)));

/** Definite non-retryable mail error codes (Email Sending & validation). */
const definitiveFailureCodes: ReadonlySet<string> = new Set([
  "E_VALIDATION_ERROR",
  "E_SENDER_NOT_VERIFIED",
  "E_CONTENT_TOO_LARGE",
  "E_ACCOUNT_SUSPENDED",
  "E_MAIL_UNCONFIGURED",
  "teammate.evidence_changed",
  "teammate.external_blocked",
]);

/**
 * Explicitly retryable pre-commit refusals ONLY (gateway refuses these BEFORE
 * handing the mail to Cloudflare Email Sending). Generic 5xx /
 * `E_INTERNAL_SERVER_ERROR` is NEVER auto-retried because the mail may have
 * committed externally — it goes straight to `unknown_outcome`!
 */
const retryableFailureCodes: ReadonlySet<string> = new Set([
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
]);

/** Computes bounded jittered retry delay (ms), deterministic per proposal+attempt. */
const retryDelayMs = async (
  proposalId: string,
  attempt: number
): Promise<number> => {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
  const digest = await sha256Hex(`${proposalId}:${String(attempt)}`);
  const jitter = (Number.parseInt(digest.slice(0, 4), 16) % 500) + 100;
  return base + jitter;
};

interface ProposalRow extends Record<string, SqlStorageValue> {
  seq: number;
  id: string;
  revision: number;
  generation: number;
  principal: string;
  sponsor: string;
  requester_json: string;
  audience_json: string;
  status: string;
  trust_mode: string;
  effective_trust_mode: string;
  forced_asks_first_reason: string | null;
  thread_id: string;
  trigger_message_id: string | null;
  from_address: string;
  recipient: string;
  cc_json: string;
  subject: string;
  draft_body: string;
  approved_body: string | null;
  proposal_hash: string;
  approved_hash: string | null;
  evidence_json: string;
  task_instruction: string | null;
  allowed_connection_actions_json: string | null;
  was_autonomous: number;
  dismissed_from_status: string | null;
  receipt_json: string | null;
  failure_code: string | null;
  created_at: number;
  updated_at: number;
  decided_at: number | null;
  decided_by: string | null;
}

interface ThreadRow extends Record<string, SqlStorageValue> {
  thread_id: string;
  contact: string;
  subject: string;
  known: number;
  external: number;
  message_count: number;
  last_message_at: number;
  preview: string;
  follow_up_run_id: string | null;
}

interface MessageRow extends Record<string, SqlStorageValue> {
  seq: number;
  id: string;
  thread_id: string;
  direction: string;
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  message_id: string;
  in_reply_to: string | null;
  badge: string | null;
  created_at: number;
}

interface DispatchJobRow extends Record<string, SqlStorageValue> {
  proposal_id: string;
  generation: number;
  revision: number;
  delivery_key: string;
  attempt: number;
  transient_failures: number;
  next_attempt_at: number;
  status: string;
  last_error: string | null;
}

interface MetaRow extends Record<string, SqlStorageValue> {
  principal: string;
  generation: number;
  erased_at: number | null;
  erased_reason: string | null;
  erasure_pending: number;
  connect_fence_target: number;
  connect_fence_acked: number;
  alarm_backoff_attempts: number;
  alarm_backoff_until: number | null;
  home_sync_seq: number;
}

type HomeSyncPrincipalHint = Pick<
  OfficePrincipalInfo,
  "name" | "handle" | "role" | "address"
> & {
  readonly sponsor?: string;
};

interface HomeSyncRow extends Record<string, SqlStorageValue> {
  proposal_id: string;
  action: string;
  waiting_status: string | null;
  sync_version: number;
  attempts: number;
  next_attempt_at: number;
}

interface PlaybookRow extends Record<string, SqlStorageValue> {
  skill_name: string;
  version: number;
  text: string;
  updated_at: number;
  updated_by: string | null;
}

export interface OfficePrincipalInfo {
  readonly id: TeammateId;
  readonly name: string;
  readonly handle: TeammateHandle;
  readonly role: string;
  readonly address: string;
  readonly sponsor: string;
  readonly generation: number;
  readonly trustMode: TeammateTrustMode;
  readonly externalDisclosurePolicy: ExternalDisclosurePolicy;
  readonly playbookSkillName: string;
  readonly playbookVersion: number;
  readonly calendarConnectionIds: readonly string[];
}

export interface ReceiveInboundInput {
  readonly id: string;
  readonly principal: OfficePrincipalInfo;
  readonly contact: string;
  readonly subject: string;
  readonly body: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly inReplyTo: string | null;
  readonly references?: readonly string[];
  readonly badge: SenderBadge;
  readonly external: boolean;
  /** Allow creating a new known thread if internal or explicitly seeded. */
  readonly allowNewThread?: boolean;
}

export interface CreateOfficeProposalInput {
  readonly id: string;
  readonly principal: OfficePrincipalInfo;
  readonly requester: TeammateRequester;
  readonly audience: TeammateAudience;
  readonly threadId: string;
  readonly recipient: string;
  readonly cc?: readonly string[];
  readonly subject: string;
  readonly draftBody: string;
  readonly effectiveTrustMode: TeammateTrustMode;
  readonly forcedAsksFirstReason: ForcedAsksFirstReason | null;
  readonly evidence: TeammateDraftEvidence;
  readonly triggerMessageId?: string | null;
  readonly taskInstruction?: string | null;
  readonly allowedConnectionActions?: ReadonlyMap<
    string,
    ReadonlySet<string>
  > | null;
}

const allowedActionsRecordSchema = z.record(z.string(), z.array(z.string()));

const serializeAllowedConnectionActions = (
  allowed: ReadonlyMap<string, ReadonlySet<string>> | null | undefined
): string | null => {
  if (allowed === undefined || allowed === null) {
    return null;
  }
  const obj: Record<string, string[]> = {};
  for (const [connectionId, actions] of allowed.entries()) {
    obj[connectionId] = [...actions].toSorted((a, b) => a.localeCompare(b));
  }
  return JSON.stringify(obj);
};

const parseAllowedConnectionActions = (
  raw: string | null
): Map<string, Set<string>> | undefined => {
  if (raw === null) {
    return undefined;
  }
  try {
    const parsed = allowedActionsRecordSchema.parse(JSON.parse(raw));
    const map = new Map<string, Set<string>>();
    for (const [connectionId, actions] of Object.entries(parsed)) {
      map.set(connectionId, new Set(actions));
    }
    return map;
  } catch {
    // Fail closed if serialized permission intersection is unreadable.
    return new Map();
  }
};

const codeOfError = (error: unknown): string | undefined => {
  if (typeof error === "object" && error !== null) {
    const code: unknown = Reflect.get(error, "code");
    if (typeof code === "string") {
      return code;
    }
  }
  return undefined;
};

const toThreadSummary = (row: ThreadRow): TeammateThreadSummary => ({
  threadId: row.thread_id,
  contact: row.contact,
  subject: row.subject,
  known: row.known === 1,
  external: row.external === 1,
  messageCount: row.message_count,
  lastMessageAt: new Date(row.last_message_at).toISOString(),
  preview: row.preview,
  followUpRunId: row.follow_up_run_id,
});

const toThreadMessage = (row: MessageRow): TeammateThreadMessage => ({
  id: row.id,
  seq: row.seq,
  threadId: row.thread_id,
  direction: row.direction === "outbound" ? "outbound" : "inbound",
  sender: row.sender,
  recipient: row.recipient,
  subject: row.subject,
  body: row.body,
  messageId: row.message_id,
  inReplyTo: row.in_reply_to,
  badge:
    row.badge === "verified" ||
    row.badge === "outside" ||
    row.badge === "unverified"
      ? row.badge
      : null,
  createdAt: new Date(row.created_at).toISOString(),
});

const toProposal = (
  row: ProposalRow,
  currentGeneration: number,
  jobStatus?: string
): TeammateProposal => {
  const status = teammateProposalStatusSchema.parse(row.status);
  const requester = teammateRequesterSchema.parse(
    JSON.parse(row.requester_json)
  );
  const audience = teammateAudienceSchema.parse(JSON.parse(row.audience_json));
  const cc = z.array(z.string()).parse(JSON.parse(row.cc_json));
  const evidence = teammateDraftEvidenceSchema.parse(
    JSON.parse(row.evidence_json)
  );
  const receipt =
    row.receipt_json === null
      ? null
      : teammateDeliveryReceiptSchema.parse(JSON.parse(row.receipt_json));
  // Honest `canUndo`: dismissals are undoable while generation matches;
  // approved proposals are undoable ONLY while their dispatch job is still
  // `pending` (before dispatch claims it into `in_flight`).
  const canUndo =
    row.generation === currentGeneration &&
    (status === "dismissed" ||
      (status === "approved" && jobStatus === "pending"));
  return {
    id: row.id,
    revision: row.revision,
    generation: row.generation,
    principal: row.principal,
    sponsor: row.sponsor,
    requester,
    audience,
    status,
    trustMode: teammateTrustModeSchema.parse(row.trust_mode),
    effectiveTrustMode: teammateTrustModeSchema.parse(row.effective_trust_mode),
    forcedAsksFirstReason:
      row.forced_asks_first_reason === null
        ? null
        : forcedAsksFirstReasonSchema.parse(row.forced_asks_first_reason),
    threadId: row.thread_id,
    triggerMessageId: row.trigger_message_id,
    fromAddress: row.from_address,
    recipient: row.recipient,
    cc,
    subject: row.subject,
    draftBody: row.draft_body,
    approvedBody: row.approved_body,
    proposalHash: row.proposal_hash,
    approvedHash: row.approved_hash,
    evidence,
    receipt,
    failureCode: row.failure_code,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    decidedAt:
      row.decided_at === null ? null : new Date(row.decided_at).toISOString(),
    decidedBy: row.decided_by,
    canUndo,
  };
};

const toWaitingProposal = (
  proposal: TeammateProposal,
  info: Pick<OfficePrincipalInfo, "name" | "handle" | "role" | "address">,
  threadPreview: string,
  waitingStatus: TeammateWaitingProposal["status"]
): TeammateWaitingProposal => ({
  id: proposal.id,
  revision: proposal.revision,
  generation: proposal.generation,
  principal: proposal.principal,
  principalName: info.name,
  principalHandle: info.handle,
  principalRole: info.role,
  principalAddress: info.address,
  sponsor: proposal.sponsor,
  requester: proposal.requester,
  audience: proposal.audience,
  status: waitingStatus,
  trustMode: proposal.trustMode,
  forcedAsksFirstReason: proposal.forcedAsksFirstReason,
  ...(proposal.failureCode === null
    ? {}
    : { failureCode: proposal.failureCode }),
  ...(proposal.receipt?.dispatchedAt === undefined
    ? {}
    : { dispatchedAt: proposal.receipt.dispatchedAt }),
  threadId: proposal.threadId,
  recipient: proposal.recipient,
  subject: proposal.subject,
  draftBody: proposal.approvedBody ?? proposal.draftBody,
  proposalHash: proposal.proposalHash,
  citedFacts: proposal.evidence.citedFacts,
  hasContestedFacts: proposal.evidence.hasContestedFacts,
  calendarSlots: proposal.evidence.calendarSlots,
  threadPreview,
  threadMessageCount: proposal.evidence.threadMessageCount,
  playbookSkillName: proposal.evidence.playbookSkillName,
  playbookVersion: proposal.evidence.playbookVersion,
  createdAt: proposal.createdAt,
  canUndo: proposal.canUndo,
});

const deliveryKeyOf = (
  principal: string,
  proposalId: string,
  revision: number
): string => `tm:${principal}:${proposalId}:r${String(revision)}`;

const proposalMatchesWaitingStatus = (
  proposal: TeammateProposal,
  waitingStatus: TeammateWaitingProposal["status"]
): boolean =>
  waitingStatus === "sent_autonomously"
    ? proposal.status === "sent"
    : proposal.status === waitingStatus;

/**
 * Hardened `AgentOffice` Durable Object — one per autonomous Teammate (`tm_*`).
 */
export class AgentOffice extends CoreObject {
  readonly #audit: ObjectOutbox;
  #homeSyncDraining: Promise<void> | null = null;
  #homeSyncRescan = false;
  #homeSyncPrincipalHint: HomeSyncPrincipalHint | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    this.#audit = new ObjectOutbox(ctx, this.env, () => {
      this.#armAlarm();
    });
  }

  #sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  #meta(): MetaRow | undefined {
    return this.#sql()
      .exec<MetaRow>(
        `SELECT principal, generation, erased_at, erased_reason, erasure_pending,
                connect_fence_target, connect_fence_acked,
                alarm_backoff_attempts, alarm_backoff_until, home_sync_seq
         FROM office_meta WHERE singleton = 1`
      )
      .toArray()[0];
  }

  #ensureMeta(principal: string, generation: number): MetaRow {
    const existing = this.#meta();
    if (existing !== undefined) {
      if (existing.erased_at !== null) {
        throw teammateErrors.create("teammate.erased");
      }
      if (generation > existing.generation) {
        this.#sql().exec(
          "UPDATE office_meta SET generation = ? WHERE singleton = 1",
          generation
        );
        return { ...existing, generation };
      }
      return existing;
    }
    this.#sql().exec(
      `INSERT INTO office_meta
        (singleton, principal, generation, erased_at, erased_reason,
         connect_fence_target, connect_fence_acked, alarm_backoff_attempts, alarm_backoff_until)
       VALUES (1, ?, ?, NULL, NULL, 0, 0, 0, NULL)`,
      principal,
      generation
    );
    return {
      principal,
      generation,
      erased_at: null,
      erased_reason: null,
      erasure_pending: 0,
      connect_fence_target: 0,
      connect_fence_acked: 0,
      alarm_backoff_attempts: 0,
      alarm_backoff_until: null,
      home_sync_seq: 0,
    };
  }

  async #assertNotErased(principal: string): Promise<void> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      throw teammateErrors.create("teammate.erased");
    }
    const tombstone = await drizzle(this.env.DB)
      .select({ principal: teammateErasures.principal })
      .from(teammateErasures)
      .where(eq(teammateErasures.principal, principal))
      .get();
    if (tombstone !== undefined) {
      this.ctx.storage.transactionSync(() => {
        this.#applyLocalTombstone(principal, "d1_tombstone");
      });
      throw teammateErrors.create("teammate.erased");
    }
  }

  #isEmailHashErased(emailHash: string): boolean {
    const [row] = this.#sql()
      .exec<{ person_id: string }>(
        "SELECT person_id FROM office_erased_people WHERE email_hash = ?",
        emailHash
      )
      .toArray();
    return row !== undefined;
  }

  #isPersonIdErased(personId: string): boolean {
    const [row] = this.#sql()
      .exec<{ person_id: string }>(
        "SELECT person_id FROM office_erased_people WHERE person_id = ?",
        personId
      )
      .toArray();
    return row !== undefined;
  }

  #applyLocalTombstone(principal: string, reason: string): void {
    const now = Date.now();
    this.#sql().exec("DELETE FROM office_dispatch_jobs");
    this.#sql().exec("DELETE FROM office_home_sync");
    this.#sql().exec("DELETE FROM office_proposals");
    this.#sql().exec("DELETE FROM office_messages");
    this.#sql().exec("DELETE FROM office_threads");
    this.#sql().exec("DELETE FROM office_local_captures");
    this.#sql().exec("DELETE FROM office_playbook");
    this.#sql().exec(
      `INSERT INTO office_meta (singleton, principal, generation, erased_at, erased_reason)
       VALUES (1, ?, 1, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET erased_at = excluded.erased_at, erased_reason = excluded.erased_reason`,
      principal,
      now,
      reason
    );
  }

  #recordAudit(
    action: string,
    targetId: string,
    actor:
      | { type: "person"; userId: string }
      | {
          type: "teammate";
          principal: string;
          sponsor: string;
          requesterType: string;
          audienceType: string;
          generation: number;
        }
      | { type: "system" },
    detail: Record<string, string | number | boolean | null> = {}
  ): void {
    this.#audit.add(
      createAuditEvent(
        {
          actor,
          action,
          target: { type: "teammate_proposal", id: targetId },
          detail,
        },
        "core"
      )
    );
  }

  #nextActiveWorkDue(): { jobDue: number | null; homeDue: number | null } {
    const [nextJob] = this.#sql()
      .exec<{ next_attempt_at: number }>(
        "SELECT min(next_attempt_at) AS next_attempt_at FROM office_dispatch_jobs WHERE status IN ('pending', 'in_flight')"
      )
      .toArray();
    const [nextHome] = this.#sql()
      .exec<{ next_attempt_at: number }>(
        "SELECT min(next_attempt_at) AS next_attempt_at FROM office_home_sync"
      )
      .toArray();
    return {
      jobDue: nextJob?.next_attempt_at ?? null,
      homeDue: nextHome?.next_attempt_at ?? null,
    };
  }

  /**
   * Arms the DO alarm for the soonest duty: audit outbox delivery and pending
   * Connect fence propagation (even after office erasure!), plus pending/in-flight
   * dispatch recovery jobs and failed D1 Home sync retries (while not erased).
   */
  #armAlarm(): void {
    const meta = this.#meta();
    const now = Date.now();
    const auditDue = this.#audit.nextWake();
    const fencePending =
      meta !== undefined &&
      meta.connect_fence_target > meta.connect_fence_acked;
    const erasurePending = meta !== undefined && meta.erasure_pending === 1;
    const fenceDue =
      fencePending || erasurePending
        ? (meta.alarm_backoff_until ?? now + 5000)
        : null;
    const active =
      meta === undefined || meta.erased_at === null
        ? this.#nextActiveWorkDue()
        : { jobDue: null, homeDue: null };
    const backoffFloor =
      meta !== undefined &&
      meta.alarm_backoff_until !== null &&
      meta.alarm_backoff_until > now
        ? meta.alarm_backoff_until
        : null;
    const due = Math.min(
      auditDue ?? Infinity,
      fenceDue ?? Infinity,
      active.jobDue ?? Infinity,
      active.homeDue ?? Infinity,
      backoffFloor ?? Infinity
    );
    if (Number.isFinite(due)) {
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Math.max(now + 50, due)));
    }
  }

  /**
   * Allocates a strictly monotonic DO-wide sequence number from `office_meta.home_sync_seq`
   * so `sync_version` never resets to `1` after a row is deleted and re-enqueued.
   */
  #nextHomeSyncVersion(): number {
    const [updated] = this.#sql()
      .exec<{ home_sync_seq: number }>(
        `UPDATE office_meta
         SET home_sync_seq = max(
           home_sync_seq,
           COALESCE((SELECT max(sync_version) FROM office_home_sync), 0)
         ) + 1
         WHERE singleton = 1
         RETURNING home_sync_seq`
      )
      .toArray();
    if (updated !== undefined) {
      return updated.home_sync_seq;
    }
    const [current] = this.#sql()
      .exec<{ max_v: number | null }>(
        "SELECT max(sync_version) AS max_v FROM office_home_sync"
      )
      .toArray();
    return (current?.max_v ?? 0) + 1;
  }

  /**
   * Queues a durable Home-index sync operation inside `transactionSync` with a
   * strictly monotonic DO-wide `sync_version` so a transient D1 outage never
   * strands a Home card and a stale drain can never overwrite or resurrect a
   * newer revision, dismiss, or erasure.
   */
  #queueHomeSync(
    proposalId: string,
    action: "upsert" | "delete",
    waitingStatus: TeammateWaitingProposal["status"] | null = null
  ): void {
    const syncVersion = this.#nextHomeSyncVersion();
    this.#sql().exec(
      `INSERT INTO office_home_sync
        (proposal_id, action, waiting_status, sync_version, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(proposal_id) DO UPDATE SET
         action = excluded.action,
         waiting_status = excluded.waiting_status,
         sync_version = excluded.sync_version,
         attempts = 0,
         next_attempt_at = excluded.next_attempt_at`,
      proposalId,
      action,
      waitingStatus,
      syncVersion,
      Date.now()
    );
  }

  #isProposalErased(proposalId: string): boolean {
    const liveMeta = this.#meta();
    if (liveMeta !== undefined && liveMeta.erased_at !== null) {
      return true;
    }
    const [cleanup] = this.#sql()
      .exec<{ proposal_id: string }>(
        "SELECT proposal_id FROM office_erased_proposal_cleanup WHERE proposal_id = ?",
        proposalId
      )
      .toArray();
    return cleanup !== undefined;
  }

  async #deleteFromHomeAndClearSync(
    proposalId: string,
    syncVersion: number | null
  ): Promise<boolean> {
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.id, proposalId));
    if (syncVersion === null) {
      return false;
    }
    const cleared = this.#sql()
      .exec<{ proposal_id: string }>(
        "DELETE FROM office_home_sync WHERE proposal_id = ? AND sync_version = ? RETURNING proposal_id",
        proposalId,
        syncVersion
      )
      .toArray();
    return cleared.length === 0;
  }

  #readLiveHomeSync(
    proposalId: string
  ): { sync_version: number; action: string } | undefined {
    return this.#sql()
      .exec<{ sync_version: number; action: string }>(
        "SELECT sync_version, action FROM office_home_sync WHERE proposal_id = ?",
        proposalId
      )
      .toArray()[0];
  }

  #isProposalUpsertCurrent(
    proposalId: string,
    snapshot: TeammateProposal,
    waitingStatus: TeammateWaitingProposal["status"]
  ): { current: boolean; erased: boolean; live: TeammateProposal | null } {
    const live = this.getProposal(proposalId);
    const erased = live === null || this.#isProposalErased(proposalId);
    const current =
      !erased &&
      proposalMatchesWaitingStatus(live, waitingStatus) &&
      live.generation === snapshot.generation &&
      live.revision === snapshot.revision;
    return { current, erased, live };
  }

  async #reconcilePostUpsertHomeSync(
    proposalId: string,
    snapshot: TeammateProposal,
    waitingStatus: TeammateWaitingProposal["status"],
    snapshotSyncVersion: number
  ): Promise<boolean> {
    const { current } = this.#isProposalUpsertCurrent(
      proposalId,
      snapshot,
      waitingStatus
    );
    const liveSync = this.#readLiveHomeSync(proposalId);
    if (!current) {
      if (liveSync === undefined || liveSync.action === "delete") {
        return await this.#deleteFromHomeAndClearSync(
          proposalId,
          liveSync?.sync_version ?? null
        );
      }
      return true;
    }
    if (
      liveSync !== undefined &&
      liveSync.sync_version === snapshotSyncVersion
    ) {
      this.#sql().exec(
        "DELETE FROM office_home_sync WHERE proposal_id = ? AND sync_version = ?",
        proposalId,
        snapshotSyncVersion
      );
      return false;
    }
    return true;
  }

  async #drainOneHomeSyncItem(
    item: HomeSyncRow,
    ensureInfo: () => Promise<HomeSyncPrincipalHint | null>
  ): Promise<boolean> {
    const snapshotSyncVersion = item.sync_version;
    if (item.action === "delete") {
      return await this.#deleteFromHomeAndClearSync(
        item.proposal_id,
        snapshotSyncVersion
      );
    }
    const proposal = this.getProposal(item.proposal_id);
    const waitingStatus =
      item.waiting_status === "pending" ||
      item.waiting_status === "unknown_outcome" ||
      item.waiting_status === "failed" ||
      item.waiting_status === "sent_autonomously"
        ? item.waiting_status
        : null;
    if (
      proposal === null ||
      waitingStatus === null ||
      this.#isProposalErased(item.proposal_id) ||
      !proposalMatchesWaitingStatus(proposal, waitingStatus)
    ) {
      return await this.#deleteFromHomeAndClearSync(
        item.proposal_id,
        snapshotSyncVersion
      );
    }
    const resolved = await ensureInfo();
    if (resolved === null) {
      throw new Error("Principal metadata unavailable for Home sync");
    }
    const recipientHash = await emailHashOf(this.env, proposal.recipient);

    // Re-verify live DO state AFTER async prep and BEFORE writing D1.
    const pre = this.#isProposalUpsertCurrent(
      item.proposal_id,
      proposal,
      waitingStatus
    );
    const preSync = this.#readLiveHomeSync(item.proposal_id);
    if (pre.erased) {
      await this.#deleteFromHomeAndClearSync(
        item.proposal_id,
        snapshotSyncVersion
      );
      return false;
    }
    if (
      !pre.current ||
      preSync === undefined ||
      preSync.sync_version !== snapshotSyncVersion ||
      preSync.action !== "upsert"
    ) {
      if (preSync === undefined && !pre.current) {
        await this.#deleteFromHomeAndClearSync(item.proposal_id, null);
        return false;
      }
      return preSync !== undefined;
    }

    await this.#indexForHome(proposal, resolved, waitingStatus, recipientHash);
    return await this.#reconcilePostUpsertHomeSync(
      item.proposal_id,
      proposal,
      waitingStatus,
      snapshotSyncVersion
    );
  }

  /** Waits for any active single-flight Home sync drain to finish before direct D1 cleanup. */
  async #waitForHomeSyncIdle(): Promise<void> {
    while (this.#homeSyncDraining !== null) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- wait for active single-flight Home sync
        await this.#homeSyncDraining;
      } catch {
        // Transient per-item errors are already caught, logged, and scheduled for retry.
      }
    }
  }

  async #runHomeSyncLoop(): Promise<void> {
    const ensureInfo = async (): Promise<HomeSyncPrincipalHint | null> => {
      if (this.#homeSyncPrincipalHint !== null) {
        return this.#homeSyncPrincipalHint;
      }
      const meta = this.#meta();
      if (meta === undefined) {
        return null;
      }
      const row = await drizzle(this.env.DB)
        .select({
          name: teammatePrincipals.name,
          handle: teammatePrincipals.handle,
          role: teammatePrincipals.role,
          address: teammatePrincipals.address,
          sponsor: teammatePrincipals.sponsor,
        })
        .from(teammatePrincipals)
        .where(eq(teammatePrincipals.id, meta.principal))
        .get();
      if (row !== undefined) {
        this.#homeSyncPrincipalHint = row;
      }
      return this.#homeSyncPrincipalHint;
    };

    for (let pass = 0; pass < 8; pass += 1) {
      this.#homeSyncRescan = false;
      const meta = this.#meta();
      if (meta !== undefined && meta.erased_at !== null) {
        return;
      }
      const due = this.#sql()
        .exec<HomeSyncRow>(
          "SELECT * FROM office_home_sync WHERE next_attempt_at <= ? ORDER BY sync_version ASC LIMIT 20",
          Date.now()
        )
        .toArray();
      if (due.length === 0) {
        if (!this.#homeSyncRescan) {
          return;
        }
        continue;
      }
      let needsAnotherPass = false;
      for (const item of due) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- sequential durable sync
          if (await this.#drainOneHomeSyncItem(item, ensureInfo)) {
            needsAnotherPass = true;
          }
        } catch (error) {
          const delay = transientBackoffMs(item.attempts);
          this.#sql().exec(
            "UPDATE office_home_sync SET attempts = attempts + 1, next_attempt_at = ? WHERE proposal_id = ? AND sync_version = ?",
            Date.now() + delay,
            item.proposal_id,
            item.sync_version
          );
          this.#armAlarm();
          log.warn("teammate.home_sync_retry_scheduled", {
            proposalId: item.proposal_id,
            action: item.action,
            delayMs: delay,
            ...errorFields(error),
          });
        }
      }
      if (!needsAnotherPass && !this.#homeSyncRescan) {
        return;
      }
    }
    this.#homeSyncRescan = false;
    this.#armAlarm();
  }

  /**
   * Drains due `office_home_sync` rows to D1 `teammate_pending_proposals`.
   * Serialized single-flight inside the DO (`#homeSyncDraining` + `#homeSyncRescan`)
   * so concurrent callers never issue overlapping D1 upserts and deletes.
   */
  async #drainHomeSync(
    principalHint: HomeSyncPrincipalHint | null = null
  ): Promise<void> {
    if (principalHint !== null) {
      this.#homeSyncPrincipalHint = principalHint;
    }
    this.#homeSyncRescan = true;
    while (this.#homeSyncRescan) {
      if (this.#homeSyncDraining !== null) {
        // oxlint-disable-next-line no-await-in-loop -- serialize concurrent Home sync callers
        await this.#homeSyncDraining;
        continue;
      }
      this.#homeSyncDraining = this.#runHomeSyncLoop();
      try {
        // oxlint-disable-next-line no-await-in-loop -- single-flight Home sync drain
        await this.#homeSyncDraining;
      } finally {
        this.#homeSyncDraining = null;
        if (!this.#homeSyncRescan) {
          this.#homeSyncPrincipalHint = null;
        }
      }
    }
  }

  /** Durably records that Connect must be fenced to at least `generation` and arms alarm retry. */
  markConnectFenceNeeded(principal: TeammateId, generation: number): void {
    this.ctx.storage.transactionSync(() => {
      const meta = this.#meta();
      if (meta === undefined) {
        this.#sql().exec(
          `INSERT INTO office_meta
            (singleton, principal, generation, erased_at, erased_reason,
             connect_fence_target, connect_fence_acked, alarm_backoff_attempts, alarm_backoff_until)
           VALUES (1, ?, ?, NULL, NULL, ?, 0, 0, ?)`,
          principal,
          generation,
          generation,
          Date.now() + 5000
        );
      } else {
        this.#sql().exec(
          `UPDATE office_meta
           SET connect_fence_target = max(connect_fence_target, ?),
               alarm_backoff_until = COALESCE(alarm_backoff_until, ?)
           WHERE singleton = 1`,
          generation,
          Date.now() + 5000
        );
      }
      this.#armAlarm();
    });
  }

  /** Marks Connect fence propagation acknowledged up to `generation`. */
  ackConnectFence(generation: number): void {
    this.ctx.storage.transactionSync(() => {
      this.#sql().exec(
        `UPDATE office_meta
         SET connect_fence_acked = max(connect_fence_acked, ?),
             alarm_backoff_attempts = CASE WHEN connect_fence_target <= max(connect_fence_acked, ?) THEN 0 ELSE alarm_backoff_attempts END,
             alarm_backoff_until = CASE WHEN connect_fence_target <= max(connect_fence_acked, ?) THEN NULL ELSE alarm_backoff_until END
         WHERE singleton = 1`,
        generation,
        generation,
        generation
      );
    });
  }

  /** Drains any unacknowledged Connect revocation fence (runs even on erased offices). */
  async #drainConnectFence(): Promise<void> {
    const meta = this.#meta();
    if (
      meta === undefined ||
      meta.connect_fence_target <= meta.connect_fence_acked ||
      typeof this.env.CONNECT?.fenceAutonomous !== "function"
    ) {
      return;
    }
    if (
      meta.alarm_backoff_until !== null &&
      meta.alarm_backoff_until > Date.now()
    ) {
      return;
    }
    try {
      await this.env.CONNECT.fenceAutonomous({
        principal: meta.principal,
        generation: meta.connect_fence_target,
      });
      this.ackConnectFence(meta.connect_fence_target);
    } catch (error) {
      const nextAttempts = meta.alarm_backoff_attempts + 1;
      const delay = transientBackoffMs(meta.alarm_backoff_attempts);
      this.#sql().exec(
        "UPDATE office_meta SET alarm_backoff_attempts = ?, alarm_backoff_until = ? WHERE singleton = 1",
        nextAttempts,
        Date.now() + delay
      );
      log.warn("teammate.connect_fence_retry_scheduled", {
        principal: meta.principal,
        generation: meta.connect_fence_target,
        delayMs: delay,
        ...errorFields(error),
      });
    }
  }

  /**
   * Derives trust promotion metrics strictly from CONFIRMED `sent` and
   * `dismissed` proposal history for the current generation:
   * - Only confirmed `sent` (never `approved`, `sending`, or reconciled
   *   `unknown_outcome` with `reconciledAs === "happened"`) unedited human
   *   approvals increment `cleanApprovals` in the consecutive streak since the
   *   last quality dismissal.
   * - Edited human approvals (`approved_body !== draft_body`) do NOT increment
   *   `cleanApprovals` (human had to revise the draft).
   * - Dismissals of `failed` proposals (e.g., mail outages) are NOT quality
   *   rejections and do NOT penalize trust or break the clean streak.
   * - Quality dismissals (of `pending` drafts) break the clean streak and
   *   increment `recentRejections` ONLY while they remain inside the clean
   *   window (the most recent `trustPromotionRequirements.minCleanApprovals`
   *   human quality decisions), so a teammate can recover after consecutive
   *   clean approvals.
   * - Undoing a dismissal returns the row to `pending`, reversing its effect.
   */
  #computeTrustMetrics(generation: number): {
    cleanApprovals: number;
    recentRejections: number;
  } {
    const rows = this.#sql()
      .exec<{
        status: string;
        principal: string;
        draft_body: string;
        approved_body: string | null;
        decided_by: string | null;
        receipt_json: string | null;
        dismissed_from_status: string | null;
      }>(
        `SELECT status, principal, draft_body, approved_body, decided_by, receipt_json, dismissed_from_status
         FROM office_proposals
         WHERE generation = ? AND status IN ('sent', 'dismissed')
         ORDER BY seq DESC`,
        generation
      )
      .toArray();

    const cleanWindowSize = trustPromotionRequirements.minCleanApprovals;
    let cleanApprovals = 0;
    let recentRejections = 0;
    let qualityDecisionsSeen = 0;
    let streakOpen = true;
    for (const row of rows) {
      if (row.status === "dismissed") {
        // Dismissing a failed mail-outage card is NOT a draft quality rejection.
        if (row.dismissed_from_status === "failed") {
          continue;
        }
        if (qualityDecisionsSeen < cleanWindowSize) {
          recentRejections += 1;
        }
        qualityDecisionsSeen += 1;
        streakOpen = false;
        continue;
      }
      // Never count a reconciled `unknown_outcome` ("happened") as a clean approval!
      if (row.receipt_json !== null) {
        try {
          const receipt = teammateDeliveryReceiptSchema.parse(
            JSON.parse(row.receipt_json)
          );
          if (receipt.reconciledAs === "happened") {
            continue;
          }
        } catch {
          continue;
        }
      }
      const isHumanApproval =
        row.decided_by !== null && row.decided_by !== row.principal;
      if (!isHumanApproval) {
        continue;
      }
      const isUnedited =
        row.approved_body === null || row.approved_body === row.draft_body;
      if (streakOpen && isUnedited) {
        cleanApprovals += 1;
      }
      qualityDecisionsSeen += 1;
    }
    return { cleanApprovals, recentRejections };
  }

  async #syncTrustMetricsToD1(
    principalId: string,
    generation: number
  ): Promise<void> {
    const { cleanApprovals, recentRejections } =
      this.#computeTrustMetrics(generation);
    await drizzle(this.env.DB)
      .update(teammatePrincipals)
      .set({
        cleanApprovals,
        recentRejections,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(teammatePrincipals.id, principalId),
          eq(teammatePrincipals.generation, generation)
        )
      );
  }

  /** Initializes office metadata and DO-owned playbook when a Teammate is created. */
  async initialize(
    principal: TeammateId,
    generation: number,
    playbook?: {
      readonly skillName: string;
      readonly text: string;
      readonly updatedBy: string;
    }
  ): Promise<void> {
    await this.#assertNotErased(principal);
    this.ctx.storage.transactionSync(() => {
      this.#ensureMeta(principal, generation);
      if (playbook !== undefined) {
        const now = Date.now();
        this.#sql().exec(
          `INSERT INTO office_playbook (singleton, skill_name, version, text, updated_at, updated_by)
           VALUES (1, ?, 1, ?, ?, ?)
           ON CONFLICT(singleton) DO NOTHING`,
          playbook.skillName,
          playbook.text,
          now,
          playbook.updatedBy
        );
      }
    });
  }

  /** Reads the Teammate's DO-owned versioned playbook. */
  getPlaybook(): {
    skillName: string;
    version: number;
    text: string;
    updatedAt: string;
  } | null {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return null;
    }
    const [row] = this.#sql()
      .exec<PlaybookRow>(
        "SELECT skill_name, version, text, updated_at, updated_by FROM office_playbook WHERE singleton = 1"
      )
      .toArray();
    if (row === undefined) {
      return null;
    }
    return {
      skillName: row.skill_name,
      version: row.version,
      text: row.text,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  /** Atomically updates the Teammate's DO-owned playbook and bumps its version. */
  async updatePlaybook(input: {
    principal: TeammateId;
    skillName: string;
    name: string;
    role: string;
    instruction: string;
    replaceBody: boolean;
    updatedBy: string;
    proposalId?: string;
  }): Promise<{
    skillName: string;
    version: number;
    text: string;
    updatedAt: string;
  }> {
    await this.#assertNotErased(input.principal);
    let result!: {
      skillName: string;
      version: number;
      text: string;
      updatedAt: string;
    };
    this.ctx.storage.transactionSync(() => {
      const meta = this.#meta();
      if (meta?.erased_at !== null && meta !== undefined) {
        throw teammateErrors.create("teammate.erased");
      }
      const [current] = this.#sql()
        .exec<PlaybookRow>(
          "SELECT skill_name, version, text, updated_at, updated_by FROM office_playbook WHERE singleton = 1"
        )
        .toArray();
      const nextVersion = (current?.version ?? 0) + 1;
      const nextText =
        current === undefined || input.replaceBody
          ? formatPlaybookSkill({
              skillName: input.skillName,
              name: input.name,
              role: input.role,
              instructions: input.instruction,
            })
          : appendPlaybookGuidance(current.text, input.instruction);
      const now = Date.now();
      this.#sql().exec(
        `INSERT INTO office_playbook (singleton, skill_name, version, text, updated_at, updated_by)
         VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT(singleton) DO UPDATE SET
           skill_name = excluded.skill_name,
           version = excluded.version,
           text = excluded.text,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
        input.skillName,
        nextVersion,
        nextText,
        now,
        input.updatedBy
      );
      this.#recordAudit(
        "teammate.playbook.updated",
        input.principal,
        { type: "person", userId: input.updatedBy },
        {
          skill: input.skillName,
          version: nextVersion,
          replaceBody: input.replaceBody,
          ...(input.proposalId === undefined
            ? {}
            : { proposalId: input.proposalId }),
        }
      );
      result = {
        skillName: input.skillName,
        version: nextVersion,
        text: nextText,
        updatedAt: new Date(now).toISOString(),
      };
    });
    this.#audit.deliverSoon();
    return result;
  }

  /** Checks whether `contactEmail` is tombstoned locally OR deployment-wide as an erased person. */
  async isPersonErased(contactEmail: string): Promise<boolean> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return true;
    }
    const hash = await emailHashOf(this.env, contactEmail);
    if (this.#isEmailHashErased(hash)) {
      return true;
    }
    return await isErasedEmail(this.env, contactEmail);
  }

  /**
   * Monotonic generation fence: atomically advances the office's generation,
   * invalidates every older `pending` AND not-yet-sent `approved` proposal in
   * SQLite and D1 (NEVER deleting unresolved `unknown_outcome` Home cards!),
   * drops stale `pending` dispatch jobs (leaving any `in_flight` job for
   * honest reconciliation), records durable Connect fence requirement, and
   * audits in the same transaction.
   */
  async advanceGeneration(
    principal: TeammateId,
    newGeneration: number,
    reason: string,
    byUserId?: string
  ): Promise<{ invalidatedCount: number }> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return { invalidatedCount: 0 };
    }
    let invalidatedCount = 0;
    this.ctx.storage.transactionSync(() => {
      const currentMeta = this.#meta();
      if (currentMeta?.erased_at !== null && currentMeta !== undefined) {
        return;
      }
      this.#ensureMeta(principal, newGeneration);
      this.#sql().exec(
        "UPDATE office_meta SET connect_fence_target = max(connect_fence_target, ?) WHERE singleton = 1",
        newGeneration
      );
      const now = Date.now();
      const stale = this.#sql()
        .exec<{ id: string }>(
          "SELECT id FROM office_proposals WHERE status IN ('pending', 'approved') AND generation < ?",
          newGeneration
        )
        .toArray();
      invalidatedCount = stale.length;
      if (stale.length > 0) {
        this.#sql().exec(
          "UPDATE office_proposals SET status = 'invalidated', failure_code = ?, updated_at = ? WHERE status IN ('pending', 'approved') AND generation < ?",
          `generation_fenced:${reason}`,
          now,
          newGeneration
        );
        for (const item of stale) {
          this.#queueHomeSync(item.id, "delete");
        }
      }
      // Drop pending (not-yet-sent) dispatch jobs from older generations.
      // Leave `in_flight` jobs alone so they reconcile honestly as `unknown_outcome`.
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE generation < ? AND status = 'pending'",
        newGeneration
      );
      this.#recordAudit(
        "teammate.generation.advanced",
        principal,
        byUserId === undefined
          ? { type: "system" }
          : { type: "person", userId: byUserId },
        { generation: newGeneration, invalidated: stale.length, reason }
      );
      this.#armAlarm();
    });
    this.#audit.deliverSoon();

    // Wait for any in-flight Home sync drain to settle before bulk-deleting stale
    // generation rows, preserving unresolved `unknown_outcome` cards across pause / sponsor transfer.
    await this.#waitForHomeSyncIdle();
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(
        and(
          eq(teammatePendingProposals.principal, principal),
          lt(teammatePendingProposals.generation, newGeneration),
          ne(teammatePendingProposals.status, "unknown_outcome")
        )
      );
    await this.#drainHomeSync();
    return { invalidatedCount };
  }

  /** Seeds a verified known conversation thread (outbound-initiated, tests, or local dev). */
  async seedThread(input: {
    principal: TeammateId;
    generation: number;
    threadId: string;
    contact: string;
    subject: string;
    initialBody?: string;
    fromAddress: string;
    external?: boolean;
  }): Promise<TeammateThreadSummary> {
    await this.#assertNotErased(input.principal);
    const contact = input.contact.toLowerCase();
    if (await isErasedEmail(this.env, contact)) {
      throw teammateErrors.create("teammate.erased");
    }
    const contactHash = await emailHashOf(this.env, contact);
    const msgId = `seed_${await sha256Hex(`${input.threadId}:${contact}`)}`;
    let summary!: TeammateThreadSummary;
    this.ctx.storage.transactionSync(() => {
      this.#ensureMeta(input.principal, input.generation);
      if (this.#isEmailHashErased(contactHash)) {
        throw teammateErrors.create("teammate.erased");
      }
      const now = Date.now();
      const [existing] = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE thread_id = ?",
          input.threadId
        )
        .toArray();
      if (existing !== undefined) {
        if (existing.contact !== contact) {
          throw teammateErrors.create("teammate.forbidden");
        }
        summary = toThreadSummary(existing);
        return;
      }
      const preview = (input.initialBody ?? input.subject).slice(0, 240);
      const hasInitial =
        input.initialBody !== undefined && input.initialBody.trim().length > 0;
      this.#sql().exec(
        `INSERT INTO office_threads (thread_id, contact, subject, known, external, message_count, last_message_at, preview, follow_up_run_id)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, NULL)`,
        input.threadId,
        contact,
        input.subject,
        input.external === false ? 0 : 1,
        hasInitial ? 1 : 0,
        now,
        preview
      );
      if (hasInitial && input.initialBody !== undefined) {
        this.#sql().exec(
          `INSERT OR IGNORE INTO office_messages
            (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
           VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, NULL, 'verified', ?)`,
          msgId,
          input.threadId,
          input.fromAddress,
          contact,
          input.subject,
          input.initialBody,
          input.threadId,
          now
        );
      }
      const row = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE thread_id = ?",
          input.threadId
        )
        .one();
      summary = toThreadSummary(row);
    });
    return summary;
  }

  /** Verifies that `threadId`, if it already exists, belongs to `contact`. */
  assertThreadOwner(threadId: string, contact: string): void {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      throw teammateErrors.create("teammate.erased");
    }
    const normalized = contact.trim().toLowerCase();
    const [existing] = this.#sql()
      .exec<{ contact: string }>(
        "SELECT contact FROM office_threads WHERE thread_id = ?",
        threadId
      )
      .toArray();
    if (existing !== undefined && existing.contact !== normalized) {
      throw teammateErrors.create("teammate.forbidden");
    }
  }

  /**
   * Associates a durable follow-up run ID with a conversation thread, enforcing
   * thread contact ownership when `contact` is provided and returning any prior
   * follow-up run ID so callers can cancel it cleanly.
   */
  async setThreadFollowUpRun(
    principal: TeammateId,
    threadId: string,
    runId: string | null,
    contact?: string
  ): Promise<{ previousFollowUpRunId: string | null }> {
    await this.#assertNotErased(principal);
    const normalizedContact = contact?.trim().toLowerCase();
    const contactHash =
      normalizedContact === undefined
        ? null
        : await emailHashOf(this.env, normalizedContact);
    let previousFollowUpRunId: string | null = null;
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta !== undefined && liveMeta.erased_at !== null) {
        throw teammateErrors.create("teammate.erased");
      }
      if (contactHash !== null && this.#isEmailHashErased(contactHash)) {
        throw teammateErrors.create("teammate.erased");
      }
      const [existing] = this.#sql()
        .exec<{ contact: string; follow_up_run_id: string | null }>(
          "SELECT contact, follow_up_run_id FROM office_threads WHERE thread_id = ?",
          threadId
        )
        .toArray();
      if (
        existing !== undefined &&
        normalizedContact !== undefined &&
        existing.contact !== normalizedContact
      ) {
        throw teammateErrors.create("teammate.forbidden");
      }
      previousFollowUpRunId = existing?.follow_up_run_id ?? null;
      this.#sql().exec(
        "UPDATE office_threads SET follow_up_run_id = ? WHERE thread_id = ?",
        runId,
        threadId
      );
    });
    return { previousFollowUpRunId };
  }

  /** Checks whether `(threadId, contact)` is a known verified thread. */
  isKnownThread(threadId: string, contact: string): boolean {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return false;
    }
    const [row] = this.#sql()
      .exec<{ known: number }>(
        "SELECT known FROM office_threads WHERE thread_id = ? AND contact = ? AND known = 1",
        threadId,
        contact.toLowerCase()
      )
      .toArray();
    return row !== undefined;
  }

  /** Checks whether `(threadId, contact)` is a known EXTERNAL conversation. */
  isKnownExternalThread(threadId: string, contact: string): boolean {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return false;
    }
    const [row] = this.#sql()
      .exec<{ known: number }>(
        "SELECT known FROM office_threads WHERE thread_id = ? AND contact = ? AND known = 1 AND external = 1",
        threadId,
        contact.toLowerCase()
      )
      .toArray();
    return row !== undefined;
  }

  /** Reads full chronological message history for a thread (optionally verifying contact ownership). */
  getThreadMessages(
    threadId: string,
    requiredContact?: string
  ): TeammateThreadMessage[] {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return [];
    }
    if (requiredContact !== undefined) {
      const [thread] = this.#sql()
        .exec<{ contact: string }>(
          "SELECT contact FROM office_threads WHERE thread_id = ?",
          threadId
        )
        .toArray();
      if (
        thread !== undefined &&
        thread.contact !== requiredContact.toLowerCase()
      ) {
        return [];
      }
    }
    return this.#sql()
      .exec<MessageRow>(
        "SELECT * FROM office_messages WHERE thread_id = ? ORDER BY seq ASC",
        threadId
      )
      .toArray()
      .map(toThreadMessage);
  }

  /** Cursor-paged mailbox threads, newest activity first. */
  listThreads(
    cursor?: string,
    limit = 25
  ): TeammateCursorPage<TeammateThreadSummary> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return { items: [], nextCursor: null };
    }
    const bounded = Math.min(Math.max(1, limit), 100);
    let rows: ThreadRow[];
    if (cursor !== undefined && cursor.includes(":")) {
      const sep = cursor.indexOf(":");
      const ts = Number(cursor.slice(0, sep));
      const tid = cursor.slice(sep + 1);
      rows = Number.isFinite(ts)
        ? this.#sql()
            .exec<ThreadRow>(
              `SELECT * FROM office_threads
               WHERE last_message_at < ? OR (last_message_at = ? AND thread_id < ?)
               ORDER BY last_message_at DESC, thread_id DESC
               LIMIT ?`,
              ts,
              ts,
              tid,
              bounded + 1
            )
            .toArray()
        : [];
    } else {
      rows = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads ORDER BY last_message_at DESC, thread_id DESC LIMIT ?",
          bounded + 1
        )
        .toArray();
    }
    const hasMore = rows.length > bounded;
    const slice = hasMore ? rows.slice(0, bounded) : rows;
    const last = slice.at(-1);
    return {
      items: slice.map(toThreadSummary),
      nextCursor:
        hasMore && last !== undefined
          ? `${String(last.last_message_at)}:${last.thread_id}`
          : null,
    };
  }

  /** Cursor-paged proposal history, newest first. */
  listProposals(
    cursor?: string,
    limit = 25
  ): TeammateCursorPage<TeammateProposal> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return { items: [], nextCursor: null };
    }
    const currentGen = meta?.generation ?? 1;
    const bounded = Math.min(Math.max(1, limit), 100);
    const beforeSeq = cursor === undefined ? null : Number(cursor);
    const rows =
      beforeSeq !== null && Number.isSafeInteger(beforeSeq)
        ? this.#sql()
            .exec<ProposalRow>(
              "SELECT * FROM office_proposals WHERE seq < ? ORDER BY seq DESC LIMIT ?",
              beforeSeq,
              bounded + 1
            )
            .toArray()
        : this.#sql()
            .exec<ProposalRow>(
              "SELECT * FROM office_proposals ORDER BY seq DESC LIMIT ?",
              bounded + 1
            )
            .toArray();
    const hasMore = rows.length > bounded;
    const slice = hasMore ? rows.slice(0, bounded) : rows;
    const jobs = new Map(
      this.#sql()
        .exec<{ proposal_id: string; status: string }>(
          "SELECT proposal_id, status FROM office_dispatch_jobs"
        )
        .toArray()
        .map((j) => [j.proposal_id, j.status])
    );
    const last = slice.at(-1);
    return {
      items: slice.map((row) => toProposal(row, currentGen, jobs.get(row.id))),
      nextCursor: hasMore && last !== undefined ? String(last.seq) : null,
    };
  }

  /** Reads a single proposal in full. */
  getProposal(proposalId: string): TeammateProposal | null {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return null;
    }
    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        proposalId
      )
      .toArray();
    if (row === undefined) {
      return null;
    }
    const [job] = this.#sql()
      .exec<{ status: string }>(
        "SELECT status FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      )
      .toArray();
    return toProposal(row, meta?.generation ?? row.generation, job?.status);
  }

  /**
   * Resolves an existing thread for `contact` using `In-Reply-To`, `References`
   * (newest-first), and `office_messages.message_id` lineage so multi-turn
   * replies match outbound messages sent by this Teammate (normalizing bare vs
   * angle-bracketed Message-IDs consistently).
   */
  #resolveExistingThread(
    contact: string,
    candidates: readonly string[]
  ): ThreadRow | undefined {
    for (const rawCandidate of candidates) {
      const normalized = normalizeMessageId(rawCandidate) ?? rawCandidate;
      const bare = normalized.replaceAll(/^<+|>+$/gu, "");
      const [byMsg] = this.#sql()
        .exec<{ thread_id: string }>(
          "SELECT thread_id FROM office_messages WHERE message_id = ? OR message_id = ? LIMIT 1",
          normalized,
          bare
        )
        .toArray();
      const targetThreadId = byMsg?.thread_id ?? normalized;
      const [thread] = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE (thread_id = ? OR thread_id = ?) AND contact = ?",
          targetThreadId,
          rawCandidate,
          contact
        )
        .toArray();
      if (thread !== undefined) {
        return thread;
      }
    }
    return undefined;
  }

  /** Counts autonomous outbound proposals (including `unknown_outcome` & reconciled autonomous sends) on `threadId` in the last 24h. */
  #recentAutoRepliesOnThread(threadId: string, principalId: string): number {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const [row] = this.#sql()
      .exec<{ c: number }>(
        `SELECT count(*) AS c
         FROM office_proposals
         WHERE thread_id = ?
           AND (was_autonomous = 1 OR decided_by = ?)
           AND status IN ('approved', 'sending', 'sent', 'unknown_outcome')
           AND created_at >= ?`,
        threadId,
        principalId,
        cutoff
      )
      .toArray();
    return row?.c ?? 0;
  }

  /** Resolves/allocates a non-colliding thread ID and records the inbound message. */
  async #admitInboundThread(
    input: ReceiveInboundInput,
    contact: string
  ): Promise<
    | {
        ok: true;
        resolvedThreadId: string;
        knownThread: boolean;
        followUpRunId: string | null;
      }
    | { ok: false }
  > {
    const lineageCandidates = [
      ...(input.inReplyTo === null ? [] : [input.inReplyTo]),
      ...[...(input.references ?? [])].toReversed(),
      input.threadId,
    ];
    const threadRow = this.#resolveExistingThread(contact, lineageCandidates);
    const knownThread = threadRow?.known === 1;

    if (input.external && !knownThread && input.allowNewThread !== true) {
      return { ok: false };
    }

    let resolvedThreadId = threadRow?.thread_id ?? input.threadId;
    if (threadRow === undefined) {
      const [colliding] = this.#sql()
        .exec<{ contact: string }>(
          "SELECT contact FROM office_threads WHERE thread_id = ?",
          resolvedThreadId
        )
        .toArray();
      if (colliding !== undefined && colliding.contact !== contact) {
        if (input.external) {
          return { ok: false };
        }
        const scoped = await sha256Hex(`${resolvedThreadId}:${contact}`);
        resolvedThreadId = `<thr-${scoped.slice(0, 24)}@${teammateMailDomainOf(this.env)}>`;
      }
    }

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      if (threadRow === undefined) {
        this.#sql().exec(
          `INSERT INTO office_threads
            (thread_id, contact, subject, known, external, message_count, last_message_at, preview, follow_up_run_id)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
          resolvedThreadId,
          contact,
          input.subject,
          input.external ? 0 : 1,
          input.external ? 1 : 0,
          now,
          input.body.slice(0, 240)
        );
      } else {
        this.#sql().exec(
          `UPDATE office_threads
           SET message_count = message_count + 1, last_message_at = ?, preview = ?
           WHERE thread_id = ?`,
          now,
          input.body.slice(0, 240),
          resolvedThreadId
        );
      }
      this.#sql().exec(
        `INSERT OR IGNORE INTO office_messages
          (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
         VALUES (?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        resolvedThreadId,
        contact,
        input.principal.address,
        input.subject,
        input.body,
        input.messageId,
        input.inReplyTo,
        input.badge,
        now
      );
    });

    return {
      ok: true,
      resolvedThreadId,
      knownThread,
      followUpRunId: threadRow?.follow_up_run_id ?? null,
    };
  }

  /**
   * Receives an inbound email, resolves thread lineage through
   * `office_messages.message_id` / `References`, enforces the outside-mail
   * known-thread guard and per-thread auto-reply cap, records full thread
   * history, assembles a real `ExecutionEnvelope` draft, and either holds for
   * sponsor approval (`asks_first`) or dispatches directly under
   * `does_it_then_tells_you`.
   */
  async receiveInbound(input: ReceiveInboundInput): Promise<{
    accepted: boolean;
    threadId: string | null;
    proposal: TeammateProposal | null;
    followUpRunId: string | null;
  }> {
    const rejected = {
      accepted: false,
      threadId: null,
      proposal: null,
      followUpRunId: null,
    };
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (input.principal.generation < meta.generation) {
      return rejected;
    }
    const contact = input.contact.toLowerCase();
    if (await isErasedEmail(this.env, contact)) {
      return rejected;
    }
    const contactHash = await emailHashOf(this.env, contact);
    if (this.#isEmailHashErased(contactHash)) {
      return rejected;
    }

    const existingProposal = this.getProposal(input.id);
    if (existingProposal !== null) {
      const waitingStatus =
        existingProposal.status === "pending" ||
        existingProposal.status === "unknown_outcome" ||
        existingProposal.status === "failed"
          ? existingProposal.status
          : null;
      if (waitingStatus !== null) {
        this.ctx.storage.transactionSync(() => {
          this.#queueHomeSync(existingProposal.id, "upsert", waitingStatus);
        });
        await this.#drainHomeSync(input.principal);
      }
      const [existingThread] = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE thread_id = ?",
          existingProposal.threadId
        )
        .toArray();
      return {
        accepted: true,
        threadId: existingProposal.threadId,
        proposal: existingProposal,
        followUpRunId: existingThread?.follow_up_run_id ?? null,
      };
    }

    const admitted = await this.#admitInboundThread(input, contact);
    if (!admitted.ok) {
      return rejected;
    }
    const { resolvedThreadId, knownThread, followUpRunId } = admitted;

    const threadHistory = this.getThreadMessages(resolvedThreadId);
    const localPlaybook = this.getPlaybook();
    const requester: TeammateRequester = {
      type: "external_mail",
      address: contact,
      badge: input.badge,
    };
    const audience: TeammateAudience = input.external
      ? {
          type: "external",
          addresses: [contact],
          policy: input.principal.externalDisclosurePolicy,
        }
      : { type: "company" };

    const ownEnv = withOwnObject(this.env, this.ctx, this);
    const drafted = await draftTeammateReply(ownEnv, {
      teammate: input.principal,
      requester,
      audience,
      threadId: resolvedThreadId,
      threadHistory,
      latestMessage: {
        from: contact,
        subject: input.subject,
        body: input.body,
        messageId: normalizeMessageId(input.messageId) ?? input.messageId,
        badge: input.badge,
      },
      knownThread,
      externalRecipient: input.external,
      playbookOverride: localPlaybook,
    });

    // Note: the 24-hour per-thread auto-reply cap is enforced ATOMICALLY inside
    // `createProposal`'s `transactionSync` so concurrent inbound messages cannot
    // race past the cap!
    const proposal = await this.createProposal({
      id: input.id,
      principal: input.principal,
      requester,
      audience,
      threadId: resolvedThreadId,
      recipient: contact,
      subject: drafted.subject,
      draftBody: drafted.body,
      effectiveTrustMode: drafted.effectiveTrustMode,
      forcedAsksFirstReason: drafted.forcedAsksFirstReason,
      evidence: drafted.evidence,
      triggerMessageId: normalizeMessageId(input.messageId) ?? input.messageId,
    });

    return {
      accepted: true,
      threadId: resolvedThreadId,
      proposal,
      followUpRunId,
    };
  }

  /**
   * Stores a new proposal (revision 1), idempotently returning an existing
   * proposal on replay and re-indexing Home cleanly.
   * Atomically enforces:
   * - Generation fence & deployment-wide + local person erasure tombstones
   * - Thread contact ownership on WRITE (`teammate.forbidden` on mismatch)
   * - 24-hour per-thread auto-reply cap inside the same `transactionSync`
   */
  async createProposal(
    input: CreateOfficeProposalInput
  ): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const recipient = input.recipient.toLowerCase();
    if (await isErasedEmail(this.env, recipient)) {
      throw teammateErrors.create("teammate.erased");
    }
    const recipientHash = await emailHashOf(this.env, recipient);

    // Replay idempotency: return existing proposal cleanly and refresh Home index.
    const existing = this.getProposal(input.id);
    if (existing !== null) {
      const waitingStatus =
        existing.status === "pending" ||
        existing.status === "unknown_outcome" ||
        existing.status === "failed"
          ? existing.status
          : null;
      if (waitingStatus !== null) {
        this.ctx.storage.transactionSync(() => {
          this.#queueHomeSync(existing.id, "upsert", waitingStatus);
        });
        await this.#drainHomeSync(input.principal);
      }
      return existing;
    }

    const cc = input.cc ?? [];
    const revision = 1;
    const normalizedTriggerId = normalizeMessageId(input.triggerMessageId);
    const hash = await computeProposalHash({
      principal: input.principal.id,
      sponsor: input.principal.sponsor,
      generation: input.principal.generation,
      revision,
      recipient,
      cc,
      subject: input.subject,
      body: input.draftBody,
      threadId: input.threadId,
      inReplyTo: normalizedTriggerId,
      evidenceHash: input.evidence.evidenceHash,
      trustMode: input.principal.trustMode,
    });

    let effectiveTrustMode: TeammateTrustMode = input.effectiveTrustMode;
    let forcedAsksFirstReason: ForcedAsksFirstReason | null =
      input.forcedAsksFirstReason;
    let autoSend =
      effectiveTrustMode === "does_it_then_tells_you" &&
      forcedAsksFirstReason === null &&
      !(
        input.evidence.externalRecipient &&
        input.principal.externalDisclosurePolicy === "never_external"
      );
    const now = Date.now();

    let created = false;
    this.ctx.storage.transactionSync(() => {
      const meta = this.#ensureMeta(
        input.principal.id,
        input.principal.generation
      );
      if (input.principal.generation < meta.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      // Enforce person erasure tombstones on recipient, sponsor, and person requester.
      if (
        this.#isEmailHashErased(recipientHash) ||
        this.#isPersonIdErased(input.principal.sponsor) ||
        (input.requester.type === "person" &&
          this.#isPersonIdErased(input.requester.userId))
      ) {
        throw teammateErrors.create("teammate.erased");
      }
      // Enforce thread contact ownership on WRITE: never create a proposal on
      // an existing thread owned by a different contact!
      const [existingThread] = this.#sql()
        .exec<{ contact: string }>(
          "SELECT contact FROM office_threads WHERE thread_id = ?",
          input.threadId
        )
        .toArray();
      if (
        existingThread !== undefined &&
        existingThread.contact !== recipient
      ) {
        throw teammateErrors.create("teammate.forbidden");
      }
      // Enforce 24-hour per-thread auto-reply cap ATOMICALLY inside the insert tx!
      if (
        autoSend &&
        this.#recentAutoRepliesOnThread(input.threadId, input.principal.id) >=
          maxAutoRepliesPerThread24h
      ) {
        autoSend = false;
        effectiveTrustMode = "asks_first";
        forcedAsksFirstReason = "auto_reply_cap";
      }
      const status: TeammateProposalStatus = autoSend ? "approved" : "pending";
      const serializedAllowedActions = serializeAllowedConnectionActions(
        input.allowedConnectionActions
      );
      const inserted = this.#sql()
        .exec<{ id: string }>(
          `INSERT OR IGNORE INTO office_proposals (
          id, revision, generation, principal, sponsor, requester_json, audience_json,
          status, trust_mode, effective_trust_mode, forced_asks_first_reason,
          thread_id, trigger_message_id, from_address, recipient, cc_json, subject,
          draft_body, approved_body, proposal_hash, approved_hash, evidence_json,
          task_instruction, allowed_connection_actions_json, was_autonomous, dismissed_from_status,
          receipt_json, failure_code, created_at, updated_at, decided_at, decided_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)
        RETURNING id`,
          input.id,
          revision,
          input.principal.generation,
          input.principal.id,
          input.principal.sponsor,
          JSON.stringify(input.requester),
          JSON.stringify(input.audience),
          status,
          input.principal.trustMode,
          effectiveTrustMode,
          forcedAsksFirstReason,
          input.threadId,
          normalizedTriggerId,
          input.principal.address,
          recipient,
          JSON.stringify(cc),
          input.subject,
          input.draftBody,
          autoSend ? input.draftBody : null,
          hash,
          autoSend ? hash : null,
          JSON.stringify(input.evidence),
          input.taskInstruction ?? null,
          serializedAllowedActions,
          autoSend ? 1 : 0,
          now,
          now,
          autoSend ? now : null,
          autoSend ? input.principal.id : null
        )
        .toArray();
      created = inserted.length === 1;
      if (!created) {
        return;
      }
      this.#recordAudit(
        "teammate.proposal.created",
        input.id,
        {
          type: "teammate",
          principal: input.principal.id,
          sponsor: input.principal.sponsor,
          requesterType: input.requester.type,
          audienceType: input.audience.type,
          generation: input.principal.generation,
        },
        {
          revision,
          status,
          effectiveTrustMode,
          forcedReason: forcedAsksFirstReason,
          contested: input.evidence.hasContestedFacts,
        }
      );
      if (autoSend) {
        const deliveryKey = deliveryKeyOf(
          input.principal.id,
          input.id,
          revision
        );
        this.#sql().exec(
          `INSERT OR IGNORE INTO office_dispatch_jobs
            (proposal_id, generation, revision, delivery_key, attempt, transient_failures, next_attempt_at, status, last_error)
           VALUES (?, ?, ?, ?, 0, 0, ?, 'pending', NULL)`,
          input.id,
          input.principal.generation,
          revision,
          deliveryKey,
          now + initialRecoveryDelayMs
        );
        this.#armAlarm();
      } else {
        this.#queueHomeSync(input.id, "upsert", "pending");
      }
    });

    const proposal = this.getProposal(input.id);
    if (proposal === null) {
      throw new Error("Proposal was not stored");
    }

    if (created) {
      this.#audit.deliverSoon();
    }

    if (autoSend && created) {
      this.ctx.waitUntil(
        this.#dispatchProposal(proposal.id, proposal.generation, revision, now)
      );
    } else if (
      proposal.status === "pending" ||
      proposal.status === "unknown_outcome" ||
      proposal.status === "failed"
    ) {
      await this.#drainHomeSync(input.principal);
    }

    return proposal;
  }

  async #indexForHome(
    proposal: TeammateProposal,
    info: HomeSyncPrincipalHint,
    waitingStatus: TeammateWaitingProposal["status"],
    recipientHash: string
  ): Promise<void> {
    const [thread] = this.#sql()
      .exec<{ preview: string }>(
        "SELECT preview FROM office_threads WHERE thread_id = ?",
        proposal.threadId
      )
      .toArray();
    const effectiveSponsor =
      waitingStatus === "unknown_outcome" && info.sponsor !== undefined
        ? info.sponsor
        : proposal.sponsor;
    const waitingPayload = toWaitingProposal(
      { ...proposal, sponsor: effectiveSponsor },
      info,
      thread?.preview ?? proposal.subject,
      waitingStatus
    );
    const db = drizzle(this.env.DB);
    await insertWhere(
      db,
      teammatePendingProposals,
      {
        id: proposal.id,
        principal: proposal.principal,
        sponsor: effectiveSponsor,
        generation: proposal.generation,
        revision: proposal.revision,
        status: waitingPayload.status,
        payload: JSON.stringify(waitingPayload),
        createdAt: new Date(proposal.createdAt),
      },
      and(
        notExists(
          db
            .select({ one: sql`1` })
            .from(teammateErasures)
            .where(eq(teammateErasures.principal, proposal.principal))
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(personErasures)
            .where(erasedAddress(recipientHash))
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(personErasures)
            .where(eq(personErasures.userId, effectiveSponsor))
        ),
        exists(
          db
            .select({ one: sql`1` })
            .from(teammatePrincipals)
            .where(
              waitingStatus === "unknown_outcome"
                ? and(
                    eq(teammatePrincipals.id, proposal.principal),
                    ne(teammatePrincipals.status, "erased")
                  )
                : and(
                    eq(teammatePrincipals.id, proposal.principal),
                    ne(teammatePrincipals.status, "erased"),
                    eq(teammatePrincipals.generation, proposal.generation)
                  )
            )
        )
      )
    ).onConflictDoUpdate({
      target: teammatePendingProposals.id,
      set: {
        sponsor: effectiveSponsor,
        generation: proposal.generation,
        revision: proposal.revision,
        status: waitingPayload.status,
        payload: JSON.stringify(waitingPayload),
      },
      setWhere: sql`excluded.generation > ${teammatePendingProposals.generation} OR (excluded.generation = ${teammatePendingProposals.generation} AND excluded.revision >= ${teammatePendingProposals.revision})`,
    });
  }

  /**
   * Approves a pending proposal bound to its exact hash, generation, and
   * revision, then kicks off direct `waitUntil` dispatch.
   */
  async approveProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    revision: number;
    proposalHash: string;
    editedBody?: string;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    const startedAt = Date.now();
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (
      input.generation !== input.principal.generation ||
      input.generation !== meta.generation
    ) {
      throw teammateErrors.create("teammate.stale_generation");
    }

    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        input.proposalId
      )
      .toArray();
    if (row === undefined) {
      throw teammateErrors.create("teammate.not_found");
    }
    if (row.generation !== input.generation) {
      throw teammateErrors.create("teammate.stale_generation");
    }
    if (row.status !== "pending") {
      throw teammateErrors.create("teammate.not_pending");
    }
    if (
      row.revision !== input.revision ||
      row.proposal_hash !== input.proposalHash
    ) {
      throw teammateErrors.create("teammate.hash_mismatch");
    }

    const evidence = teammateDraftEvidenceSchema.parse(
      JSON.parse(row.evidence_json)
    );
    // Re-check recipient internal membership LIVE (never rely solely on draft-time flag!).
    const liveExternal = !(await isActiveInternalMemberEmail(
      this.env,
      row.recipient
    ));
    if (
      liveExternal &&
      input.principal.externalDisclosurePolicy === "never_external"
    ) {
      throw teammateErrors.create("teammate.external_blocked");
    }
    if (await isErasedEmail(this.env, row.recipient)) {
      throw teammateErrors.create("teammate.erased");
    }

    // Re-verify evidence dependencies before accepting approval.
    const verified = await verifyEvidenceBeforeSend(
      this.env,
      input.principal,
      evidence,
      {
        playbookOverride: this.getPlaybook(),
        checkPlaybookVersion: true,
        externalRecipient: liveExternal,
      }
    );
    if (!verified.ok) {
      throw teammateErrors.create(
        verified.reason === "external_disclosure_blocked"
          ? "teammate.external_blocked"
          : "teammate.evidence_changed"
      );
    }

    const finalBody = input.editedBody ?? row.draft_body;
    const cc = z.array(z.string()).parse(JSON.parse(row.cc_json));
    const approvedHash = await computeProposalHash({
      principal: input.principal.id,
      sponsor: row.sponsor,
      generation: row.generation,
      revision: row.revision,
      recipient: row.recipient,
      cc,
      subject: row.subject,
      body: finalBody,
      threadId: row.thread_id,
      inReplyTo: row.trigger_message_id,
      evidenceHash: evidence.evidenceHash,
      trustMode: teammateTrustModeSchema.parse(row.trust_mode),
    });
    const recipientHash = await emailHashOf(this.env, row.recipient);

    const now = Date.now();
    const deliveryKey = deliveryKeyOf(input.principal.id, row.id, row.revision);

    // Atomic CAS + job creation + audit outbox + synchronous alarm arming.
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        throw teammateErrors.create("teammate.erased");
      }
      if (liveMeta !== undefined && liveMeta.generation !== input.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      if (this.#isEmailHashErased(recipientHash)) {
        throw teammateErrors.create("teammate.erased");
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET status = 'approved', approved_body = ?, approved_hash = ?,
               decided_at = ?, decided_by = ?, updated_at = ?
           WHERE id = ? AND status = 'pending' AND generation = ? AND revision = ? AND proposal_hash = ?
           RETURNING id`,
          finalBody,
          approvedHash,
          now,
          input.decidedBy,
          now,
          row.id,
          row.generation,
          row.revision,
          input.proposalHash
        )
        .toArray();
      if (updated.length !== 1) {
        throw teammateErrors.create("teammate.not_pending");
      }
      this.#sql().exec(
        `INSERT OR REPLACE INTO office_dispatch_jobs
          (proposal_id, generation, revision, delivery_key, attempt, transient_failures, next_attempt_at, status, last_error)
         VALUES (?, ?, ?, ?, 0, 0, ?, 'pending', NULL)`,
        row.id,
        row.generation,
        row.revision,
        deliveryKey,
        now + initialRecoveryDelayMs
      );
      this.#queueHomeSync(row.id, "delete");
      this.#recordAudit(
        "teammate.proposal.approved",
        row.id,
        { type: "person", userId: input.decidedBy },
        {
          principal: input.principal.id,
          generation: row.generation,
          revision: row.revision,
          edited: finalBody !== row.draft_body,
        }
      );
      this.#armAlarm();
    });
    this.#audit.deliverSoon();

    // Clear from D1 pending index (trust metrics update ONLY once confirmed `sent`!).
    await this.#drainHomeSync(input.principal);

    // Direct `waitUntil` dispatch for low-latency delivery.
    this.ctx.waitUntil(
      this.#dispatchProposal(row.id, row.generation, row.revision, startedAt)
    );

    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    return updated;
  }

  /** Re-verifies D1 principal active/generation/sponsor `memberMayAct`/tombstone before dispatch claim. */
  async #loadLivePrincipalForDispatch(
    principalId: string,
    proposalId: string,
    generation: number,
    revision: number,
    expectedSponsor: string
  ): Promise<typeof teammatePrincipals.$inferSelect | null> {
    const db = drizzle(this.env.DB);
    const [d1Tombstone, principalRows] = await db.batch([
      db
        .select({ principal: teammateErasures.principal })
        .from(teammateErasures)
        .where(eq(teammateErasures.principal, principalId)),
      db
        .select()
        .from(teammatePrincipals)
        .where(
          and(
            eq(teammatePrincipals.id, principalId),
            eq(teammatePrincipals.generation, generation),
            eq(teammatePrincipals.status, "active"),
            memberMayAct(teammatePrincipals.sponsor)
          )
        ),
    ]);
    if (d1Tombstone[0] !== undefined) {
      this.ctx.storage.transactionSync(() => {
        this.#applyLocalTombstone(principalId, "d1_tombstone");
      });
      return null;
    }
    const [activePrincipal] = principalRows;
    if (
      activePrincipal === undefined ||
      activePrincipal.sponsor !== expectedSponsor
    ) {
      let invalidated = false;
      this.ctx.storage.transactionSync(() => {
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = 'invalidated', failure_code = 'generation_fenced', updated_at = ?
             WHERE id = ? AND status = 'approved' AND generation = ? AND revision = ?
             RETURNING id`,
            Date.now(),
            proposalId,
            generation,
            revision
          )
          .toArray();
        if (updated.length === 1) {
          invalidated = true;
          this.#sql().exec(
            "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND generation = ? AND revision = ? AND status = 'pending'",
            proposalId,
            generation,
            revision
          );
          this.#queueHomeSync(proposalId, "delete");
          this.#recordAudit(
            "teammate.proposal.invalidated",
            proposalId,
            { type: "system" },
            {
              principal: principalId,
              generation,
              revision,
              reason: "generation_or_sponsor_fenced",
            }
          );
        }
      });
      if (invalidated) {
        this.#audit.deliverSoon();
        await this.#drainHomeSync();
      }
      return null;
    }
    return activePrincipal;
  }

  /** Atomically claims a pending dispatch job with a 60s lease and arms the DO alarm. */
  #claimDispatchJob(
    proposalId: string,
    generation: number,
    revision: number,
    recipientHash: string
  ): {
    row: ProposalRow;
    attempt: number;
    deliveryKey: string;
  } | null {
    let claimed: {
      row: ProposalRow;
      attempt: number;
      deliveryKey: string;
    } | null = null;
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (
        (liveMeta?.erased_at !== null && liveMeta !== undefined) ||
        (liveMeta !== undefined && liveMeta.generation !== generation) ||
        this.#isEmailHashErased(recipientHash)
      ) {
        return;
      }
      const [liveJob] = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE proposal_id = ? AND generation = ? AND revision = ? AND status = 'pending'",
          proposalId,
          generation,
          revision
        )
        .toArray();
      if (liveJob === undefined) {
        return;
      }
      const nextAttempt = liveJob.attempt + 1;
      const jobClaim = this.#sql()
        .exec<{ proposal_id: string }>(
          "UPDATE office_dispatch_jobs SET status = 'in_flight', attempt = ?, next_attempt_at = ? WHERE proposal_id = ? AND generation = ? AND revision = ? AND status = 'pending' RETURNING proposal_id",
          nextAttempt,
          Date.now() + dispatchLeaseMs,
          proposalId,
          generation,
          revision
        )
        .toArray();
      if (jobClaim.length !== 1) {
        return;
      }
      const propClaim = this.#sql()
        .exec<{ id: string }>(
          "UPDATE office_proposals SET status = 'sending', updated_at = ? WHERE id = ? AND generation = ? AND revision = ? AND status = 'approved' RETURNING id",
          Date.now(),
          proposalId,
          generation,
          revision
        )
        .toArray();
      if (propClaim.length !== 1) {
        throw new Error("Proposal state drifted during dispatch claim");
      }
      const [freshRow] = this.#sql()
        .exec<ProposalRow>(
          "SELECT * FROM office_proposals WHERE id = ?",
          proposalId
        )
        .toArray();
      if (freshRow !== undefined) {
        claimed = {
          row: freshRow,
          attempt: nextAttempt,
          deliveryKey: liveJob.delivery_key,
        };
        this.#armAlarm();
      }
    });
    return claimed;
  }

  #loadPendingDispatchCandidate(
    proposalId: string,
    generation: number,
    revision: number
  ): {
    principalId: string;
    row: ProposalRow | null;
    invalidated: boolean;
  } | null {
    const meta = this.#meta();
    if (meta !== undefined && meta.erased_at !== null) {
      return null;
    }
    if (meta !== undefined && meta.generation !== generation) {
      let invalidated = false;
      this.ctx.storage.transactionSync(() => {
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = 'invalidated', failure_code = 'generation_fenced', updated_at = ?
             WHERE id = ? AND status = 'approved' AND generation = ? AND revision = ?
             RETURNING id`,
            Date.now(),
            proposalId,
            generation,
            revision
          )
          .toArray();
        const deletedJob = this.#sql()
          .exec<{ proposal_id: string }>(
            "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND generation = ? AND status = 'pending' RETURNING proposal_id",
            proposalId,
            generation
          )
          .toArray();
        if (updated.length === 1 || deletedJob.length > 0) {
          invalidated = true;
          this.#queueHomeSync(proposalId, "delete");
          this.#recordAudit(
            "teammate.proposal.invalidated",
            proposalId,
            { type: "system" },
            {
              principal: meta.principal,
              generation,
              revision,
              reason: "generation_fenced",
            }
          );
        }
      });
      return invalidated
        ? { principalId: meta.principal, row: null, invalidated: true }
        : null;
    }
    const [job] = this.#sql()
      .exec<DispatchJobRow>(
        "SELECT * FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      )
      .toArray();
    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        proposalId
      )
      .toArray();
    if (
      job === undefined ||
      row === undefined ||
      job.generation !== generation ||
      job.revision !== revision ||
      job.status !== "pending" ||
      row.status !== "approved"
    ) {
      return null;
    }
    return {
      principalId: meta?.principal ?? row.principal,
      row,
      invalidated: false,
    };
  }

  /**
   * Direct dispatch path (`waitUntil` on approval, DO alarm on crash recovery
   * or bounded jittered retries).
   * Order of invariants:
   * 1. Check live D1 principal active/generation/sponsor `memberMayAct`/disclosure policy + erasure tombstone.
   * 2. Run async `verifyEvidenceBeforeSend` (including live known-external-thread check for autonomous sends).
   * 3. Re-run live D1 principal `memberMayAct`, recipient erasure, and live internal/external disclosure check
   *    AFTER evidence verification (right before claiming the job) so nothing stale can slip through!
   * 4. Run ONE synchronous `transactionSync` CAS claim setting `status = 'in_flight'`
   *    with a 60s lease and arming the DO alarm BEFORE any network await.
   */
  async #dispatchProposal(
    proposalId: string,
    generation: number,
    revision: number,
    startedAt: number
  ): Promise<void> {
    const candidate = this.#loadPendingDispatchCandidate(
      proposalId,
      generation,
      revision
    );
    if (candidate === null) {
      return;
    }
    if (candidate.invalidated || candidate.row === null) {
      this.#audit.deliverSoon();
      await this.#drainHomeSync();
      return;
    }
    const initialRow = candidate.row;

    const activePrincipal = await this.#loadLivePrincipalForDispatch(
      candidate.principalId,
      proposalId,
      generation,
      revision,
      initialRow.sponsor
    );
    if (activePrincipal === null) {
      return;
    }

    // Re-check recipient erasure & internal membership LIVE before evidence verification!
    if (await isErasedEmail(this.env, initialRow.recipient)) {
      await this.#markDefinitiveFailure(
        initialRow,
        activePrincipal,
        "teammate.erased",
        "recipient_erased",
        ["approved"]
      );
      return;
    }
    const liveExternal = !(await isActiveInternalMemberEmail(
      this.env,
      initialRow.recipient
    ));
    const isHumanApproved =
      initialRow.decided_by !== null &&
      initialRow.decided_by !== initialRow.principal;
    const knownExternalThread = this.isKnownExternalThread(
      initialRow.thread_id,
      initialRow.recipient
    );

    const evidence = teammateDraftEvidenceSchema.parse(
      JSON.parse(initialRow.evidence_json)
    );
    const verified = await verifyEvidenceBeforeSend(
      this.env,
      {
        id: activePrincipal.id,
        sponsor: activePrincipal.sponsor,
        externalDisclosurePolicy: activePrincipal.externalDisclosurePolicy,
      },
      evidence,
      {
        playbookOverride: this.getPlaybook(),
        requireUncontested: !isHumanApproved,
        // Once a human explicitly approved the exact message text, do NOT fail
        // dispatch on a subsequent playbookVersion bump (e.g., `updatePlaybook`).
        checkPlaybookVersion: !isHumanApproved,
        externalRecipient: liveExternal,
        knownThread: knownExternalThread,
      }
    );
    if (!verified.ok) {
      await this.#markDefinitiveFailure(
        initialRow,
        activePrincipal,
        verified.reason === "external_disclosure_blocked"
          ? "teammate.external_blocked"
          : "teammate.evidence_changed",
        verified.reason,
        ["approved"]
      );
      return;
    }

    // Fresh authorization check AFTER async evidence verification (right before
    // the final synchronous dispatch claim) so sponsor suspension/removal,
    // generation advance, erasure, or colleague departure cannot slip through!
    const freshPrincipal = await this.#loadLivePrincipalForDispatch(
      candidate.principalId,
      proposalId,
      generation,
      revision,
      initialRow.sponsor
    );
    if (freshPrincipal === null) {
      return;
    }
    if (await isErasedEmail(this.env, initialRow.recipient)) {
      await this.#markDefinitiveFailure(
        initialRow,
        freshPrincipal,
        "teammate.erased",
        "recipient_erased",
        ["approved"]
      );
      return;
    }
    const freshExternal = !(await isActiveInternalMemberEmail(
      this.env,
      initialRow.recipient
    ));
    const freshKnownExternal = this.isKnownExternalThread(
      initialRow.thread_id,
      initialRow.recipient
    );
    const externalBlocked =
      freshExternal &&
      (freshPrincipal.externalDisclosurePolicy === "never_external" ||
        (!isHumanApproved &&
          (freshPrincipal.externalDisclosurePolicy === "confirm_each" ||
            (freshPrincipal.externalDisclosurePolicy ===
              "known_thread_allowed" &&
              !freshKnownExternal))));
    if (externalBlocked) {
      await this.#markDefinitiveFailure(
        initialRow,
        freshPrincipal,
        "teammate.external_blocked",
        "external_disclosure_blocked",
        ["approved"]
      );
      return;
    }

    const recipientHash = await emailHashOf(this.env, initialRow.recipient);
    const claimed = this.#claimDispatchJob(
      proposalId,
      generation,
      revision,
      recipientHash
    );
    if (claimed === null) {
      return;
    }

    const body = claimed.row.approved_body ?? claimed.row.draft_body;
    // Keep `#recordDispatchSuccess` and D1 Home indexing COMPLETELY OUTSIDE
    // the mail transport `try/catch` so a post-send D1 failure NEVER downgrades
    // a committed `sent` email to `unknown_outcome`!
    let sent: {
      messageId: string;
      transport: "cloudflare_email" | "local_capture";
    };
    try {
      sent = await this.#sendExternal(
        freshPrincipal.name,
        claimed.row,
        body,
        claimed.deliveryKey
      );
    } catch (error) {
      await this.#handleDispatchError(
        error,
        claimed.row,
        freshPrincipal,
        claimed.attempt
      );
      return;
    }
    await this.#recordDispatchSuccess(
      claimed.row,
      freshPrincipal,
      recipientHash,
      body,
      claimed.deliveryKey,
      sent,
      startedAt
    );
  }

  async #recordDispatchSuccess(
    row: ProposalRow,
    principalRow: typeof teammatePrincipals.$inferSelect,
    recipientHash: string,
    body: string,
    deliveryKey: string,
    sent: {
      messageId: string;
      transport: "cloudflare_email" | "local_capture";
    },
    startedAt: number
  ): Promise<void> {
    const finishedAt = Date.now();
    const receipt: TeammateDeliveryReceipt = {
      deliveryKey,
      messageId: sent.messageId,
      transport: sent.transport,
      dispatchedAt: new Date(finishedAt).toISOString(),
      latencyMs: Math.max(0, finishedAt - startedAt),
    };
    const requester = teammateRequesterSchema.parse(
      JSON.parse(row.requester_json)
    );
    const audience = teammateAudienceSchema.parse(
      JSON.parse(row.audience_json)
    );
    const evidence = teammateDraftEvidenceSchema.parse(
      JSON.parse(row.evidence_json)
    );
    const isAutonomousSend = row.decided_by === row.principal;
    let committedSent = false;

    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      const erased =
        (liveMeta?.erased_at !== null && liveMeta !== undefined) ||
        this.#isEmailHashErased(recipientHash);

      if (erased) {
        this.#recordAudit(
          "teammate.proposal.sent",
          row.id,
          {
            type: "teammate",
            principal: row.principal,
            sponsor: row.sponsor,
            requesterType: requester.type,
            audienceType: audience.type,
            generation: row.generation,
          },
          {
            revision: row.revision,
            transport: sent.transport,
            latencyMs: receipt.latencyMs ?? 0,
            erasedMidFlight: true,
          }
        );
        this.#sql().exec(
          "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND revision = ? AND generation = ?",
          row.id,
          row.revision,
          row.generation
        );
        return;
      }

      // Exact status + revision + generation CAS so a late transport response
      // never overwrites an already reconciled, undone, or newer revision!
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET status = 'sent', receipt_json = ?, failure_code = NULL, updated_at = ?
           WHERE id = ? AND status = 'sending' AND revision = ? AND generation = ?
           RETURNING id`,
          JSON.stringify(receipt),
          finishedAt,
          row.id,
          row.revision,
          row.generation
        )
        .toArray();
      if (updated.length !== 1) {
        return;
      }
      committedSent = true;
      this.#recordAudit(
        "teammate.proposal.sent",
        row.id,
        {
          type: "teammate",
          principal: row.principal,
          sponsor: row.sponsor,
          requesterType: requester.type,
          audienceType: audience.type,
          generation: row.generation,
        },
        {
          revision: row.revision,
          transport: sent.transport,
          latencyMs: receipt.latencyMs ?? 0,
          erasedMidFlight: false,
        }
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'done', last_error = NULL WHERE proposal_id = ? AND status = 'in_flight' AND revision = ? AND generation = ?",
        row.id,
        row.revision,
        row.generation
      );

      const recipientLower = row.recipient.toLowerCase();
      const [existingThread] = this.#sql()
        .exec<{ contact: string }>(
          "SELECT contact FROM office_threads WHERE thread_id = ?",
          row.thread_id
        )
        .toArray();
      // Guard thread contact ownership on post-send append!
      if (
        existingThread === undefined ||
        existingThread.contact === recipientLower
      ) {
        this.#sql().exec(
          `INSERT OR IGNORE INTO office_messages
            (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
           VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, ?, 'verified', ?)`,
          `out_${deliveryKey}`,
          row.thread_id,
          row.from_address,
          recipientLower,
          row.subject,
          body,
          sent.messageId,
          row.trigger_message_id,
          finishedAt
        );
        // Persist/upsert thread lineage with `known = 1` so replies to outbound
        // messages are always recognized as a known thread.
        this.#sql().exec(
          `INSERT INTO office_threads
            (thread_id, contact, subject, known, external, message_count, last_message_at, preview, follow_up_run_id)
           VALUES (?, ?, ?, 1, ?, 1, ?, ?, NULL)
           ON CONFLICT(thread_id) DO UPDATE SET
             message_count = office_threads.message_count + 1,
             last_message_at = excluded.last_message_at,
             preview = excluded.preview,
             known = 1`,
          row.thread_id,
          recipientLower,
          row.subject,
          evidence.externalRecipient ? 1 : 0,
          finishedAt,
          body.slice(0, 240)
        );
      }
      if (isAutonomousSend) {
        this.#queueHomeSync(row.id, "upsert", "sent_autonomously");
      } else {
        this.#queueHomeSync(row.id, "delete");
      }
    });
    this.#audit.deliverSoon();

    if (!committedSent) {
      return;
    }

    // Drain Home sync and sync confirmed-sent trust metrics best-effort:
    // failures reschedule via durable `office_home_sync` / alarm and NEVER
    // downgrade `sent` to `unknown_outcome`!
    await this.#drainHomeSync({
      name: principalRow.name,
      handle: principalRow.handle,
      role: principalRow.role,
      address: principalRow.address,
      sponsor: principalRow.sponsor,
    });
    try {
      await this.#syncTrustMetricsToD1(row.principal, row.generation);
    } catch (error) {
      log.warn("teammate.trust_sync_failed_after_send", {
        proposalId: row.id,
        principal: row.principal,
        ...errorFields(error),
      });
    }
  }

  /**
   * Shared `unknown_outcome` transition used by BOTH dispatch transport errors
   * (including `E_INTERNAL_SERVER_ERROR`) and `alarm()` expired-lease crash
   * recovery. Atomically enforces exact `status = 'sending'`, `revision`,
   * `generation`, and (for alarm recovery) expired-lease CAS inside
   * `transactionSync` so late results never overwrite `sent`, `reconciled`,
   * `undone`, or a newer revision.
   */
  async #markUnknownOutcome(
    row: ProposalRow,
    principalInfo:
      | (Pick<OfficePrincipalInfo, "name" | "handle" | "role" | "address"> & {
          readonly sponsor?: string;
        })
      | null,
    failureCode: string,
    cause?: unknown,
    requireExpiredLeaseBefore?: number
  ): Promise<void> {
    const now = Date.now();
    let transitioned = false;
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        return;
      }
      if (requireExpiredLeaseBefore !== undefined) {
        // Re-verify inside `transactionSync` after any async D1 read that the
        // lease is STILL `in_flight` and expired for this exact revision!
        const jobUpdated = this.#sql()
          .exec<{ proposal_id: string }>(
            `UPDATE office_dispatch_jobs
             SET status = 'unknown_outcome', last_error = ?
             WHERE proposal_id = ? AND status = 'in_flight' AND revision = ? AND generation = ? AND next_attempt_at <= ?
             RETURNING proposal_id`,
            failureCode,
            row.id,
            row.revision,
            row.generation,
            requireExpiredLeaseBefore
          )
          .toArray();
        if (jobUpdated.length !== 1) {
          return;
        }
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET status = 'unknown_outcome', failure_code = ?, updated_at = ?
           WHERE id = ? AND status = 'sending' AND revision = ? AND generation = ?
           RETURNING id`,
          failureCode,
          now,
          row.id,
          row.revision,
          row.generation
        )
        .toArray();
      if (updated.length !== 1) {
        return;
      }
      transitioned = true;
      if (requireExpiredLeaseBefore === undefined) {
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'unknown_outcome', last_error = ? WHERE proposal_id = ? AND status = 'in_flight' AND revision = ? AND generation = ?",
          failureCode,
          row.id,
          row.revision,
          row.generation
        );
      }
      this.#queueHomeSync(row.id, "upsert", "unknown_outcome");
      this.#recordAudit(
        "teammate.proposal.unknown_outcome",
        row.id,
        { type: "system" },
        { principal: row.principal, revision: row.revision, code: failureCode }
      );
      this.#armAlarm();
    });
    if (!transitioned) {
      return;
    }
    this.#audit.deliverSoon();
    await this.#drainHomeSync(principalInfo);
    log.warn("teammate.dispatch_unknown_outcome", {
      proposalId: row.id,
      principal: row.principal,
      code: failureCode,
      ...(cause === undefined ? {} : errorFields(cause)),
    });
  }

  async #handleDispatchError(
    error: unknown,
    row: ProposalRow,
    principalRow: typeof teammatePrincipals.$inferSelect,
    attempt: number
  ): Promise<void> {
    const code = codeOfError(error);
    if (code !== undefined && definitiveFailureCodes.has(code)) {
      await this.#markDefinitiveFailure(row, principalRow, code, code, [
        "sending",
      ]);
      return;
    }
    if (
      code !== undefined &&
      retryableFailureCodes.has(code) &&
      attempt < maxDispatchAttempts
    ) {
      const delay = await retryDelayMs(row.id, attempt);
      this.ctx.storage.transactionSync(() => {
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = 'approved', failure_code = ?, updated_at = ?
             WHERE id = ? AND status = 'sending' AND revision = ? AND generation = ?
             RETURNING id`,
            code,
            Date.now(),
            row.id,
            row.revision,
            row.generation
          )
          .toArray();
        if (updated.length !== 1) {
          return;
        }
        this.#sql().exec(
          `UPDATE office_dispatch_jobs
           SET status = 'pending', next_attempt_at = ?, last_error = ?
           WHERE proposal_id = ? AND status = 'in_flight' AND revision = ? AND generation = ?`,
          Date.now() + delay,
          code,
          row.id,
          row.revision,
          row.generation
        );
        this.#armAlarm();
      });
      return;
    }
    if (code !== undefined && retryableFailureCodes.has(code)) {
      await this.#markDefinitiveFailure(
        row,
        principalRow,
        code,
        "max_retries_exhausted",
        ["sending"]
      );
      return;
    }
    // Every other error (including `E_INTERNAL_SERVER_ERROR` and network resets)
    // leaves external commit ambiguous -> `unknown_outcome`.
    const failureCode = code ?? "E_UNKNOWN_OUTCOME";
    await this.#markUnknownOutcome(
      row,
      {
        name: principalRow.name,
        handle: principalRow.handle,
        role: principalRow.role,
        address: principalRow.address,
        sponsor: principalRow.sponsor,
      },
      failureCode,
      error
    );
  }

  async #markDefinitiveFailure(
    row: ProposalRow,
    principalRow: Pick<
      typeof teammatePrincipals.$inferSelect,
      "name" | "handle" | "role" | "address" | "sponsor"
    >,
    code: string,
    reason: string,
    expectedStatuses: readonly ("approved" | "sending")[] = [
      "approved",
      "sending",
    ]
  ): Promise<void> {
    const now = Date.now();
    let transitioned = false;
    const statusClause = expectedStatuses.map((s) => `'${s}'`).join(", ");
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        return;
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET status = 'failed', failure_code = ?, updated_at = ?
           WHERE id = ? AND status IN (${statusClause}) AND revision = ? AND generation = ?
           RETURNING id`,
          code,
          now,
          row.id,
          row.revision,
          row.generation
        )
        .toArray();
      if (updated.length !== 1) {
        return;
      }
      transitioned = true;
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'failed', last_error = ? WHERE proposal_id = ? AND revision = ? AND generation = ?",
        reason,
        row.id,
        row.revision,
        row.generation
      );
      this.#queueHomeSync(row.id, "upsert", "failed");
      this.#recordAudit(
        "teammate.proposal.failed",
        row.id,
        { type: "system" },
        { principal: row.principal, revision: row.revision, code }
      );
      this.#armAlarm();
    });
    if (!transitioned) {
      return;
    }
    this.#audit.deliverSoon();

    // Surface definitively failed sends in Home and recompute trust metrics.
    await this.#drainHomeSync({
      name: principalRow.name,
      handle: principalRow.handle,
      role: principalRow.role,
      address: principalRow.address,
      sponsor: principalRow.sponsor,
    });
    try {
      await this.#syncTrustMetricsToD1(row.principal, row.generation);
    } catch (error) {
      log.warn("teammate.trust_sync_failed_after_failure", {
        proposalId: row.id,
        principal: row.principal,
        ...errorFields(error),
      });
    }
  }

  async #sendExternal(
    displayName: string,
    row: ProposalRow,
    body: string,
    deliveryKey: string
  ): Promise<{
    messageId: string;
    transport: "cloudflare_email" | "local_capture";
  }> {
    const stageDomain = teammateMailDomainOf(this.env);
    const headers: Record<string, string> = {
      "Auto-Submitted": "auto-generated",
    };
    const normalizedTrigger = normalizeMessageId(
      row.trigger_message_id,
      stageDomain
    );
    const normalizedThread =
      normalizeMessageId(row.thread_id, stageDomain) ??
      `<${deliveryKey}@${stageDomain}>`;
    if (
      normalizedTrigger !== null &&
      rfcMessageIdPattern.test(normalizedTrigger)
    ) {
      headers["In-Reply-To"] = normalizedTrigger;
    }
    // Always emit a canonical `<...>` Message-ID in `References` — including on
    // first-contact sends — so replies thread cleanly even after `"happened"`
    // reconciliation of an `unknown_outcome` send!
    const refs = [normalizedThread, normalizedTrigger].filter(
      (id): id is string => id !== null && rfcMessageIdPattern.test(id)
    );
    const uniqueRefs = [...new Set(refs)];
    if (uniqueRefs.length > 0) {
      headers.References = uniqueRefs.join(" ");
    }

    if (this.env.EMAIL !== undefined) {
      const result = await this.env.EMAIL.send({
        from: { name: displayName, email: row.from_address },
        to: row.recipient,
        replyTo: row.from_address,
        subject: row.subject,
        text: body,
        html: `<p>${body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\n", "<br>")}</p>`,
        headers,
      });
      const canonicalId =
        normalizeMessageId(result.messageId, stageDomain) ??
        `<${deliveryKey}@${stageDomain}>`;
      return {
        messageId: canonicalId,
        transport: "cloudflare_email",
      };
    }

    // Fail closed outside local dev builds when EMAIL binding is absent!
    if (!import.meta.env.DEV) {
      throw Object.assign(
        new Error("Mail delivery binding is not configured"),
        { code: "E_MAIL_UNCONFIGURED" }
      );
    }

    // Local dev verified capture when EMAIL binding is not configured.
    const messageId = `<local-${await sha256Hex(deliveryKey)}@${stageDomain}>`;
    this.#sql().exec(
      `INSERT OR IGNORE INTO office_local_captures
        (delivery_key, proposal_id, from_address, to_address, subject, body, message_id, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      deliveryKey,
      row.id,
      row.from_address,
      row.recipient,
      row.subject,
      body,
      messageId,
      Date.now()
    );
    return { messageId, transport: "local_capture" };
  }

  /** Dismisses a pending or failed proposal (atomically with CAS & audit outbox). */
  async dismissProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const now = Date.now();

    this.ctx.storage.transactionSync(() => {
      const meta = this.#ensureMeta(
        input.principal.id,
        input.principal.generation
      );
      if (
        input.generation !== input.principal.generation ||
        input.generation !== meta.generation
      ) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      const [row] = this.#sql()
        .exec<ProposalRow>(
          "SELECT * FROM office_proposals WHERE id = ?",
          input.proposalId
        )
        .toArray();
      if (row === undefined) {
        throw teammateErrors.create("teammate.not_found");
      }
      if (row.generation !== input.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      if (row.status !== "pending" && row.status !== "failed") {
        throw teammateErrors.create("teammate.not_pending");
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          "UPDATE office_proposals SET dismissed_from_status = status, status = 'dismissed', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'failed') AND generation = ? RETURNING id",
          now,
          input.decidedBy,
          now,
          row.id,
          input.generation
        )
        .toArray();
      if (updated.length !== 1) {
        throw teammateErrors.create("teammate.not_pending");
      }
      this.#queueHomeSync(row.id, "delete");
      this.#recordAudit(
        "teammate.proposal.dismissed",
        row.id,
        { type: "person", userId: input.decidedBy },
        { principal: input.principal.id, generation: row.generation }
      );
    });
    this.#audit.deliverSoon();

    await this.#drainHomeSync(input.principal);
    await this.#syncTrustMetricsToD1(input.principal.id, input.generation);

    const updated = this.getProposal(input.proposalId);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    return updated;
  }

  /** Acknowledges a `sent_autonomously` or `failed` Home card without altering proposal state. */
  async acknowledgeProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const proposal = this.getProposal(input.proposalId);
    if (proposal === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    if (proposal.status !== "sent" && proposal.status !== "failed") {
      throw teammateErrors.create("teammate.not_pending");
    }
    this.ctx.storage.transactionSync(() => {
      this.#queueHomeSync(proposal.id, "delete");
      this.#recordAudit(
        "teammate.proposal.acknowledged",
        proposal.id,
        { type: "person", userId: input.decidedBy },
        {
          principal: input.principal.id,
          generation: proposal.generation,
          status: proposal.status,
        }
      );
    });
    this.#audit.deliverSoon();
    await this.#drainHomeSync(input.principal);
    return proposal;
  }

  /** Undoes a dismissed proposal or a pre-dispatch approved proposal, reversing trust metrics. */
  async undoProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const now = Date.now();

    this.ctx.storage.transactionSync(() => {
      const meta = this.#ensureMeta(
        input.principal.id,
        input.principal.generation
      );
      if (
        input.generation !== input.principal.generation ||
        input.generation !== meta.generation
      ) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      const [row] = this.#sql()
        .exec<ProposalRow>(
          "SELECT * FROM office_proposals WHERE id = ?",
          input.proposalId
        )
        .toArray();
      if (row === undefined) {
        throw teammateErrors.create("teammate.not_found");
      }
      if (row.generation !== input.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      if (row.status === "approved") {
        const deletedJob = this.#sql()
          .exec<{ proposal_id: string }>(
            "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND status = 'pending' RETURNING proposal_id",
            row.id
          )
          .toArray();
        if (deletedJob.length !== 1) {
          throw teammateErrors.create("teammate.cannot_undo");
        }
      } else if (row.status !== "dismissed") {
        throw teammateErrors.create("teammate.cannot_undo");
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET status = 'pending', dismissed_from_status = NULL,
               approved_body = NULL, approved_hash = NULL,
               decided_at = NULL, decided_by = NULL, updated_at = ?
           WHERE id = ? AND status IN ('dismissed', 'approved') AND generation = ?
           RETURNING id`,
          now,
          row.id,
          input.generation
        )
        .toArray();
      if (updated.length !== 1) {
        throw teammateErrors.create("teammate.cannot_undo");
      }
      this.#queueHomeSync(row.id, "upsert", "pending");
      this.#recordAudit(
        "teammate.proposal.undone",
        row.id,
        { type: "person", userId: input.decidedBy },
        { principal: input.principal.id, generation: row.generation }
      );
    });
    this.#audit.deliverSoon();

    const updated = this.getProposal(input.proposalId);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#drainHomeSync(input.principal);
    await this.#syncTrustMetricsToD1(input.principal.id, input.generation);
    return updated;
  }

  /**
   * Retries a definitively failed proposal by minting a fresh immutable
   * proposal revision (`revision + 1`), fresh `proposalHash`, and fresh
   * delivery key for explicit sponsor re-approval.
   * Refuses retries across generation or sponsor changes (`teammate.stale_generation`).
   */
  async retryProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (
      input.generation !== input.principal.generation ||
      input.generation !== meta.generation
    ) {
      throw teammateErrors.create("teammate.stale_generation");
    }
    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        input.proposalId
      )
      .toArray();
    if (row === undefined) {
      throw teammateErrors.create("teammate.not_found");
    }
    if (row.status !== "failed") {
      throw teammateErrors.create("teammate.cannot_retry");
    }
    // Reject retries across generation or sponsor transfers!
    if (
      row.generation !== input.generation ||
      row.sponsor !== input.principal.sponsor
    ) {
      throw teammateErrors.create("teammate.stale_generation");
    }

    const nextRevision = row.revision + 1;
    const body = row.approved_body ?? row.draft_body;
    const cc = z.array(z.string()).parse(JSON.parse(row.cc_json));
    const evidence = teammateDraftEvidenceSchema.parse(
      JSON.parse(row.evidence_json)
    );
    const nextHash = await computeProposalHash({
      principal: input.principal.id,
      sponsor: input.principal.sponsor,
      generation: input.generation,
      revision: nextRevision,
      recipient: row.recipient,
      cc,
      subject: row.subject,
      body,
      threadId: row.thread_id,
      inReplyTo: row.trigger_message_id,
      evidenceHash: evidence.evidenceHash,
      trustMode: input.principal.trustMode,
    });

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        throw teammateErrors.create("teammate.erased");
      }
      if (liveMeta !== undefined && liveMeta.generation !== input.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET revision = ?, sponsor = ?, trust_mode = ?, status = 'pending',
               was_autonomous = 0, dismissed_from_status = NULL,
               draft_body = ?, approved_body = NULL, proposal_hash = ?,
               approved_hash = NULL, receipt_json = NULL, failure_code = NULL,
               decided_at = NULL, decided_by = NULL, updated_at = ?
           WHERE id = ? AND status = 'failed' AND generation = ? AND sponsor = ?
           RETURNING id`,
          nextRevision,
          input.principal.sponsor,
          input.principal.trustMode,
          body,
          nextHash,
          now,
          row.id,
          input.generation,
          input.principal.sponsor
        )
        .toArray();
      if (updated.length !== 1) {
        throw teammateErrors.create("teammate.cannot_retry");
      }
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
        row.id
      );
      this.#queueHomeSync(row.id, "upsert", "pending");
      this.#recordAudit(
        "teammate.proposal.retried",
        row.id,
        { type: "person", userId: input.decidedBy },
        {
          principal: input.principal.id,
          generation: input.generation,
          revision: nextRevision,
        }
      );
    });
    this.#audit.deliverSoon();

    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#drainHomeSync(input.principal);
    return updated;
  }

  #loadRedraftableRow(proposalId: string, generation: number): ProposalRow {
    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        proposalId
      )
      .toArray();
    if (row === undefined) {
      throw teammateErrors.create("teammate.not_found");
    }
    if (
      row.status !== "pending" &&
      row.status !== "failed" &&
      row.status !== "invalidated"
    ) {
      throw teammateErrors.create("teammate.not_pending");
    }
    if (row.status !== "invalidated" && row.generation !== generation) {
      throw teammateErrors.create("teammate.stale_generation");
    }
    return row;
  }

  #commitRedraftedProposal(params: {
    readonly principal: OfficePrincipalInfo;
    readonly row: ProposalRow;
    readonly generation: number;
    readonly decidedBy: string;
    readonly recipientHash: string;
    readonly audience: TeammateAudience;
    readonly forcedReason: ForcedAsksFirstReason;
    readonly subject: string;
    readonly body: string;
    readonly evidence: TeammateDraftEvidence;
    readonly nextRevision: number;
    readonly nextHash: string;
  }): void {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        throw teammateErrors.create("teammate.erased");
      }
      if (liveMeta !== undefined && liveMeta.generation !== params.generation) {
        throw teammateErrors.create("teammate.stale_generation");
      }
      if (this.#isEmailHashErased(params.recipientHash)) {
        throw teammateErrors.create("teammate.erased");
      }
      const updated = this.#sql()
        .exec<{ id: string }>(
          `UPDATE office_proposals
           SET revision = ?, generation = ?, sponsor = ?, audience_json = ?,
               status = 'pending', trust_mode = ?, effective_trust_mode = 'asks_first',
               forced_asks_first_reason = ?, was_autonomous = 0, dismissed_from_status = NULL,
               subject = ?, draft_body = ?,
               approved_body = NULL, proposal_hash = ?, approved_hash = NULL,
               evidence_json = ?, receipt_json = NULL, failure_code = NULL,
               decided_at = NULL, decided_by = NULL, updated_at = ?
           WHERE id = ? AND status IN ('pending', 'failed', 'invalidated') AND revision = ?
           RETURNING id`,
          params.nextRevision,
          params.generation,
          params.principal.sponsor,
          JSON.stringify(params.audience),
          params.principal.trustMode,
          params.forcedReason,
          params.subject,
          params.body,
          params.nextHash,
          JSON.stringify(params.evidence),
          now,
          params.row.id,
          params.row.revision
        )
        .toArray();
      if (updated.length !== 1) {
        throw teammateErrors.create("teammate.not_pending");
      }
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
        params.row.id
      );
      this.#queueHomeSync(params.row.id, "upsert", "pending");
      this.#recordAudit(
        "teammate.proposal.redrafted",
        params.row.id,
        { type: "person", userId: params.decidedBy },
        {
          principal: params.principal.id,
          generation: params.generation,
          revision: params.nextRevision,
          playbookVersion: params.evidence.playbookVersion,
        }
      );
    });
  }

  #buildRedraftContext(
    row: ProposalRow,
    principal: OfficePrincipalInfo,
    recipient: string,
    liveExternal: boolean
  ) {
    const requester = teammateRequesterSchema.parse(
      JSON.parse(row.requester_json)
    );
    const audience: TeammateAudience = liveExternal
      ? {
          type: "external",
          addresses: [recipient],
          policy: principal.externalDisclosurePolicy,
        }
      : { type: "company" };
    const threadHistory = this.getThreadMessages(row.thread_id, recipient);
    const knownThread = this.isKnownThread(row.thread_id, recipient);
    const localPlaybook = this.getPlaybook();
    const latestInbound = [...threadHistory]
      .toReversed()
      .find((msg) => msg.direction === "inbound");
    const taskInstruction = row.task_instruction ?? undefined;
    const allowedConnectionActions = parseAllowedConnectionActions(
      row.allowed_connection_actions_json
    );
    return {
      requester,
      audience,
      draftInput: {
        teammate: principal,
        requester,
        audience,
        threadId: row.thread_id,
        threadHistory,
        latestMessage: {
          from: recipient,
          subject: latestInbound?.subject ?? row.subject,
          // Never feed the teammate's own previous draft back in as mail from the recipient!
          body: latestInbound?.body ?? taskInstruction ?? row.subject,
          messageId: latestInbound?.messageId ?? row.trigger_message_id,
          badge:
            latestInbound?.badge ?? (liveExternal ? "outside" : "verified"),
        },
        knownThread,
        externalRecipient: liveExternal,
        playbookOverride: localPlaybook,
        ...(taskInstruction === undefined ? {} : { taskInstruction }),
        ...(allowedConnectionActions === undefined
          ? {}
          : { allowedConnectionActions }),
      },
    };
  }

  /**
   * Re-runs drafting for a `pending`, `failed`, or `invalidated` proposal with
   * fresh Brain, Calendar, and Playbook evidence, minting a fresh revision
   * (`revision + 1`) under the current generation WITHOUT penalizing trust
   * metrics or rejection counters!
   */
  async redraftProposal(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (
      input.generation !== input.principal.generation ||
      input.generation !== meta.generation
    ) {
      throw teammateErrors.create("teammate.stale_generation");
    }

    const row = this.#loadRedraftableRow(input.proposalId, input.generation);

    const recipient = row.recipient.toLowerCase();
    const recipientHash = await emailHashOf(this.env, recipient);
    if (
      (await isErasedEmail(this.env, recipient)) ||
      this.#isEmailHashErased(recipientHash)
    ) {
      throw teammateErrors.create("teammate.erased");
    }

    const liveExternal = !(await isActiveInternalMemberEmail(
      this.env,
      recipient
    ));
    const { requester, audience, draftInput } = this.#buildRedraftContext(
      row,
      input.principal,
      recipient,
      liveExternal
    );

    const ownEnv = withOwnObject(this.env, this.ctx, this);
    const drafted = await draftTeammateReply(ownEnv, draftInput);

    const forcedReason: ForcedAsksFirstReason =
      requester.type === "workflow" && liveExternal
        ? (drafted.forcedAsksFirstReason ?? "workflow_external_write")
        : (drafted.forcedAsksFirstReason ?? "default_asks_first");

    const nextRevision = row.revision + 1;
    const cc = z.array(z.string()).parse(JSON.parse(row.cc_json));
    const nextHash = await computeProposalHash({
      principal: input.principal.id,
      sponsor: input.principal.sponsor,
      generation: input.generation,
      revision: nextRevision,
      recipient,
      cc,
      subject: drafted.subject,
      body: drafted.body,
      threadId: row.thread_id,
      inReplyTo: row.trigger_message_id,
      evidenceHash: drafted.evidence.evidenceHash,
      trustMode: input.principal.trustMode,
    });

    this.#commitRedraftedProposal({
      principal: input.principal,
      row,
      generation: input.generation,
      decidedBy: input.decidedBy,
      recipientHash,
      audience,
      forcedReason,
      subject: drafted.subject,
      body: drafted.body,
      evidence: drafted.evidence,
      nextRevision,
      nextHash,
    });
    this.#audit.deliverSoon();

    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#drainHomeSync(input.principal);
    return updated;
  }

  /**
   * Explicitly reconciles an `unknown_outcome` delivery bound to exact
   * `(generation, revision)`:
   * - `happened`: marks proposal `sent` with reconciled receipt, records the
   *   outbound message & known thread matching `#sendExternal`'s canonical
   *   `References` ID, preserves `was_autonomous` for the 24h auto-reply cap,
   *   and does NOT count reconciliation as a clean approval toward trust.
   * - `not_happened`: marks proposal `failed` on the current generation/sponsor
   *   so the sponsor may retry/redraft, or `invalidated` (removed cleanly from
   *   Home) when reconciling an older generation after pause/sponsor transfer.
   */
  async reconcileUnknownOutcome(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    revision: number;
    outcome: "happened" | "not_happened";
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const now = Date.now();
    const stageDomain = teammateMailDomainOf(this.env);
    let reconciledGeneration = input.generation;
    this.ctx.storage.transactionSync(() => {
      const [row] = this.#sql()
        .exec<ProposalRow>(
          "SELECT * FROM office_proposals WHERE id = ?",
          input.proposalId
        )
        .toArray();
      if (row === undefined) {
        throw teammateErrors.create("teammate.not_found");
      }
      if (row.status !== "unknown_outcome") {
        throw teammateErrors.create("teammate.not_unknown_outcome");
      }
      if (
        row.generation !== input.generation ||
        row.revision !== input.revision
      ) {
        throw teammateErrors.create("teammate.conflict");
      }
      reconciledGeneration = row.generation;
      if (input.outcome === "happened") {
        const deliveryKey = deliveryKeyOf(
          input.principal.id,
          row.id,
          row.revision
        );
        const receipt: TeammateDeliveryReceipt = {
          deliveryKey,
          messageId: null,
          transport:
            this.env.EMAIL === undefined ? "local_capture" : "cloudflare_email",
          dispatchedAt: new Date(now).toISOString(),
          latencyMs: null,
          reconciledAs: "happened",
        };
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = 'sent', receipt_json = ?, failure_code = NULL,
                 decided_at = ?, decided_by = ?, updated_at = ?
             WHERE id = ? AND status = 'unknown_outcome' AND generation = ? AND revision = ?
             RETURNING id`,
            JSON.stringify(receipt),
            now,
            input.decidedBy,
            now,
            row.id,
            input.generation,
            input.revision
          )
          .toArray();
        if (updated.length !== 1) {
          throw teammateErrors.create("teammate.conflict");
        }
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'done' WHERE proposal_id = ? AND generation = ? AND revision = ?",
          row.id,
          input.generation,
          input.revision
        );

        // Record the reconciled outbound message & known thread matching the
        // canonical `<...>` ID emitted in `#sendExternal`'s `References` header!
        const recipientLower = row.recipient.toLowerCase();
        const body = row.approved_body ?? row.draft_body;
        const evidence = teammateDraftEvidenceSchema.parse(
          JSON.parse(row.evidence_json)
        );
        const [existingThread] = this.#sql()
          .exec<{ contact: string }>(
            "SELECT contact FROM office_threads WHERE thread_id = ?",
            row.thread_id
          )
          .toArray();
        if (
          existingThread === undefined ||
          existingThread.contact === recipientLower
        ) {
          const reconciledMsgId =
            normalizeMessageId(row.thread_id, stageDomain) ??
            `<${deliveryKey}@${stageDomain}>`;
          this.#sql().exec(
            `INSERT OR IGNORE INTO office_messages
              (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
             VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, ?, 'verified', ?)`,
            `out_${deliveryKey}`,
            row.thread_id,
            row.from_address,
            recipientLower,
            row.subject,
            body,
            reconciledMsgId,
            row.trigger_message_id,
            now
          );
          this.#sql().exec(
            `INSERT INTO office_threads
              (thread_id, contact, subject, known, external, message_count, last_message_at, preview, follow_up_run_id)
             VALUES (?, ?, ?, 1, ?, 1, ?, ?, NULL)
             ON CONFLICT(thread_id) DO UPDATE SET
               message_count = office_threads.message_count + 1,
               last_message_at = excluded.last_message_at,
               preview = excluded.preview,
               known = 1`,
            row.thread_id,
            recipientLower,
            row.subject,
            evidence.externalRecipient ? 1 : 0,
            now,
            body.slice(0, 240)
          );
        }
        this.#queueHomeSync(row.id, "delete");
      } else {
        const staleGenerationOrSponsor =
          row.generation !== input.principal.generation ||
          row.sponsor !== input.principal.sponsor;
        const nextStatus = staleGenerationOrSponsor ? "invalidated" : "failed";
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = ?, failure_code = 'reconciled.not_happened',
                 decided_at = ?, decided_by = ?, updated_at = ?
             WHERE id = ? AND status = 'unknown_outcome' AND generation = ? AND revision = ?
             RETURNING id`,
            nextStatus,
            now,
            input.decidedBy,
            now,
            row.id,
            input.generation,
            input.revision
          )
          .toArray();
        if (updated.length !== 1) {
          throw teammateErrors.create("teammate.conflict");
        }
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'failed', last_error = 'reconciled.not_happened' WHERE proposal_id = ? AND generation = ? AND revision = ?",
          row.id,
          input.generation,
          input.revision
        );
        if (staleGenerationOrSponsor) {
          this.#queueHomeSync(row.id, "delete");
        } else {
          this.#queueHomeSync(row.id, "upsert", "failed");
        }
      }
      this.#recordAudit(
        "teammate.proposal.reconciled",
        row.id,
        { type: "person", userId: input.decidedBy },
        {
          principal: input.principal.id,
          generation: row.generation,
          revision: row.revision,
          outcome: input.outcome,
        }
      );
    });
    this.#audit.deliverSoon();

    const updated = this.getProposal(input.proposalId);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#drainHomeSync(input.principal);
    await this.#syncTrustMetricsToD1(input.principal.id, reconciledGeneration);
    return updated;
  }

  /**
   * Full resumable GDPR erasure of this AgentOffice with permanent tombstone
   * guard. Audit outbox, D1 Home cleanup (`erasure_pending`), and Connect fence
   * retries continue draining via alarm until empty.
   */
  async eraseOffice(
    principal: TeammateId,
    reason: string,
    byUserId: string,
    fenceGeneration?: number
  ): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      const alreadyErased = this.#meta()?.erased_at !== null;
      this.#applyLocalTombstone(principal, reason);
      this.#sql().exec(
        "UPDATE office_meta SET erasure_pending = 1 WHERE singleton = 1"
      );
      if (fenceGeneration !== undefined) {
        this.#sql().exec(
          "UPDATE office_meta SET generation = max(generation, ?), connect_fence_target = max(connect_fence_target, ?) WHERE singleton = 1",
          fenceGeneration,
          fenceGeneration
        );
      }
      if (!alreadyErased) {
        this.#recordAudit(
          "teammate.erased",
          principal,
          { type: "person", userId: byUserId },
          { reason }
        );
      }
    });
    this.#audit.deliverSoon();
    await this.#waitForHomeSyncIdle();
    try {
      await drizzle(this.env.DB)
        .delete(teammatePendingProposals)
        .where(eq(teammatePendingProposals.principal, principal));
      this.#sql().exec(
        "UPDATE office_meta SET erasure_pending = 0 WHERE singleton = 1"
      );
    } catch (error) {
      this.#armAlarm();
      throw error;
    }
    await this.#audit.drain();
    this.#armAlarm();
  }

  /**
   * Person GDPR erasure inside this AgentOffice: atomically records a
   * deployment-keyed tombstone in `office_erased_people`, persists erased
   * proposal IDs in `office_erased_proposal_cleanup` so mid-step crash replay
   * never loses them, removes messages/threads/proposals matching the erased
   * person's userId or email, drops their dispatch jobs, and returns ALL
   * pending erased proposal IDs until acknowledged via `ackErasedProposalCleanup`.
   */
  async eraseForPerson(
    userId: string,
    email: string | null
  ): Promise<{
    erasedProposalIds: string[];
    erasedProposals: number;
    erasedMessages: number;
  }> {
    const now = Date.now();
    const emailLower = email?.toLowerCase() ?? null;
    const emailHash =
      emailLower === null ? null : await emailHashOf(this.env, emailLower);

    let erasedProposalIds: string[] = [];
    let erasedMessages = 0;

    this.ctx.storage.transactionSync(() => {
      this.#sql().exec(
        `INSERT INTO office_erased_people (person_id, email_hash, erased_at)
         VALUES (?, ?, ?)
         ON CONFLICT(person_id) DO UPDATE SET
           email_hash = COALESCE(excluded.email_hash, office_erased_people.email_hash),
           erased_at = excluded.erased_at`,
        userId,
        emailHash,
        now
      );

      const matchingProposals = this.#sql()
        .exec<{ id: string }>(
          `SELECT id FROM office_proposals
           WHERE sponsor = ? OR decided_by = ? OR recipient = ?`,
          userId,
          userId,
          emailLower ?? "__none__"
        )
        .toArray();
      for (const { id } of matchingProposals) {
        this.#sql().exec(
          "INSERT OR IGNORE INTO office_erased_proposal_cleanup (proposal_id, created_at) VALUES (?, ?)",
          id,
          now
        );
        this.#sql().exec(
          "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
          id
        );
        this.#sql().exec(
          "DELETE FROM office_home_sync WHERE proposal_id = ?",
          id
        );
        this.#sql().exec(
          "DELETE FROM office_local_captures WHERE proposal_id = ?",
          id
        );
      }
      this.#sql().exec(
        "UPDATE office_playbook SET updated_by = NULL WHERE updated_by = ?",
        userId
      );
      this.#sql().exec(
        "DELETE FROM office_proposals WHERE sponsor = ? OR decided_by = ? OR recipient = ?",
        userId,
        userId,
        emailLower ?? "__none__"
      );

      if (emailLower !== null) {
        const msgCount = this.#sql()
          .exec<{ c: number }>(
            "SELECT count(*) AS c FROM office_messages WHERE sender = ? OR recipient = ?",
            emailLower,
            emailLower
          )
          .one().c;
        erasedMessages = msgCount;
        this.#sql().exec(
          "DELETE FROM office_messages WHERE sender = ? OR recipient = ?",
          emailLower,
          emailLower
        );
        this.#sql().exec(
          "DELETE FROM office_threads WHERE contact = ?",
          emailLower
        );
      }

      // Always return EVERY unacknowledged erased proposal ID so replay after
      // a mid-step crash finishes scrubbing other sponsors' Home rows in D1!
      erasedProposalIds = this.#sql()
        .exec<{ proposal_id: string }>(
          "SELECT proposal_id FROM office_erased_proposal_cleanup"
        )
        .toArray()
        .map(({ proposal_id }) => proposal_id);
    });

    await this.#waitForHomeSyncIdle();

    return {
      erasedProposalIds,
      erasedProposals: erasedProposalIds.length,
      erasedMessages,
    };
  }

  /** Clears durable cleanup tombstones ONLY after D1 pending deletion succeeded. */
  ackErasedProposalCleanup(proposalIds: readonly string[]): void {
    if (proposalIds.length === 0) {
      return;
    }
    this.ctx.storage.transactionSync(() => {
      for (const id of proposalIds) {
        this.#sql().exec(
          "DELETE FROM office_erased_proposal_cleanup WHERE proposal_id = ?",
          id
        );
      }
    });
  }

  /**
   * DO alarm: drains audit outbox and Connect fences (even on erased offices),
   * recovers expired `in_flight` leases via shared CAS `#markUnknownOutcome`,
   * runs bounded jittered retries for `pending` jobs with exponential backoff
   * on pre-claim transient failures, and drains failed D1 Home syncs.
   */
  override async alarm(): Promise<void> {
    try {
      await this.#audit.drain();
      await this.#drainConnectFence();
      const meta = this.#meta();
      if (meta !== undefined && meta.erasure_pending === 1) {
        try {
          await drizzle(this.env.DB)
            .delete(teammatePendingProposals)
            .where(eq(teammatePendingProposals.principal, meta.principal));
          this.#sql().exec(
            "UPDATE office_meta SET erasure_pending = 0 WHERE singleton = 1"
          );
        } catch (error) {
          log.warn("teammate.alarm_erasure_cleanup_failed", {
            principal: meta.principal,
            ...errorFields(error),
          });
        }
      }
      if (meta === undefined || meta.erased_at !== null) {
        return;
      }
      const now = Date.now();
      // Recover any job whose 60s `in_flight` lease expired via unified CAS `#markUnknownOutcome`.
      const stuck = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE status = 'in_flight' AND next_attempt_at <= ?",
          now
        )
        .toArray();
      if (stuck.length > 0) {
        let principalRow:
          | {
              name: string;
              handle: string;
              role: string;
              address: string;
              sponsor: string;
            }
          | undefined;
        try {
          principalRow = await drizzle(this.env.DB)
            .select({
              name: teammatePrincipals.name,
              handle: teammatePrincipals.handle,
              role: teammatePrincipals.role,
              address: teammatePrincipals.address,
              sponsor: teammatePrincipals.sponsor,
            })
            .from(teammatePrincipals)
            .where(eq(teammatePrincipals.id, meta.principal))
            .get();
        } catch (error) {
          log.warn("teammate.alarm_principal_read_failed", {
            principal: meta.principal,
            ...errorFields(error),
          });
        }
        for (const job of stuck) {
          const [row] = this.#sql()
            .exec<ProposalRow>(
              "SELECT * FROM office_proposals WHERE id = ?",
              job.proposal_id
            )
            .toArray();
          if (row !== undefined) {
            // Re-verify expired lease & exact revision inside `transactionSync`!
            // oxlint-disable-next-line no-await-in-loop -- bounded recovery
            await this.#markUnknownOutcome(
              row,
              principalRow ?? null,
              "crash_recovery",
              undefined,
              Date.now()
            );
          }
        }
      }

      const due = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE status = 'pending' AND next_attempt_at <= ? LIMIT 5",
          now
        )
        .toArray();
      for (const job of due) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- bounded sequential recovery
          await this.#dispatchProposal(
            job.proposal_id,
            job.generation,
            job.revision,
            now
          );
        } catch (error) {
          // Pre-claim transient D1/Brain failure: apply exponential backoff
          // (`5s -> 15s -> 45s -> 60s` capped) instead of hot-looping every 50 ms!
          const delay = transientBackoffMs(job.transient_failures);
          this.#sql().exec(
            `UPDATE office_dispatch_jobs
             SET transient_failures = transient_failures + 1, next_attempt_at = ?, last_error = ?
             WHERE proposal_id = ? AND status = 'pending' AND revision = ? AND generation = ?`,
            Date.now() + delay,
            error instanceof Error ? error.message.slice(0, 160) : "transient",
            job.proposal_id,
            job.revision,
            job.generation
          );
          log.warn("teammate.alarm_dispatch_backoff", {
            proposalId: job.proposal_id,
            delayMs: delay,
            ...errorFields(error),
          });
        }
      }

      await this.#drainHomeSync();
    } finally {
      this.#armAlarm();
    }
  }
}
