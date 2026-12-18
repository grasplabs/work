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
import { and, eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import migrations from "../db/agent-office/migrations/migrations.js";
import {
  teammateErasures,
  teammatePendingProposals,
  teammatePrincipals,
} from "../db/core/schema.ts";
import { migrateOnWake } from "../db/migrate.ts";
import { CoreObject, withOwnObject } from "../durable-objects.ts";
import { ObjectOutbox } from "../object-outbox.ts";
import { draftTeammateReply, verifyEvidenceBeforeSend } from "./draft.ts";
import { teammateMailDomainOf } from "./inbound-mail.ts";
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
  next_attempt_at: number;
  status: string;
  last_error: string | null;
}

interface MetaRow extends Record<string, SqlStorageValue> {
  principal: string;
  generation: number;
  erased_at: number | null;
  erased_reason: string | null;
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
}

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

/**
 * Hardened `AgentOffice` Durable Object — one per autonomous Teammate (`tm_*`).
 */
export class AgentOffice extends CoreObject {
  readonly #audit: ObjectOutbox;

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
        "SELECT principal, generation, erased_at, erased_reason FROM office_meta WHERE singleton = 1"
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
      "INSERT INTO office_meta (singleton, principal, generation, erased_at, erased_reason) VALUES (1, ?, ?, NULL, NULL)",
      principal,
      generation
    );
    return { principal, generation, erased_at: null, erased_reason: null };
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

  /**
   * Arms the DO alarm for the soonest duty: audit outbox delivery (even after
   * office erasure, so audit logs never drop!) and pending/in-flight dispatch
   * recovery jobs (only while the office is not erased).
   */
  #armAlarm(): void {
    const meta = this.#meta();
    const auditDue = this.#audit.nextWake();
    let jobDue: number | null = null;
    if (meta === undefined || meta.erased_at === null) {
      const [nextJob] = this.#sql()
        .exec<{ next_attempt_at: number }>(
          "SELECT min(next_attempt_at) AS next_attempt_at FROM office_dispatch_jobs WHERE status IN ('pending', 'in_flight')"
        )
        .toArray();
      jobDue = nextJob?.next_attempt_at ?? null;
    }
    const due = Math.min(auditDue ?? Infinity, jobDue ?? Infinity);
    if (Number.isFinite(due)) {
      this.ctx.waitUntil(
        this.ctx.storage.setAlarm(Math.max(Date.now() + 50, due))
      );
    }
  }

  /**
   * Derives trust promotion metrics strictly from proposal history for the
   * current generation:
   * - Unedited human approvals (`approved_body === draft_body`, `decided_by !== principal`)
   *   increment `cleanApprovals` in the consecutive streak since the last dismissal.
   * - Edited human approvals (`approved_body !== draft_body`) do NOT increment
   *   `cleanApprovals` (human had to revise the draft).
   * - Dismissals break the clean streak and increment `recentRejections`.
   * - Undoing a dismissal or approval returns the row to `pending`, reversing
   *   its effect automatically.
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
      }>(
        `SELECT status, principal, draft_body, approved_body, decided_by
         FROM office_proposals
         WHERE generation = ? AND status IN ('approved', 'sending', 'sent', 'dismissed')
         ORDER BY seq DESC`,
        generation
      )
      .toArray();

    let cleanApprovals = 0;
    let recentRejections = 0;
    let streakOpen = true;
    for (const row of rows) {
      if (row.status === "dismissed") {
        recentRejections += 1;
        streakOpen = false;
        continue;
      }
      const isHumanApproval =
        row.decided_by !== null && row.decided_by !== row.principal;
      const isUnedited =
        row.approved_body === null || row.approved_body === row.draft_body;
      if (streakOpen && isHumanApproval && isUnedited) {
        cleanApprovals += 1;
      }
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

  /** Checks whether `contactEmail` is tombstoned as an erased person in this office. */
  async isPersonErased(contactEmail: string): Promise<boolean> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return true;
    }
    const hash = await sha256Hex(contactEmail.trim().toLowerCase());
    return this.#isEmailHashErased(hash);
  }

  /**
   * Monotonic generation fence: atomically advances the office's generation,
   * invalidates every older `pending` AND not-yet-sent `approved` proposal in
   * SQLite and D1, drops stale `pending` dispatch jobs (leaving any `in_flight`
   * job for honest reconciliation), and audits in the same transaction.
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
    });
    this.#audit.deliverSoon();

    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(
        and(
          eq(teammatePendingProposals.principal, principal),
          lt(teammatePendingProposals.generation, newGeneration)
        )
      );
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
    const contactHash = await sha256Hex(contact);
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

  /** Associates a durable follow-up run ID with a conversation thread. */
  async setThreadFollowUpRun(
    principal: TeammateId,
    threadId: string,
    runId: string | null
  ): Promise<void> {
    await this.#assertNotErased(principal);
    this.#sql().exec(
      "UPDATE office_threads SET follow_up_run_id = ? WHERE thread_id = ?",
      runId,
      threadId
    );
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
   * replies match outbound messages sent by this Teammate.
   */
  #resolveExistingThread(
    contact: string,
    candidates: readonly string[]
  ): ThreadRow | undefined {
    for (const candidate of candidates) {
      const [byMsg] = this.#sql()
        .exec<{ thread_id: string }>(
          "SELECT thread_id FROM office_messages WHERE message_id = ? LIMIT 1",
          candidate
        )
        .toArray();
      const targetThreadId = byMsg?.thread_id ?? candidate;
      const [thread] = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE thread_id = ? AND contact = ?",
          targetThreadId,
          contact
        )
        .toArray();
      if (thread !== undefined) {
        return thread;
      }
    }
    return undefined;
  }

  /** Counts autonomous outbound proposals sent on `threadId` in the last 24h. */
  #recentAutoRepliesOnThread(threadId: string, principalId: string): number {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const [row] = this.#sql()
      .exec<{ c: number }>(
        `SELECT count(*) AS c
         FROM office_proposals
         WHERE thread_id = ?
           AND decided_by = ?
           AND status IN ('approved', 'sending', 'sent')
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
    const contactHash = await sha256Hex(contact);
    if (this.#isEmailHashErased(contactHash)) {
      return rejected;
    }

    const existingProposal = this.getProposal(input.id);
    if (existingProposal !== null) {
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
        messageId: input.messageId,
        badge: input.badge,
      },
      knownThread,
      externalRecipient: input.external,
      playbookOverride: localPlaybook,
    });

    const capReached =
      drafted.effectiveTrustMode === "does_it_then_tells_you" &&
      this.#recentAutoRepliesOnThread(resolvedThreadId, input.principal.id) >=
        maxAutoRepliesPerThread24h;
    const effectiveTrustMode: TeammateTrustMode = capReached
      ? "asks_first"
      : drafted.effectiveTrustMode;
    const forcedAsksFirstReason: ForcedAsksFirstReason | null = capReached
      ? "auto_reply_cap"
      : drafted.forcedAsksFirstReason;

    const proposal = await this.createProposal({
      id: input.id,
      principal: input.principal,
      requester,
      audience,
      threadId: resolvedThreadId,
      recipient: contact,
      subject: drafted.subject,
      draftBody: drafted.body,
      effectiveTrustMode,
      forcedAsksFirstReason,
      evidence: drafted.evidence,
      triggerMessageId: input.messageId,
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
   */
  async createProposal(
    input: CreateOfficeProposalInput
  ): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const recipient = input.recipient.toLowerCase();
    const recipientHash = await sha256Hex(recipient);

    // Replay idempotency: return existing proposal cleanly and refresh Home index.
    const existing = this.getProposal(input.id);
    if (existing !== null) {
      if (
        existing.status === "pending" ||
        existing.status === "unknown_outcome" ||
        existing.status === "failed"
      ) {
        await this.#indexForHome(existing, input.principal, existing.status);
      }
      return existing;
    }

    const cc = input.cc ?? [];
    const revision = 1;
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
      inReplyTo: input.triggerMessageId ?? null,
      evidenceHash: input.evidence.evidenceHash,
      trustMode: input.principal.trustMode,
    });

    const autoSend =
      input.effectiveTrustMode === "does_it_then_tells_you" &&
      input.forcedAsksFirstReason === null &&
      !(
        input.evidence.externalRecipient &&
        input.principal.externalDisclosurePolicy === "never_external"
      );
    const status: TeammateProposalStatus = autoSend ? "approved" : "pending";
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
      const inserted = this.#sql()
        .exec<{ id: string }>(
          `INSERT OR IGNORE INTO office_proposals (
          id, revision, generation, principal, sponsor, requester_json, audience_json,
          status, trust_mode, effective_trust_mode, forced_asks_first_reason,
          thread_id, trigger_message_id, from_address, recipient, cc_json, subject,
          draft_body, approved_body, proposal_hash, approved_hash, evidence_json,
          receipt_json, failure_code, created_at, updated_at, decided_at, decided_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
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
          input.effectiveTrustMode,
          input.forcedAsksFirstReason,
          input.threadId,
          input.triggerMessageId ?? null,
          input.principal.address,
          recipient,
          JSON.stringify(cc),
          input.subject,
          input.draftBody,
          autoSend ? input.draftBody : null,
          hash,
          autoSend ? hash : null,
          JSON.stringify(input.evidence),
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
          effectiveTrustMode: input.effectiveTrustMode,
          forcedReason: input.forcedAsksFirstReason,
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
            (proposal_id, generation, revision, delivery_key, attempt, next_attempt_at, status, last_error)
           VALUES (?, ?, ?, ?, 0, ?, 'pending', NULL)`,
          input.id,
          input.principal.generation,
          revision,
          deliveryKey,
          now + initialRecoveryDelayMs
        );
        this.#armAlarm();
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
      await this.#indexForHome(proposal, input.principal, proposal.status);
    }

    return proposal;
  }

  async #indexForHome(
    proposal: TeammateProposal,
    info: Pick<OfficePrincipalInfo, "name" | "handle" | "role" | "address">,
    waitingStatus: TeammateWaitingProposal["status"]
  ): Promise<void> {
    const [thread] = this.#sql()
      .exec<{ preview: string }>(
        "SELECT preview FROM office_threads WHERE thread_id = ?",
        proposal.threadId
      )
      .toArray();
    const waitingPayload = toWaitingProposal(
      proposal,
      info,
      thread?.preview ?? proposal.subject,
      waitingStatus
    );
    await drizzle(this.env.DB)
      .insert(teammatePendingProposals)
      .values({
        id: proposal.id,
        principal: proposal.principal,
        sponsor: proposal.sponsor,
        generation: proposal.generation,
        revision: proposal.revision,
        status: waitingPayload.status,
        payload: JSON.stringify(waitingPayload),
        createdAt: new Date(proposal.createdAt),
      })
      .onConflictDoUpdate({
        target: teammatePendingProposals.id,
        set: {
          sponsor: proposal.sponsor,
          generation: proposal.generation,
          revision: proposal.revision,
          status: waitingPayload.status,
          payload: JSON.stringify(waitingPayload),
        },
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
    if (
      evidence.externalRecipient &&
      input.principal.externalDisclosurePolicy === "never_external"
    ) {
      throw teammateErrors.create("teammate.external_blocked");
    }

    // Re-verify evidence dependencies before accepting approval.
    const verified = await verifyEvidenceBeforeSend(
      this.env,
      input.principal,
      evidence,
      { playbookOverride: this.getPlaybook() }
    );
    if (!verified.ok) {
      throw teammateErrors.create("teammate.evidence_changed");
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
    const recipientHash = await sha256Hex(row.recipient.toLowerCase());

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
          (proposal_id, generation, revision, delivery_key, attempt, next_attempt_at, status, last_error)
         VALUES (?, ?, ?, ?, 0, ?, 'pending', NULL)`,
        row.id,
        row.generation,
        row.revision,
        deliveryKey,
        now + initialRecoveryDelayMs
      );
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

    // Clear from D1 pending index and sync history-derived trust metrics.
    const { cleanApprovals, recentRejections } = this.#computeTrustMetrics(
      row.generation
    );
    const db = drizzle(this.env.DB);
    await db.batch([
      db
        .delete(teammatePendingProposals)
        .where(eq(teammatePendingProposals.id, row.id)),
      db
        .update(teammatePrincipals)
        .set({
          cleanApprovals,
          recentRejections,
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(teammatePrincipals.id, input.principal.id),
            eq(teammatePrincipals.generation, row.generation)
          )
        ),
    ]);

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

  /** Re-verifies D1 principal active/generation/tombstone before dispatch claim. */
  async #loadLivePrincipalForDispatch(
    principalId: string,
    proposalId: string,
    generation: number,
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
            eq(teammatePrincipals.status, "active")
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
      this.ctx.storage.transactionSync(() => {
        this.#sql().exec(
          "UPDATE office_proposals SET status = 'invalidated', failure_code = 'generation_fenced', updated_at = ? WHERE id = ? AND status = 'approved' AND generation = ?",
          Date.now(),
          proposalId,
          generation
        );
        this.#sql().exec(
          "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND status = 'pending'",
          proposalId
        );
      });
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

  /**
   * Direct dispatch path (`waitUntil` on approval, DO alarm on crash recovery
   * or bounded jittered retries).
   * Order of invariants:
   * 1. Check live D1 principal active/generation/disclosure policy + erasure tombstone.
   * 2. Run async `verifyEvidenceBeforeSend` BEFORE claiming the job.
   * 3. Run ONE synchronous `transactionSync` CAS claim setting `status = 'in_flight'`
   *    with a 60s lease and arming the DO alarm BEFORE any network await.
   * 4. Re-check live generation/status/tombstone right before hitting the network.
   */
  async #dispatchProposal(
    proposalId: string,
    generation: number,
    revision: number,
    startedAt: number
  ): Promise<void> {
    const initialMeta = this.#meta();
    if (initialMeta?.erased_at !== null && initialMeta !== undefined) {
      return;
    }
    if (initialMeta !== undefined && initialMeta.generation !== generation) {
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND generation = ? AND status = 'pending'",
        proposalId,
        generation
      );
      return;
    }

    const [initialJob] = this.#sql()
      .exec<DispatchJobRow>(
        "SELECT * FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      )
      .toArray();
    const [initialRow] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        proposalId
      )
      .toArray();
    if (
      initialJob === undefined ||
      initialRow === undefined ||
      initialJob.generation !== generation ||
      initialJob.revision !== revision ||
      initialJob.status !== "pending" ||
      initialRow.status !== "approved"
    ) {
      return;
    }

    const activePrincipal = await this.#loadLivePrincipalForDispatch(
      initialMeta?.principal ?? initialRow.principal,
      proposalId,
      generation,
      initialRow.sponsor
    );
    if (activePrincipal === null) {
      return;
    }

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
        requireUncontested: initialRow.decided_by === initialRow.principal,
      }
    );
    if (!verified.ok) {
      await this.#markDefinitiveFailure(
        initialRow,
        activePrincipal,
        verified.reason === "external_disclosure_blocked"
          ? "teammate.external_blocked"
          : "teammate.evidence_changed",
        verified.reason
      );
      return;
    }

    const recipientHash = await sha256Hex(initialRow.recipient.toLowerCase());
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
    try {
      const sent = await this.#sendExternal(
        activePrincipal.name,
        claimed.row,
        body,
        claimed.deliveryKey
      );
      await this.#recordDispatchSuccess(
        claimed.row,
        activePrincipal,
        recipientHash,
        body,
        claimed.deliveryKey,
        sent,
        startedAt
      );
    } catch (error) {
      await this.#handleDispatchError(
        error,
        claimed.row,
        activePrincipal,
        claimed.attempt
      );
    }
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
    let shouldIndexAutonomousReceipt = false;

    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      const erased =
        (liveMeta?.erased_at !== null && liveMeta !== undefined) ||
        this.#isEmailHashErased(recipientHash);

      // Even if erased mid-flight, audit the external delivery without
      // recreating erased rows in threads/messages/proposals.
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
          erasedMidFlight: erased,
        }
      );

      if (erased) {
        this.#sql().exec(
          "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
          row.id
        );
        return;
      }

      this.#sql().exec(
        `UPDATE office_proposals
         SET status = 'sent', receipt_json = ?, failure_code = NULL, updated_at = ?
         WHERE id = ?`,
        JSON.stringify(receipt),
        finishedAt,
        row.id
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'done', last_error = NULL WHERE proposal_id = ?",
        row.id
      );
      this.#sql().exec(
        `INSERT OR IGNORE INTO office_messages
          (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
         VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, ?, 'verified', ?)`,
        `out_${deliveryKey}`,
        row.thread_id,
        row.from_address,
        row.recipient,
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
        row.recipient.toLowerCase(),
        row.subject,
        evidence.externalRecipient ? 1 : 0,
        finishedAt,
        body.slice(0, 240)
      );
      shouldIndexAutonomousReceipt = isAutonomousSend;
    });
    this.#audit.deliverSoon();

    // Under `does_it_then_tells_you`, tell the sponsor in Home with the sent receipt!
    if (shouldIndexAutonomousReceipt) {
      const updated = this.getProposal(row.id);
      if (updated !== null) {
        await this.#indexForHome(
          updated,
          {
            name: principalRow.name,
            handle: principalRow.handle,
            role: principalRow.role,
            address: principalRow.address,
          },
          "sent_autonomously"
        );
      }
    }
  }

  /**
   * Shared `unknown_outcome` transition used by BOTH dispatch transport errors
   * (including `E_INTERNAL_SERVER_ERROR`) and `alarm()` expired-lease crash
   * recovery. Atomically updates SQLite + audit outbox and indexes in Home.
   */
  async #markUnknownOutcome(
    row: ProposalRow,
    principalInfo: Pick<
      OfficePrincipalInfo,
      "name" | "handle" | "role" | "address"
    > | null,
    failureCode: string,
    cause?: unknown
  ): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        return;
      }
      this.#sql().exec(
        `UPDATE office_proposals
         SET status = 'unknown_outcome', failure_code = ?, updated_at = ?
         WHERE id = ?`,
        failureCode,
        now,
        row.id
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'unknown_outcome', last_error = ? WHERE proposal_id = ?",
        failureCode,
        row.id
      );
      this.#recordAudit(
        "teammate.proposal.unknown_outcome",
        row.id,
        { type: "system" },
        { principal: row.principal, revision: row.revision, code: failureCode }
      );
    });
    this.#audit.deliverSoon();

    const updated = this.getProposal(row.id);
    if (updated !== null && principalInfo !== null) {
      await this.#indexForHome(updated, principalInfo, "unknown_outcome");
    }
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
      await this.#markDefinitiveFailure(row, principalRow, code, code);
      return;
    }
    if (
      code !== undefined &&
      retryableFailureCodes.has(code) &&
      attempt < maxDispatchAttempts
    ) {
      const delay = await retryDelayMs(row.id, attempt);
      this.ctx.storage.transactionSync(() => {
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'pending', next_attempt_at = ?, last_error = ? WHERE proposal_id = ?",
          Date.now() + delay,
          code,
          row.id
        );
        this.#sql().exec(
          "UPDATE office_proposals SET status = 'approved', failure_code = ?, updated_at = ? WHERE id = ?",
          code,
          Date.now(),
          row.id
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
        "max_retries_exhausted"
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
      },
      failureCode,
      error
    );
  }

  async #markDefinitiveFailure(
    row: ProposalRow,
    principalRow: Pick<
      typeof teammatePrincipals.$inferSelect,
      "name" | "handle" | "role" | "address"
    >,
    code: string,
    reason: string
  ): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const liveMeta = this.#meta();
      if (liveMeta?.erased_at !== null && liveMeta !== undefined) {
        return;
      }
      this.#sql().exec(
        "UPDATE office_proposals SET status = 'failed', failure_code = ?, updated_at = ? WHERE id = ?",
        code,
        now,
        row.id
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'failed', last_error = ? WHERE proposal_id = ?",
        reason,
        row.id
      );
      this.#recordAudit(
        "teammate.proposal.failed",
        row.id,
        { type: "system" },
        { principal: row.principal, revision: row.revision, code }
      );
    });
    this.#audit.deliverSoon();

    // Surface definitively failed sends in Home so the sponsor can Retry or Dismiss.
    const updated = this.getProposal(row.id);
    if (updated !== null) {
      await this.#indexForHome(
        updated,
        {
          name: principalRow.name,
          handle: principalRow.handle,
          role: principalRow.role,
          address: principalRow.address,
        },
        "failed"
      );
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
    if (row.trigger_message_id !== null) {
      headers["In-Reply-To"] = row.trigger_message_id;
      headers.References =
        row.thread_id === row.trigger_message_id
          ? row.trigger_message_id
          : `${row.thread_id} ${row.trigger_message_id}`;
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
      return {
        messageId: result.messageId || `<${deliveryKey}@${stageDomain}>`,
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
          "UPDATE office_proposals SET status = 'dismissed', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'failed') AND generation = ? RETURNING id",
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
      this.#recordAudit(
        "teammate.proposal.dismissed",
        row.id,
        { type: "person", userId: input.decidedBy },
        { principal: input.principal.id, generation: row.generation }
      );
    });
    this.#audit.deliverSoon();

    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.id, input.proposalId));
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
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.id, proposal.id));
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
           SET status = 'pending', approved_body = NULL, approved_hash = NULL,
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
    await this.#indexForHome(updated, input.principal, "pending");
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
    await this.#indexForHome(updated, input.principal, "pending");
    return updated;
  }

  /**
   * Explicitly reconciles an `unknown_outcome` delivery:
   * - `happened`: marks proposal `sent` with reconciled receipt.
   * - `not_happened`: marks proposal `failed` so sponsor may mint a fresh revision.
   */
  async reconcileUnknownOutcome(input: {
    principal: OfficePrincipalInfo;
    proposalId: string;
    generation: number;
    outcome: "happened" | "not_happened";
    decidedBy: string;
  }): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const now = Date.now();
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
      if (input.outcome === "happened") {
        const receipt: TeammateDeliveryReceipt = {
          deliveryKey: deliveryKeyOf(input.principal.id, row.id, row.revision),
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
             WHERE id = ? AND status = 'unknown_outcome'
             RETURNING id`,
            JSON.stringify(receipt),
            now,
            input.decidedBy,
            now,
            row.id
          )
          .toArray();
        if (updated.length !== 1) {
          throw teammateErrors.create("teammate.not_unknown_outcome");
        }
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'done' WHERE proposal_id = ?",
          row.id
        );
      } else {
        const updated = this.#sql()
          .exec<{ id: string }>(
            `UPDATE office_proposals
             SET status = 'failed', failure_code = 'reconciled.not_happened',
                 decided_at = ?, decided_by = ?, updated_at = ?
             WHERE id = ? AND status = 'unknown_outcome'
             RETURNING id`,
            now,
            input.decidedBy,
            now,
            row.id
          )
          .toArray();
        if (updated.length !== 1) {
          throw teammateErrors.create("teammate.not_unknown_outcome");
        }
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'failed', last_error = 'reconciled.not_happened' WHERE proposal_id = ?",
          row.id
        );
      }
      this.#recordAudit(
        "teammate.proposal.reconciled",
        row.id,
        { type: "person", userId: input.decidedBy },
        {
          principal: input.principal.id,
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
    await (input.outcome === "happened"
      ? drizzle(this.env.DB)
          .delete(teammatePendingProposals)
          .where(eq(teammatePendingProposals.id, updated.id))
      : this.#indexForHome(updated, input.principal, "failed"));
    return updated;
  }

  /**
   * Full resumable GDPR erasure of this AgentOffice with permanent tombstone
   * guard. Audit outbox continues draining via alarm until empty.
   */
  async eraseOffice(
    principal: TeammateId,
    reason: string,
    byUserId: string
  ): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      const alreadyErased = this.#meta()?.erased_at !== null;
      this.#applyLocalTombstone(principal, reason);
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
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.principal, principal));
    await this.#audit.drain();
    this.#armAlarm();
  }

  /**
   * Person GDPR erasure inside this AgentOffice: atomically records a tombstone
   * in `office_erased_people`, removes messages/threads/proposals matching the
   * erased person's userId or email, drops their dispatch jobs, and returns the
   * erased proposal IDs so Core deletes their D1 Home projections too!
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
    const emailHash = emailLower === null ? null : await sha256Hex(emailLower);

    let erasedProposalIds: string[] = [];
    let erasedMessages = 0;

    this.ctx.storage.transactionSync(() => {
      this.#sql().exec(
        `INSERT INTO office_erased_people (person_id, email_hash, erased_at)
         VALUES (?, ?, ?)
         ON CONFLICT(person_id) DO UPDATE SET email_hash = excluded.email_hash, erased_at = excluded.erased_at`,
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
      erasedProposalIds = matchingProposals.map(({ id }) => id);
      for (const id of erasedProposalIds) {
        this.#sql().exec(
          "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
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
    });

    return {
      erasedProposalIds,
      erasedProposals: erasedProposalIds.length,
      erasedMessages,
    };
  }

  /**
   * DO alarm: drains audit outbox (even on erased offices), recovers expired
   * `in_flight` leases via shared `#markUnknownOutcome`, and runs bounded
   * jittered retries for `pending` jobs. Never sends after erasure.
   */
  override async alarm(): Promise<void> {
    try {
      await this.#audit.drain();
      const meta = this.#meta();
      if (meta === undefined || meta.erased_at !== null) {
        return;
      }
      const now = Date.now();
      // Recover any job whose 60s `in_flight` lease expired via unified `#markUnknownOutcome`.
      const stuck = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE status = 'in_flight' AND next_attempt_at <= ?",
          now
        )
        .toArray();
      if (stuck.length > 0) {
        const principalRow = await drizzle(this.env.DB)
          .select({
            name: teammatePrincipals.name,
            handle: teammatePrincipals.handle,
            role: teammatePrincipals.role,
            address: teammatePrincipals.address,
          })
          .from(teammatePrincipals)
          .where(eq(teammatePrincipals.id, meta.principal))
          .get();
        for (const job of stuck) {
          const [row] = this.#sql()
            .exec<ProposalRow>(
              "SELECT * FROM office_proposals WHERE id = ?",
              job.proposal_id
            )
            .toArray();
          if (row !== undefined) {
            // oxlint-disable-next-line no-await-in-loop -- bounded recovery
            await this.#markUnknownOutcome(
              row,
              principalRow ?? null,
              "crash_recovery"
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
        // oxlint-disable-next-line no-await-in-loop -- bounded sequential recovery
        await this.#dispatchProposal(
          job.proposal_id,
          job.generation,
          job.revision,
          now
        );
      }
    } finally {
      this.#armAlarm();
    }
  }
}
