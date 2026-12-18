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
import { and, eq, lt, sql } from "drizzle-orm";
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

// Hardened AgentOffice Durable Object:
// - Sole authority for a Teammate's threads, messages, proposals, dispatch
//   jobs, and local capture receipts.
// - Monotonic generation fence: pause, sponsor change, trust demotion, or
//   policy change immediately advances `generation` and invalidates stale
//   pending proposals.
// - Direct `<500ms` `waitUntil` dispatch on approval; DO alarm strictly for
//   crash recovery and bounded jittered retries.
// - Exact text hash binding on approval; fresh immutable revision minted on
//   retry after definitive failure; explicit `unknown_outcome` reconciliation
//   (never falsely claims exactly-once over external networks).
// - Full GDPR erasure tombstone guards (`office_meta.erased_at` +
//   `office_erased_people`) so pending jobs/alarms never recreate erased data.

/** Max retry attempts for transient mail transport errors before marking failed. */
const maxDispatchAttempts = 3;

/** Definite non-retryable mail error codes (Email Sending & validation). */
const definitiveFailureCodes: ReadonlySet<string> = new Set([
  "E_VALIDATION_ERROR",
  "E_SENDER_NOT_VERIFIED",
  "E_CONTENT_TOO_LARGE",
  "E_ACCOUNT_SUSPENDED",
  "teammate.evidence_changed",
  "teammate.external_blocked",
]);

/** Explicitly retryable transient error codes before external commit. */
const retryableFailureCodes: ReadonlySet<string> = new Set([
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_INTERNAL_SERVER_ERROR",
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

interface LocalCaptureRow extends Record<string, SqlStorageValue> {
  delivery_key: string;
  proposal_id: string;
  from_address: string;
  to_address: string;
  subject: string;
  body: string;
  message_id: string;
  captured_at: number;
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

export interface LocalCaptureReceipt {
  readonly deliveryKey: string;
  readonly proposalId: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly subject: string;
  readonly body: string;
  readonly messageId: string;
  readonly capturedAt: string;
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
  threadPreview: string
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
  status: proposal.status === "unknown_outcome" ? "unknown_outcome" : "pending",
  trustMode: proposal.trustMode,
  forcedAsksFirstReason: proposal.forcedAsksFirstReason,
  threadId: proposal.threadId,
  recipient: proposal.recipient,
  subject: proposal.subject,
  draftBody: proposal.draftBody,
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
      this.#applyLocalTombstone(principal, "d1_tombstone");
      throw teammateErrors.create("teammate.erased");
    }
  }

  #applyLocalTombstone(principal: string, reason: string): void {
    const now = Date.now();
    this.#sql().exec("DELETE FROM office_dispatch_jobs");
    this.#sql().exec("DELETE FROM office_proposals");
    this.#sql().exec("DELETE FROM office_messages");
    this.#sql().exec("DELETE FROM office_threads");
    this.#sql().exec("DELETE FROM office_local_captures");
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

  #armAlarm(): void {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return;
    }
    const auditDue = this.#audit.nextWake();
    const [nextJob] = this.#sql()
      .exec<{ next_attempt_at: number }>(
        "SELECT min(next_attempt_at) AS next_attempt_at FROM office_dispatch_jobs WHERE status IN ('pending', 'in_flight')"
      )
      .toArray();
    const jobDue = nextJob?.next_attempt_at ?? null;
    const due = Math.min(auditDue ?? Infinity, jobDue ?? Infinity);
    if (Number.isFinite(due)) {
      this.ctx.waitUntil(
        this.ctx.storage.setAlarm(Math.max(Date.now() + 50, due))
      );
    }
  }

  /** Initializes office metadata when a Teammate is created. */
  async initialize(principal: TeammateId, generation: number): Promise<void> {
    await this.#assertNotErased(principal);
    this.#ensureMeta(principal, generation);
  }

  /**
   * Monotonic generation fence: advances the office's generation, invalidates
   * every older pending proposal in SQLite and D1, and drops stale dispatch jobs.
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
    this.#ensureMeta(principal, newGeneration);
    const now = Date.now();
    const stale = this.#sql()
      .exec<{ id: string }>(
        "SELECT id FROM office_proposals WHERE status = 'pending' AND generation < ?",
        newGeneration
      )
      .toArray();
    if (stale.length > 0) {
      this.#sql().exec(
        "UPDATE office_proposals SET status = 'invalidated', failure_code = ?, updated_at = ? WHERE status = 'pending' AND generation < ?",
        `generation_fenced:${reason}`,
        now,
        newGeneration
      );
    }
    this.#sql().exec(
      "DELETE FROM office_dispatch_jobs WHERE generation < ? AND status IN ('pending', 'in_flight')",
      newGeneration
    );
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(
        and(
          eq(teammatePendingProposals.principal, principal),
          lt(teammatePendingProposals.generation, newGeneration)
        )
      );
    this.#recordAudit(
      "teammate.generation.advanced",
      principal,
      byUserId === undefined
        ? { type: "system" }
        : { type: "person", userId: byUserId },
      { generation: newGeneration, invalidated: stale.length, reason }
    );
    return { invalidatedCount: stale.length };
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
    this.#ensureMeta(input.principal, input.generation);
    const contact = input.contact.toLowerCase();
    const now = Date.now();
    const [existing] = this.#sql()
      .exec<ThreadRow>(
        "SELECT * FROM office_threads WHERE thread_id = ?",
        input.threadId
      )
      .toArray();
    if (existing !== undefined) {
      return toThreadSummary(existing);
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
      const msgId = `seed_${await sha256Hex(`${input.threadId}:${contact}`)}`;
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
    return toThreadSummary(row);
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

  /** Reads full chronological message history for a thread. */
  getThreadMessages(threadId: string): TeammateThreadMessage[] {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return [];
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

  /** Lists verified local dev email captures recorded in this AgentOffice. */
  localCaptures(): LocalCaptureReceipt[] {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return [];
    }
    return this.#sql()
      .exec<LocalCaptureRow>(
        "SELECT * FROM office_local_captures ORDER BY captured_at DESC LIMIT 50"
      )
      .toArray()
      .map((row) => ({
        deliveryKey: row.delivery_key,
        proposalId: row.proposal_id,
        fromAddress: row.from_address,
        toAddress: row.to_address,
        subject: row.subject,
        body: row.body,
        messageId: row.message_id,
        capturedAt: new Date(row.captured_at).toISOString(),
      }));
  }

  /**
   * Receives an inbound email, enforces the outside-mail known-thread guard,
   * records full thread history, assembles a real `ExecutionEnvelope` draft,
   * and either holds for sponsor approval (`asks_first`) or dispatches directly
   * under `does_it_then_tells_you`.
   */
  async receiveInbound(input: ReceiveInboundInput): Promise<{
    accepted: boolean;
    proposal: TeammateProposal | null;
    followUpRunId: string | null;
  }> {
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (input.principal.generation < meta.generation) {
      return { accepted: false, proposal: null, followUpRunId: null };
    }
    const contact = input.contact.toLowerCase();
    // Tombstone check: do not recreate records for an erased person's email.
    const contactHash = await sha256Hex(contact);
    const [erasedContact] = this.#sql()
      .exec<{ person_id: string }>(
        "SELECT person_id FROM office_erased_people WHERE email_hash = ?",
        contactHash
      )
      .toArray();
    if (erasedContact !== undefined) {
      return { accepted: false, proposal: null, followUpRunId: null };
    }

    // Deduplicate already-received messages by id.
    const existingProposal = this.getProposal(input.id);
    if (existingProposal !== null) {
      const [existingThread] = this.#sql()
        .exec<ThreadRow>(
          "SELECT * FROM office_threads WHERE thread_id = ?",
          input.threadId
        )
        .toArray();
      return {
        accepted: true,
        proposal: existingProposal,
        followUpRunId: existingThread?.follow_up_run_id ?? null,
      };
    }

    const [threadRow] = this.#sql()
      .exec<ThreadRow>(
        "SELECT * FROM office_threads WHERE thread_id = ? AND contact = ?",
        input.threadId,
        contact
      )
      .toArray();
    const knownThread = threadRow?.known === 1;
    // Outside-mail known-thread guard: external senders may only reply to a
    // verified known thread unless explicitly permitted (`allowNewThread`).
    if (input.external && !knownThread && input.allowNewThread !== true) {
      return { accepted: false, proposal: null, followUpRunId: null };
    }

    const now = Date.now();
    if (threadRow === undefined) {
      this.#sql().exec(
        `INSERT INTO office_threads
          (thread_id, contact, subject, known, external, message_count, last_message_at, preview, follow_up_run_id)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
        input.threadId,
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
        input.threadId
      );
    }

    this.#sql().exec(
      `INSERT OR IGNORE INTO office_messages
        (id, thread_id, direction, sender, recipient, subject, body, message_id, in_reply_to, badge, created_at)
       VALUES (?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.threadId,
      contact,
      input.principal.address,
      input.subject,
      input.body,
      input.messageId,
      input.inReplyTo,
      input.badge,
      now
    );

    const threadHistory = this.getThreadMessages(input.threadId);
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
      threadId: input.threadId,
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
    });

    const proposal = await this.createProposal({
      id: input.id,
      principal: input.principal,
      requester,
      audience,
      threadId: input.threadId,
      recipient: contact,
      subject: drafted.subject,
      draftBody: drafted.body,
      effectiveTrustMode: drafted.effectiveTrustMode,
      forcedAsksFirstReason: drafted.forcedAsksFirstReason,
      evidence: drafted.evidence,
      triggerMessageId: input.messageId,
    });

    return {
      accepted: true,
      proposal,
      followUpRunId: threadRow?.follow_up_run_id ?? null,
    };
  }

  /**
   * Stores a new proposal (revision 1), indexes it for Home if held under
   * `asks_first`, or immediately dispatches via `waitUntil` under
   * `does_it_then_tells_you`.
   */
  async createProposal(
    input: CreateOfficeProposalInput
  ): Promise<TeammateProposal> {
    await this.#assertNotErased(input.principal.id);
    const meta = this.#ensureMeta(
      input.principal.id,
      input.principal.generation
    );
    if (input.principal.generation < meta.generation) {
      throw teammateErrors.create("teammate.stale_generation");
    }

    const cc = input.cc ?? [];
    const recipient = input.recipient.toLowerCase();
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
      input.forcedAsksFirstReason === null;
    const status: TeammateProposalStatus = autoSend ? "approved" : "pending";
    const now = Date.now();

    this.#sql().exec(
      `INSERT INTO office_proposals (
        id, revision, generation, principal, sponsor, requester_json, audience_json,
        status, trust_mode, effective_trust_mode, forced_asks_first_reason,
        thread_id, trigger_message_id, from_address, recipient, cc_json, subject,
        draft_body, approved_body, proposal_hash, approved_hash, evidence_json,
        receipt_json, failure_code, created_at, updated_at, decided_at, decided_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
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
    );

    const proposal = this.getProposal(input.id);
    if (proposal === null) {
      throw new Error("Proposal was not stored");
    }

    this.#recordAudit(
      "teammate.proposal.created",
      proposal.id,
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
        proposal.id,
        revision
      );
      this.#sql().exec(
        `INSERT OR REPLACE INTO office_dispatch_jobs
          (proposal_id, generation, revision, delivery_key, attempt, next_attempt_at, status, last_error)
         VALUES (?, ?, ?, ?, 0, ?, 'pending', NULL)`,
        proposal.id,
        proposal.generation,
        revision,
        deliveryKey,
        now + 2000
      );
      this.#armAlarm();
      this.ctx.waitUntil(
        this.#dispatchProposal(proposal.id, proposal.generation, revision, now)
      );
    } else {
      await this.#indexPendingForHome(proposal, input.principal);
    }

    return proposal;
  }

  async #indexPendingForHome(
    proposal: TeammateProposal,
    info: Pick<OfficePrincipalInfo, "name" | "handle" | "role" | "address">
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
      thread?.preview ?? proposal.subject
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
          generation: proposal.generation,
          revision: proposal.revision,
          status: waitingPayload.status,
          payload: JSON.stringify(waitingPayload),
        },
      });
  }

  /**
   * Approves a pending proposal bound to its exact hash, generation, and
   * revision, then kicks off `<500ms` direct `waitUntil` dispatch.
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

    // Re-verify evidence dependencies before send.
    const verified = await verifyEvidenceBeforeSend(
      this.env,
      input.principal,
      evidence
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

    const now = Date.now();
    const deliveryKey = deliveryKeyOf(input.principal.id, row.id, row.revision);

    this.#sql().exec(
      `UPDATE office_proposals
       SET status = 'approved', approved_body = ?, approved_hash = ?,
           decided_at = ?, decided_by = ?, updated_at = ?
       WHERE id = ? AND status = 'pending' AND generation = ? AND revision = ?`,
      finalBody,
      approvedHash,
      now,
      input.decidedBy,
      now,
      row.id,
      row.generation,
      row.revision
    );

    this.#sql().exec(
      `INSERT OR REPLACE INTO office_dispatch_jobs
        (proposal_id, generation, revision, delivery_key, attempt, next_attempt_at, status, last_error)
       VALUES (?, ?, ?, ?, 0, ?, 'pending', NULL)`,
      row.id,
      row.generation,
      row.revision,
      deliveryKey,
      now + 2000
    );

    // Clear from D1 pending index and increment clean approval counter.
    const db = drizzle(this.env.DB);
    await db.batch([
      db
        .delete(teammatePendingProposals)
        .where(eq(teammatePendingProposals.id, row.id)),
      db
        .update(teammatePrincipals)
        .set({
          cleanApprovals: sql`${teammatePrincipals.cleanApprovals} + 1`,
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(teammatePrincipals.id, input.principal.id),
            eq(teammatePrincipals.generation, row.generation)
          )
        ),
    ]);

    this.#recordAudit(
      "teammate.proposal.approved",
      row.id,
      { type: "person", userId: input.decidedBy },
      {
        principal: input.principal.id,
        generation: row.generation,
        revision: row.revision,
        edited: input.editedBody !== undefined,
      }
    );

    // Arm DO alarm ONLY for crash recovery / retries, and immediately dispatch
    // via `waitUntil` for <500ms direct delivery!
    this.#armAlarm();
    this.ctx.waitUntil(
      this.#dispatchProposal(row.id, row.generation, row.revision, startedAt)
    );

    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    return updated;
  }

  /**
   * Direct dispatch path (`waitUntil` on approval, DO alarm on crash recovery
   * or bounded jittered retries). Enforces send-once claim, generation fence,
   * pre-send evidence check, and honest `unknown_outcome` classification.
   */
  async #dispatchProposal(
    proposalId: string,
    generation: number,
    revision: number,
    startedAt: number
  ): Promise<void> {
    const meta = this.#meta();
    if (meta?.erased_at !== null && meta !== undefined) {
      return;
    }
    if (meta !== undefined && meta.generation !== generation) {
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND generation = ?",
        proposalId,
        generation
      );
      return;
    }

    const [job] = this.#sql()
      .exec<DispatchJobRow>(
        "SELECT * FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      )
      .toArray();
    if (
      job === undefined ||
      job.generation !== generation ||
      job.revision !== revision ||
      job.status !== "pending"
    ) {
      return;
    }

    // Re-check D1 principal status & generation fence before sending anything.
    const principalRow = await drizzle(this.env.DB)
      .select()
      .from(teammatePrincipals)
      .where(
        and(
          eq(teammatePrincipals.id, meta?.principal ?? ""),
          eq(teammatePrincipals.generation, generation),
          eq(teammatePrincipals.status, "active")
        )
      )
      .get();
    if (principalRow === undefined) {
      this.#sql().exec(
        "UPDATE office_proposals SET status = 'invalidated', failure_code = 'generation_fenced', updated_at = ? WHERE id = ? AND status = 'approved'",
        Date.now(),
        proposalId
      );
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      );
      return;
    }

    const [row] = this.#sql()
      .exec<ProposalRow>(
        "SELECT * FROM office_proposals WHERE id = ?",
        proposalId
      )
      .toArray();
    if (row === undefined || row.status !== "approved") {
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
        proposalId
      );
      return;
    }

    // Atomically claim the dispatch job so concurrent calls cannot double-send.
    const attempt = job.attempt + 1;
    this.#sql().exec(
      "UPDATE office_dispatch_jobs SET status = 'in_flight', attempt = ? WHERE proposal_id = ? AND status = 'pending'",
      attempt,
      proposalId
    );
    this.#sql().exec(
      "UPDATE office_proposals SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'approved'",
      Date.now(),
      proposalId
    );

    const body = row.approved_body ?? row.draft_body;
    const evidence = teammateDraftEvidenceSchema.parse(
      JSON.parse(row.evidence_json)
    );

    // Pre-send evidence verification right before external delivery.
    const verified = await verifyEvidenceBeforeSend(
      this.env,
      {
        playbookSkillName: principalRow.playbookSkillName,
        sponsor: principalRow.sponsor,
      },
      evidence
    );
    if (!verified.ok) {
      this.#markDefinitiveFailure(
        row,
        "teammate.evidence_changed",
        verified.reason
      );
      return;
    }

    try {
      const sent = await this.#sendExternal(
        principalRow.name,
        row,
        body,
        job.delivery_key
      );
      this.#recordDispatchSuccess(row, body, job.delivery_key, sent, startedAt);
    } catch (error) {
      await this.#handleDispatchError(error, row, principalRow, attempt);
    }
  }

  #recordDispatchSuccess(
    row: ProposalRow,
    body: string,
    deliveryKey: string,
    sent: {
      messageId: string;
      transport: "cloudflare_email" | "local_capture";
    },
    startedAt: number
  ): void {
    const finishedAt = Date.now();
    const receipt: TeammateDeliveryReceipt = {
      deliveryKey,
      messageId: sent.messageId,
      transport: sent.transport,
      dispatchedAt: new Date(finishedAt).toISOString(),
      latencyMs: Math.max(0, finishedAt - startedAt),
    };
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
    this.#sql().exec(
      `UPDATE office_threads
       SET message_count = message_count + 1, last_message_at = ?, preview = ?, known = 1
       WHERE thread_id = ?`,
      finishedAt,
      body.slice(0, 240),
      row.thread_id
    );
    const requester = teammateRequesterSchema.parse(
      JSON.parse(row.requester_json)
    );
    const audience = teammateAudienceSchema.parse(
      JSON.parse(row.audience_json)
    );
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
      }
    );
  }

  async #handleDispatchError(
    error: unknown,
    row: ProposalRow,
    principalRow: typeof teammatePrincipals.$inferSelect,
    attempt: number
  ): Promise<void> {
    const code = codeOfError(error);
    if (code !== undefined && definitiveFailureCodes.has(code)) {
      this.#markDefinitiveFailure(row, code, code);
      return;
    }
    if (
      code !== undefined &&
      retryableFailureCodes.has(code) &&
      attempt < maxDispatchAttempts
    ) {
      const delay = await retryDelayMs(row.id, attempt);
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
      return;
    }
    if (code !== undefined && retryableFailureCodes.has(code)) {
      this.#markDefinitiveFailure(row, code, "max_retries_exhausted");
      return;
    }
    const now = Date.now();
    const failureCode = code ?? "E_UNKNOWN_OUTCOME";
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
    const updated = this.getProposal(row.id);
    if (updated !== null) {
      await this.#indexPendingForHome(updated, {
        name: principalRow.name,
        handle: principalRow.handle,
        role: principalRow.role,
        address: principalRow.address,
      });
    }
    this.#recordAudit(
      "teammate.proposal.unknown_outcome",
      row.id,
      { type: "system" },
      { principal: row.principal, revision: row.revision, code: failureCode }
    );
    log.warn("teammate.dispatch_unknown_outcome", {
      proposalId: row.id,
      principal: row.principal,
      ...errorFields(error),
    });
  }

  #markDefinitiveFailure(row: ProposalRow, code: string, reason: string): void {
    const now = Date.now();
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
    const headers: Record<string, string> = {};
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
        messageId: result.messageId || `<${deliveryKey}@graspmail.com>`,
        transport: "cloudflare_email",
      };
    }

    // Local dev verified capture when EMAIL binding is not configured.
    const messageId = `<local-${await sha256Hex(deliveryKey)}@graspmail.com>`;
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

  /** Dismisses a pending proposal and resets clean approval streak. */
  async dismissProposal(input: {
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
    if (row.generation !== input.generation) {
      throw teammateErrors.create("teammate.stale_generation");
    }
    if (row.status !== "pending") {
      throw teammateErrors.create("teammate.not_pending");
    }
    const now = Date.now();
    this.#sql().exec(
      "UPDATE office_proposals SET status = 'dismissed', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?",
      now,
      input.decidedBy,
      now,
      row.id
    );
    const db = drizzle(this.env.DB);
    await db.batch([
      db
        .delete(teammatePendingProposals)
        .where(eq(teammatePendingProposals.id, row.id)),
      db
        .update(teammatePrincipals)
        .set({
          cleanApprovals: 0,
          recentRejections: sql`${teammatePrincipals.recentRejections} + 1`,
          updatedAt: new Date(now),
        })
        .where(eq(teammatePrincipals.id, input.principal.id)),
    ]);
    this.#recordAudit(
      "teammate.proposal.dismissed",
      row.id,
      { type: "person", userId: input.decidedBy },
      { principal: input.principal.id, generation: row.generation }
    );
    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    return updated;
  }

  /** Undoes a dismissed proposal or a pre-dispatch approved proposal. */
  async undoProposal(input: {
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
    if (row.generation !== input.generation) {
      throw teammateErrors.create("teammate.stale_generation");
    }
    if (row.status === "approved") {
      const [job] = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE proposal_id = ?",
          row.id
        )
        .toArray();
      if (job === undefined || job.status !== "pending") {
        throw teammateErrors.create("teammate.cannot_undo");
      }
      this.#sql().exec(
        "DELETE FROM office_dispatch_jobs WHERE proposal_id = ? AND status = 'pending'",
        row.id
      );
    } else if (row.status !== "dismissed") {
      throw teammateErrors.create("teammate.cannot_undo");
    }

    const now = Date.now();
    this.#sql().exec(
      `UPDATE office_proposals
       SET status = 'pending', approved_body = NULL, approved_hash = NULL,
           decided_at = NULL, decided_by = NULL, updated_at = ?
       WHERE id = ?`,
      now,
      row.id
    );
    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#indexPendingForHome(updated, input.principal);
    this.#recordAudit(
      "teammate.proposal.undone",
      row.id,
      { type: "person", userId: input.decidedBy },
      { principal: input.principal.id, generation: row.generation }
    );
    return updated;
  }

  /**
   * Retries a definitively failed proposal by minting a fresh immutable
   * proposal revision (`revision + 1`), fresh `proposalHash`, and fresh
   * delivery key for explicit sponsor re-approval.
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
    this.#sql().exec(
      `UPDATE office_proposals
       SET revision = ?, generation = ?, status = 'pending', draft_body = ?,
           approved_body = NULL, proposal_hash = ?, approved_hash = NULL,
           receipt_json = NULL, failure_code = NULL, decided_at = NULL,
           decided_by = NULL, updated_at = ?
       WHERE id = ? AND status = 'failed'`,
      nextRevision,
      input.generation,
      body,
      nextHash,
      now,
      row.id
    );
    this.#sql().exec(
      "DELETE FROM office_dispatch_jobs WHERE proposal_id = ?",
      row.id
    );
    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    await this.#indexPendingForHome(updated, input.principal);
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
    const now = Date.now();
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
      this.#sql().exec(
        `UPDATE office_proposals
         SET status = 'sent', receipt_json = ?, failure_code = NULL,
             decided_at = ?, decided_by = ?, updated_at = ?
         WHERE id = ?`,
        JSON.stringify(receipt),
        now,
        input.decidedBy,
        now,
        row.id
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'done' WHERE proposal_id = ?",
        row.id
      );
    } else {
      this.#sql().exec(
        `UPDATE office_proposals
         SET status = 'failed', failure_code = 'reconciled.not_happened',
             decided_at = ?, decided_by = ?, updated_at = ?
         WHERE id = ?`,
        now,
        input.decidedBy,
        now,
        row.id
      );
      this.#sql().exec(
        "UPDATE office_dispatch_jobs SET status = 'failed', last_error = 'reconciled.not_happened' WHERE proposal_id = ?",
        row.id
      );
    }
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.id, row.id));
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
    const updated = this.getProposal(row.id);
    if (updated === null) {
      throw teammateErrors.create("teammate.not_found");
    }
    return updated;
  }

  /**
   * Full GDPR erasure of this AgentOffice with permanent tombstone guard so
   * pending jobs, alarms, or late deliveries never recreate erased data.
   */
  async eraseOffice(
    principal: TeammateId,
    reason: string,
    byUserId: string
  ): Promise<void> {
    this.#applyLocalTombstone(principal, reason);
    await this.ctx.storage.deleteAlarm();
    await drizzle(this.env.DB)
      .delete(teammatePendingProposals)
      .where(eq(teammatePendingProposals.principal, principal));
    this.#recordAudit(
      "teammate.erased",
      principal,
      { type: "person", userId: byUserId },
      { reason }
    );
    await this.#audit.drain();
  }

  /**
   * Person GDPR erasure inside this AgentOffice: records a tombstone in
   * `office_erased_people`, removes messages/threads/proposals matching the
   * erased person's userId or email hash, and drops their dispatch jobs.
   */
  async eraseForPerson(
    userId: string,
    email: string | null
  ): Promise<{ erasedProposals: number; erasedMessages: number }> {
    const now = Date.now();
    const emailLower = email?.toLowerCase() ?? null;
    const emailHash = emailLower === null ? null : await sha256Hex(emailLower);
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
    for (const { id } of matchingProposals) {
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
      "DELETE FROM office_proposals WHERE sponsor = ? OR decided_by = ? OR recipient = ?",
      userId,
      userId,
      emailLower ?? "__none__"
    );

    let erasedMessages = 0;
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
    return { erasedProposals: matchingProposals.length, erasedMessages };
  }

  /**
   * DO alarm: strictly for audit outbox drain, crash recovery of stuck
   * in-flight jobs, and bounded jittered retries. Never executes after erasure.
   */
  override async alarm(): Promise<void> {
    try {
      await this.#audit.drain();
      const meta = this.#meta();
      if (meta === undefined || meta.erased_at !== null) {
        return;
      }
      const now = Date.now();
      // Recover any job stuck in `in_flight` after a crash by flipping to `unknown_outcome`
      // (never blindly re-send an in-flight external side effect!).
      const stuck = this.#sql()
        .exec<DispatchJobRow>(
          "SELECT * FROM office_dispatch_jobs WHERE status = 'in_flight' AND next_attempt_at <= ?",
          now
        )
        .toArray();
      for (const job of stuck) {
        this.#sql().exec(
          "UPDATE office_dispatch_jobs SET status = 'unknown_outcome', last_error = 'crash_recovery' WHERE proposal_id = ?",
          job.proposal_id
        );
        this.#sql().exec(
          "UPDATE office_proposals SET status = 'unknown_outcome', failure_code = 'crash_recovery', updated_at = ? WHERE id = ?",
          now,
          job.proposal_id
        );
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
