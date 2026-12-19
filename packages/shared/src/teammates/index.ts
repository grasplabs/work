import { z } from "zod";

import { sha256Hex } from "../encoding.ts";
import { defineErrorFamily } from "../errors.ts";
import {
  connectionIdSchema,
  identifierSchema,
  runIdSchema,
  workflowIdSchema,
} from "../ids.ts";
import { canonicalJson } from "../json.ts";
import type { Json } from "../json.ts";

// ============================================================================
// 1. Four Separate Actors (`principal`, `sponsor`, `requester`, `audience`)
// ============================================================================
//
// 1. `principal` (`tm_*`): the autonomous Teammate identity itself. Excluded
//    from human routine/opportunity mining.
// 2. `sponsor`: the accountable human who can pause, steer, demote, or revoke
//    the Teammate. Sponsorship grants ZERO implicit access to the sponsor's
//    personal Brain (`ownBrain`), personal mailbox, or private teams.
// 3. `requester`: who triggered a specific assignment or step (a person, an
//    external inbound email, a workflow run, a schedule, or the system).
// 4. `audience`: who may receive the output (the company, a team, a person, or
//    an external recipient governed by an explicit disclosure policy).

/** Prefix shared by every autonomous Teammate principal ID. */
export const teammateIdPrefix = "tm_";

/** Valid autonomous Teammate principal ID (`tm_<slug>`). */
export const teammateIdSchema = z
  .string()
  .regex(/^tm_[a-z0-9][a-z0-9_-]{1,59}$/u)
  .describe("Autonomous Teammate principal ID prefixed with tm_");
export type TeammateId = z.infer<typeof teammateIdSchema>;

/** Whether `id` is an autonomous Teammate principal ID (`tm_*`). */
export const isTeammatePrincipalId = (id: string): id is TeammateId =>
  teammateIdSchema.safeParse(id).success;

/** Managed address handle (`<handle>.<org>-<4digits>@graspmail.com`). */
export const teammateHandleSchema = z
  .string()
  .regex(/^[a-z](?:[a-z0-9-]{0,22}[a-z0-9])?$/u);
export type TeammateHandle = z.infer<typeof teammateHandleSchema>;

/** Verification badge derived from Cloudflare Email Routing ARC/DMARC headers. */
export const senderBadgeSchema = z.enum(["verified", "outside", "unverified"]);
export type SenderBadge = z.infer<typeof senderBadgeSchema>;

/**
 * Policy governing external disclosure. Internal company Brain readability
 * never grants external disclosure authority on its own.
 */
export const externalDisclosurePolicySchema = z.enum([
  /** Every external email requires explicit sponsor approval (`asks_first`). */
  "confirm_each",
  /**
   * Verified replies on a known thread may send under `does_it_then_tells_you`
   * when no contested facts or policy holds apply.
   */
  "known_thread_allowed",
  /** Never send outside the organization; always hold with policy block. */
  "never_external",
]);
export type ExternalDisclosurePolicy = z.infer<
  typeof externalDisclosurePolicySchema
>;

/** Who triggered a specific assignment or step. */
export const teammateRequesterSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("person"),
    userId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal("external_mail"),
    address: z.email().max(254),
    badge: senderBadgeSchema,
  }),
  z.strictObject({
    type: z.literal("workflow"),
    workflowId: workflowIdSchema,
    runId: runIdSchema,
  }),
  z.strictObject({
    type: z.literal("schedule"),
    scheduleId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal("system"),
  }),
]);
export type TeammateRequester = z.infer<typeof teammateRequesterSchema>;

/** Who may receive a Teammate's output. */
export const teammateAudienceSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("company"),
  }),
  z.strictObject({
    type: z.literal("team"),
    teamId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal("person"),
    userId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal("external"),
    addresses: z.array(z.email().max(254)).min(1).max(20),
    policy: externalDisclosurePolicySchema,
  }),
]);
export type TeammateAudience = z.infer<typeof teammateAudienceSchema>;

/** The two enforceable trust modes for an autonomous Teammate. */
export const teammateTrustModeSchema = z.enum([
  "asks_first",
  "does_it_then_tells_you",
]);
export type TeammateTrustMode = z.infer<typeof teammateTrustModeSchema>;

/**
 * Autonomous capability context carried on signed Connect capabilities.
 * Monotonically fenced by `generation` and bound to a single `proposalHash`.
 */
export const autonomousContextSchema = z.strictObject({
  principal: z.strictObject({
    id: teammateIdSchema,
    sponsor: identifierSchema,
  }),
  requester: teammateRequesterSchema,
  audience: teammateAudienceSchema,
  responsibility: identifierSchema,
  generation: z.int().positive(),
  trust: teammateTrustModeSchema,
  proposalHash: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type AutonomousContext = z.infer<typeof autonomousContextSchema>;

// ============================================================================
// 2. Two Real Enforceable Trust Modes ONLY (`asks_first` | `does_it_then_tells_you`)
// ============================================================================

/** Fixed threshold required before 1-click promotion to `does_it_then_tells_you`. */
export const trustPromotionRequirements = {
  /** Minimum consecutive clean approved sends (without rejection). */
  minCleanApprovals: 3,
  /** Maximum rejections allowed in the clean window. */
  maxRecentRejections: 0,
} as const;

/** Why a specific proposal was forced to `asks_first` even if trust is elevated. */
export const forcedAsksFirstReasonSchema = z.enum([
  "default_asks_first",
  "contested_fact",
  "external_disclosure_policy",
  "evidence_changed",
  "unverified_thread",
  "workflow_external_write",
  "auto_reply_cap",
]);
export type ForcedAsksFirstReason = z.infer<typeof forcedAsksFirstReasonSchema>;

/** Lifecycle status of a Teammate. */
export const teammateStatusSchema = z.enum(["active", "paused", "erased"]);
export type TeammateStatus = z.infer<typeof teammateStatusSchema>;

/** Whether a Teammate is currently eligible for 1-click trust promotion. */
export interface TrustEligibility {
  readonly mode: TeammateTrustMode;
  readonly eligible: boolean;
  readonly cleanApprovals: number;
  readonly requiredApprovals: number;
  readonly recentRejections: number;
  readonly blockedReason: string | null;
}

/** Computes trust promotion eligibility from a Teammate's record. */
export const evaluateTrustEligibility = ({
  status,
  trustMode,
  cleanApprovals,
  recentRejections,
}: {
  status: TeammateStatus;
  trustMode: TeammateTrustMode;
  cleanApprovals: number;
  recentRejections: number;
}): TrustEligibility => {
  const requiredApprovals = trustPromotionRequirements.minCleanApprovals;
  if (status !== "active") {
    return {
      mode: trustMode,
      eligible: false,
      cleanApprovals,
      requiredApprovals,
      recentRejections,
      blockedReason: "Teammate must be active before promoting trust.",
    };
  }
  if (trustMode === "does_it_then_tells_you") {
    return {
      mode: trustMode,
      eligible: false,
      cleanApprovals,
      requiredApprovals,
      recentRejections,
      blockedReason: null,
    };
  }
  if (recentRejections > trustPromotionRequirements.maxRecentRejections) {
    return {
      mode: trustMode,
      eligible: false,
      cleanApprovals,
      requiredApprovals,
      recentRejections,
      blockedReason: "Recent dismissed drafts reset promotion eligibility.",
    };
  }
  if (cleanApprovals < requiredApprovals) {
    const remaining = requiredApprovals - cleanApprovals;
    return {
      mode: trustMode,
      eligible: false,
      cleanApprovals,
      requiredApprovals,
      recentRejections,
      blockedReason: `Approve ${String(remaining)} more draft${remaining === 1 ? "" : "s"} cleanly before promoting.`,
    };
  }
  return {
    mode: trustMode,
    eligible: true,
    cleanApprovals,
    requiredApprovals,
    recentRejections,
    blockedReason: null,
  };
};

// ============================================================================
// 3. Proposals, Evidence, Exact Hash Binding, Mailbox & History
// ============================================================================

/** Canonical SHA-256 digest of any JSON-serializable proposal or effect payload. */
export const proposalHash = async (value: Json): Promise<string> =>
  await sha256Hex(canonicalJson(value));

/** One company-readable Brain fact or passage cited by a Teammate draft. */
export const citedBrainFactSchema = z.strictObject({
  id: z.string().min(1).max(256),
  kind: z.enum(["memory", "passage"]),
  source: z.string().min(1).max(512),
  version: z.int().nonnegative(),
  statement: z.string().min(1).max(2000),
  contested: z.boolean(),
  about: z.string().max(256).optional(),
  attribute: z.string().max(256).optional(),
});
export type CitedBrainFact = z.infer<typeof citedBrainFactSchema>;

/** One real free calendar slot read from an explicitly granted calendar connection. */
export const proposedCalendarSlotSchema = z.strictObject({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  local: z.string().min(1).max(160),
  connectionId: identifierSchema,
});
export type ProposedCalendarSlot = z.infer<typeof proposedCalendarSlotSchema>;

/** Snapshot of evidence assembled inside `ExecutionEnvelope` for a draft. */
export const teammateDraftEvidenceSchema = z.strictObject({
  citedFacts: z.array(citedBrainFactSchema).max(50),
  hasContestedFacts: z.boolean(),
  contestedSummaries: z.array(z.string().max(500)).max(20),
  calendarSlots: z.array(proposedCalendarSlotSchema).max(12),
  playbookSkillName: z.string().min(1).max(128),
  playbookVersion: z.int().nonnegative(),
  threadMessageCount: z.int().nonnegative(),
  threadMessageIds: z.array(z.string().max(256)).max(100),
  externalRecipient: z.boolean(),
  evidenceHash: z.string().regex(/^[0-9a-f]{64}$/u),
  reasoning: z.string().max(1000).optional(),
  suggestedFollowUpDays: z.int().positive().max(30).nullable().optional(),
});
export type TeammateDraftEvidence = z.infer<typeof teammateDraftEvidenceSchema>;

/** Lifecycle states of an AgentOffice proposal. */
export const teammateProposalStatusSchema = z.enum([
  "pending",
  "approved",
  "sending",
  "sent",
  "dismissed",
  "invalidated",
  "failed",
  "unknown_outcome",
]);
export type TeammateProposalStatus = z.infer<
  typeof teammateProposalStatusSchema
>;

/** Verified delivery receipt schema for stored receipts. */
export const teammateDeliveryReceiptSchema = z.strictObject({
  deliveryKey: z.string(),
  messageId: z.string().nullable(),
  transport: z.enum(["cloudflare_email", "local_capture"]),
  dispatchedAt: z.string(),
  latencyMs: z.number().nullable(),
  reconciledAs: z.enum(["happened", "not_happened"]).optional(),
});
export type TeammateDeliveryReceipt = z.infer<
  typeof teammateDeliveryReceiptSchema
>;

/**
 * Exact fields bound into a proposal's cryptographic approval hash.
 * Any change to recipients, subject, body, generation, revision, or evidence
 * invalidates the prior hash.
 */
export interface ProposalHashInput {
  readonly principal: TeammateId;
  readonly sponsor: string;
  readonly generation: number;
  readonly revision: number;
  readonly recipient: string;
  readonly cc: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly threadId: string;
  readonly inReplyTo: string | null;
  readonly evidenceHash: string;
  readonly trustMode: TeammateTrustMode;
}

/** Computes the exact approval hash bound to a proposal's outgoing effect. */
export const computeProposalHash = async (
  input: ProposalHashInput
): Promise<string> =>
  await proposalHash({
    v: 2,
    principal: input.principal,
    sponsor: input.sponsor,
    generation: input.generation,
    revision: input.revision,
    recipient: input.recipient.toLowerCase(),
    cc: [...input.cc].map((address) => address.toLowerCase()).toSorted(),
    subject: input.subject,
    body: input.body,
    threadId: input.threadId,
    inReplyTo: input.inReplyTo,
    evidenceHash: input.evidenceHash,
    trustMode: input.trustMode,
  });

/** Full proposal record owned by `AgentOffice`. */
export interface TeammateProposal {
  readonly id: string;
  readonly revision: number;
  readonly generation: number;
  readonly principal: TeammateId;
  readonly sponsor: string;
  readonly requester: TeammateRequester;
  readonly audience: TeammateAudience;
  readonly status: TeammateProposalStatus;
  readonly trustMode: TeammateTrustMode;
  readonly effectiveTrustMode: TeammateTrustMode;
  readonly forcedAsksFirstReason: ForcedAsksFirstReason | null;
  readonly threadId: string;
  readonly triggerMessageId: string | null;
  readonly fromAddress: string;
  readonly recipient: string;
  readonly cc: readonly string[];
  readonly subject: string;
  readonly draftBody: string;
  readonly approvedBody: string | null;
  readonly proposalHash: string;
  readonly approvedHash: string | null;
  readonly evidence: TeammateDraftEvidence;
  readonly receipt: TeammateDeliveryReceipt | null;
  readonly failureCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly canUndo: boolean;
}

/**
 * Compact proposal payload surfaced in Home's unified Waiting feed
 * (`waiting.list()` -> `kind: "teammateProposal"`).
 */
export interface TeammateWaitingProposal {
  readonly id: string;
  readonly revision: number;
  readonly generation: number;
  readonly principal: TeammateId;
  readonly principalName: string;
  readonly principalHandle: string;
  readonly principalRole: string;
  readonly principalAddress: string;
  readonly sponsor: string;
  readonly requester: TeammateRequester;
  readonly audience: TeammateAudience;
  readonly status:
    | "pending"
    | "unknown_outcome"
    | "failed"
    | "sent_autonomously";
  readonly trustMode: TeammateTrustMode;
  readonly forcedAsksFirstReason: ForcedAsksFirstReason | null;
  readonly failureCode?: string | null;
  readonly dispatchedAt?: string | null;
  readonly threadId: string;
  readonly recipient: string;
  readonly subject: string;
  readonly draftBody: string;
  readonly proposalHash: string;
  readonly citedFacts: readonly CitedBrainFact[];
  readonly hasContestedFacts: boolean;
  readonly calendarSlots: readonly ProposedCalendarSlot[];
  readonly threadPreview: string;
  readonly threadMessageCount: number;
  readonly playbookSkillName: string;
  readonly playbookVersion: number;
  readonly createdAt: string;
  readonly canUndo: boolean;
}

export const teammateWaitingProposalSchema = z.strictObject({
  id: identifierSchema,
  revision: z.int().positive(),
  generation: z.int().positive(),
  principal: teammateIdSchema,
  principalName: z.string(),
  principalHandle: z.string(),
  principalRole: z.string(),
  principalAddress: z.email(),
  sponsor: identifierSchema,
  requester: teammateRequesterSchema,
  audience: teammateAudienceSchema,
  status: z.enum(["pending", "unknown_outcome", "failed", "sent_autonomously"]),
  trustMode: teammateTrustModeSchema,
  forcedAsksFirstReason: forcedAsksFirstReasonSchema.nullable(),
  failureCode: z.string().nullable().optional(),
  dispatchedAt: z.iso.datetime().nullable().optional(),
  threadId: z.string(),
  recipient: z.email(),
  subject: z.string(),
  draftBody: z.string(),
  proposalHash: z.string().regex(/^[0-9a-f]{64}$/u),
  citedFacts: z.array(citedBrainFactSchema),
  hasContestedFacts: z.boolean(),
  calendarSlots: z.array(proposedCalendarSlotSchema),
  threadPreview: z.string(),
  threadMessageCount: z.int().nonnegative(),
  playbookSkillName: z.string(),
  playbookVersion: z.int().nonnegative(),
  createdAt: z.iso.datetime(),
  canUndo: z.boolean(),
});

/** One message stored inside a Teammate's `AgentOffice` thread history. */
export interface TeammateThreadMessage {
  readonly id: string;
  readonly seq: number;
  readonly threadId: string;
  readonly direction: "inbound" | "outbound";
  readonly sender: string;
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly messageId: string;
  readonly inReplyTo: string | null;
  readonly badge: SenderBadge | null;
  readonly createdAt: string;
}

/** One conversation thread in a Teammate's mailbox. */
export interface TeammateThreadSummary {
  readonly threadId: string;
  readonly contact: string;
  readonly subject: string;
  readonly known: boolean;
  readonly external: boolean;
  readonly messageCount: number;
  readonly lastMessageAt: string;
  readonly preview: string;
  readonly followUpRunId: string | null;
}

/** Cursor-paged slice returned by mailbox and history queries. */
export interface TeammateCursorPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

// ============================================================================
// 4. Errors, Input Schemas & Cap'n Web RPC Surface (`session.teammates`)
// ============================================================================

/** Errors raised by the Teammates subsystem. */
export const teammateErrors = defineErrorFamily({
  "teammate.not_found": "That teammate could not be found.",
  "teammate.invalid": "Check the teammate details and try again.",
  "teammate.handle_taken":
    "That email handle is already assigned to another teammate.",
  "teammate.forbidden":
    "Only this teammate's sponsor or an organization admin can do that.",
  "teammate.paused":
    "This teammate is paused. Resume it before approving or sending.",
  "teammate.erased": "This teammate has been erased and can no longer act.",
  "teammate.stale_generation":
    "This draft expired because the teammate's settings, sponsor, or status changed. Review the latest draft instead.",
  "teammate.hash_mismatch":
    "The draft changed before approval. Reload and review the exact text before approving.",
  "teammate.not_pending": "This draft is no longer waiting for a decision.",
  "teammate.cannot_undo":
    "This decision can no longer be undone because delivery already started or the teammate changed.",
  "teammate.cannot_retry":
    "Only a definitively failed draft can be retried as a new revision.",
  "teammate.not_unknown_outcome":
    "Only a draft with an unknown delivery outcome can be reconciled.",
  "teammate.promotion_ineligible":
    "Approve more drafts cleanly before enabling autonomous delivery.",
  "teammate.evidence_changed":
    "The Brain facts or playbook this draft relied on changed. Generate a fresh draft before sending.",
  "teammate.external_blocked":
    "External email disclosure is blocked by this teammate's policy.",
  "teammate.playbook_unavailable":
    "Could not update this teammate's playbook right now. Try again in a moment.",
  "teammate.conflict":
    "This teammate changed at the same time. Reload and try again.",
  "teammate.dev_only":
    "Simulated inbound mail is available only in local development.",
});

export const teammateNameMax = 60;
export const teammateRoleMax = 120;
export const teammateDraftBodyMax = 20_000;
export const teammateInstructionMax = 4000;

/** Optional visual appearance metadata for a Teammate character. */
export const teammateLookSchema = z.strictObject({
  shape: z.string().trim().min(1).max(32),
  hue: z.string().trim().min(1).max(32),
});
export type TeammateLook = z.infer<typeof teammateLookSchema>;

/** Input to create and activate a new autonomous Teammate. */
export const createTeammateSchema = z.strictObject({
  name: z.string().trim().min(1).max(teammateNameMax),
  handle: teammateHandleSchema,
  /** Short 5-7 word role description for lists and cards. */
  role: z.string().trim().min(1).max(teammateRoleMax),
  /** Accountable human sponsor; defaults to the signed-in caller. */
  sponsorId: identifierSchema.optional(),
  externalDisclosurePolicy:
    externalDisclosurePolicySchema.default("confirm_each"),
  /** Initial markdown instructions stored in the Teammate's real Skill playbook. */
  playbookInstructions: z
    .string()
    .trim()
    .min(1)
    .max(teammateInstructionMax)
    .optional(),
  /** Explicitly granted calendar connections (never implicit sponsor calendars). */
  calendarConnectionIds: z.array(connectionIdSchema).max(5).default([]),
  /** Optional character look metadata persisted for the UI. */
  look: teammateLookSchema.optional(),
});
export type CreateTeammateInput = z.input<typeof createTeammateSchema>;

/** Input to update a Teammate's settings or transfer sponsorship (bumps generation on policy/sponsor change). */
export const updateTeammateSchema = z.strictObject({
  teammateId: teammateIdSchema,
  name: z.string().trim().min(1).max(teammateNameMax).optional(),
  role: z.string().trim().min(1).max(teammateRoleMax).optional(),
  sponsorId: identifierSchema.optional(),
  externalDisclosurePolicy: externalDisclosurePolicySchema.optional(),
  calendarConnectionIds: z.array(connectionIdSchema).max(5).optional(),
  look: teammateLookSchema.nullable().optional(),
});
export type UpdateTeammateInput = z.input<typeof updateTeammateSchema>;

/** Input to approve a pending proposal with exact hash binding. */
export const approveProposalSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
  revision: z.int().positive(),
  /** Exact SHA-256 hash of the draft text reviewed before approval. */
  proposalHash: z.string().regex(/^[0-9a-f]{64}$/u),
  /** Optional human edit; defaults to "Just this reply" without changing the playbook. */
  editedBody: z.string().trim().min(1).max(teammateDraftBodyMax).optional(),
  /** Optional explicit instruction to persist into the Teammate's real Skill playbook. */
  updatePlaybook: z
    .string()
    .trim()
    .min(1)
    .max(teammateInstructionMax)
    .optional(),
});
export type ApproveProposalInput = z.input<typeof approveProposalSchema>;

/** Input to dismiss a pending proposal. */
export const dismissProposalSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
});
export type DismissProposalInput = z.input<typeof dismissProposalSchema>;

/** Input to undo a dismissal or pre-dispatch approval. */
export const undoProposalSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
});
export type UndoProposalInput = z.input<typeof undoProposalSchema>;

/** Input to retry a definitively failed proposal (mints a fresh immutable revision). */
export const retryProposalSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
});
export type RetryProposalInput = z.input<typeof retryProposalSchema>;

/** Input to re-draft a pending, failed, or invalidated proposal with fresh evidence without penalizing trust. */
export const redraftProposalSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
});
export type RedraftProposalInput = z.input<typeof redraftProposalSchema>;

/** Input to explicitly reconcile an `unknown_outcome` delivery. */
export const reconcileUnknownOutcomeSchema = z.strictObject({
  teammateId: teammateIdSchema,
  proposalId: identifierSchema,
  generation: z.int().positive(),
  revision: z.int().positive(),
  outcome: z.enum(["happened", "not_happened"]),
});
export type ReconcileUnknownOutcomeInput = z.input<
  typeof reconcileUnknownOutcomeSchema
>;

/** Input to explicitly update a Teammate's real Skill playbook. */
export const updatePlaybookSchema = z.strictObject({
  teammateId: teammateIdSchema,
  /** New guidance appended or saved into the Teammate's Skill playbook. */
  instruction: z.string().trim().min(1).max(teammateInstructionMax),
  /** Replace the entire playbook body instead of appending a learned rule. */
  replaceBody: z.boolean().default(false),
  /** Proposal ID that prompted the playbook learning update, for audit traceability. */
  proposalId: identifierSchema.optional(),
});
export type UpdatePlaybookInput = z.input<typeof updatePlaybookSchema>;

/** Input for cursor-paged mailbox or history queries. */
export const cursorQuerySchema = z.strictObject({
  teammateId: teammateIdSchema,
  cursor: z.string().max(256).optional(),
  limit: z.int().min(1).max(100).default(25),
});
export type CursorQueryInput = z.input<typeof cursorQuerySchema>;

/** Input for Shadow-Mode rehearsal against a sample or existing thread. */
export const rehearseShadowSchema = z.strictObject({
  teammateId: teammateIdSchema,
  contact: z.email().max(254),
  subject: z.string().trim().min(1).max(300),
  message: z.string().trim().min(1).max(teammateDraftBodyMax),
  threadId: z.string().min(1).max(256).optional(),
});
export type RehearseShadowInput = z.input<typeof rehearseShadowSchema>;

/** Input to start a durable follow-up run on `WORKFLOW_RUNS` (`type: "teammate"`). */
export const startFollowUpSchema = z.strictObject({
  teammateId: teammateIdSchema,
  threadId: z.string().min(1).max(256),
  contact: z.email().max(254),
  subject: z.string().trim().min(1).max(300),
  /** Durable wait before drafting a follow-up (default: 4 days = 345_600_000 ms). */
  waitMs: z
    .int()
    .min(1000)
    .max(30 * 24 * 60 * 60 * 1000)
    .default(4 * 24 * 60 * 60 * 1000),
  /** Context describing the quote or commitment being followed up on. */
  contextNote: z.string().trim().max(2000).optional(),
});
export type StartFollowUpInput = z.input<typeof startFollowUpSchema>;

/** Input for local dev inbound mail simulation. */
export const simulateInboundSchema = z.strictObject({
  teammateId: teammateIdSchema,
  kind: z.enum(["reply", "hostile", "custom"]).default("reply"),
  from: z.email().max(254).optional(),
  subject: z.string().trim().max(300).optional(),
  body: z.string().trim().max(teammateDraftBodyMax).optional(),
  threadId: z.string().min(1).max(256).optional(),
});
export type SimulateInboundInput = z.input<typeof simulateInboundSchema>;

/** Summary of a Teammate returned in lists. */
export interface TeammateProfile {
  readonly id: TeammateId;
  readonly name: string;
  readonly handle: TeammateHandle;
  readonly role: string;
  readonly address: string;
  readonly sponsorId: string;
  readonly status: TeammateStatus;
  readonly generation: number;
  readonly trustMode: TeammateTrustMode;
  readonly trustEligibility: TrustEligibility;
  readonly externalDisclosurePolicy: ExternalDisclosurePolicy;
  readonly playbookSkillName: string;
  readonly playbookVersion: number;
  readonly calendarConnectionIds: readonly string[];
  readonly look?: TeammateLook;
  readonly pendingCount: number;
  /** True when the signed-in caller is this Teammate's sponsor or an org admin. */
  readonly canManage: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A Teammate's real Skill playbook read from the company Brain. */
export interface TeammatePlaybook {
  readonly teammateId: TeammateId;
  readonly skillName: string;
  readonly version: number;
  readonly text: string;
  readonly updatedAt: string;
}

/** Result of a Shadow-Mode rehearsal (never sends anything externally). */
export interface ShadowRehearsalResult {
  readonly teammateId: TeammateId;
  readonly generation: number;
  readonly draftBody: string;
  readonly subject: string;
  readonly effectiveTrustMode: TeammateTrustMode;
  readonly forcedAsksFirstReason: ForcedAsksFirstReason | null;
  readonly evidence: TeammateDraftEvidence;
  readonly citedFacts: readonly CitedBrainFact[];
  readonly calendarSlots: readonly ProposedCalendarSlot[];
}

/** Status of a Teammate durable follow-up run on `WORKFLOW_RUNS`. */
export interface FollowUpRunView {
  readonly id: string;
  readonly teammateId: TeammateId;
  readonly threadId: string;
  readonly contact: string;
  readonly generation: number;
  readonly status: string;
  readonly outcome: string | null;
  readonly proposalId: string | null;
  readonly waitUntil: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Result of invoking a Teammate from a Workflow step with permission intersection. */
export interface WorkflowTeammateStepResult {
  readonly teammateId: TeammateId;
  readonly proposalId: string;
  readonly status: "pending" | "sent";
  readonly effectiveTrustMode: TeammateTrustMode;
  readonly forcedAsksFirstReason: ForcedAsksFirstReason | null;
  readonly grantedIntersection: readonly string[];
  readonly requester: TeammateRequester;
  readonly audience: TeammateAudience;
  readonly draftBody: string;
  readonly proposalHash: string;
}

/** Result of triggering a simulated inbound email in local dev. */
export interface SimulatedInboundResult {
  readonly rejected: boolean;
  readonly reason: string | null;
  readonly proposal: TeammateProposal | null;
  readonly cancelledFollowUpRunId: string | null;
}

/**
 * Cap'n Web RPC surface for Teammates (`session.teammates`).
 * All reads and mutations enforce sponsor/admin authorization and generation fences.
 */
export interface TeammatesApi {
  /** Lists active and paused Teammates in the organization with pending counts. */
  list: () => Promise<TeammateProfile[]>;
  /** Reads one Teammate's full profile. */
  get: (teammateId: string) => Promise<TeammateProfile>;
  /** Creates and activates a Teammate with its managed address and real Skill playbook. */
  create: (input: CreateTeammateInput) => Promise<TeammateProfile>;
  /** Updates Teammate settings or sponsor (bumps generation on policy/sponsor change). */
  update: (input: UpdateTeammateInput) => Promise<TeammateProfile>;
  /** 1-click pause: reverts trust to `asks_first`, bumps generation, invalidates pending drafts. */
  pause: (teammateId: string) => Promise<TeammateProfile>;
  /** Resumes a paused Teammate (stays in `asks_first` until re-promoted). */
  resume: (teammateId: string) => Promise<TeammateProfile>;
  /** 1-click trust promotion to `does_it_then_tells_you` after clean approved record. */
  promoteTrust: (teammateId: string) => Promise<TeammateProfile>;
  /** 1-click trust demotion back to `asks_first`, bumping generation and invalidating pending drafts. */
  demoteTrust: (teammateId: string) => Promise<TeammateProfile>;
  /** Full GDPR erasure of a Teammate and its AgentOffice DO with tombstone guards. */
  erase: (teammateId: string) => Promise<void>;

  /** Indexed pending proposals waiting on the signed-in sponsor (powers Home Waiting feed). */
  pendingForSponsor: () => Promise<TeammateWaitingProposal[]>;
  /** Reads a single proposal in full from the Teammate's AgentOffice. */
  proposal: (
    teammateId: string,
    proposalId: string
  ) => Promise<TeammateProposal>;
  /**
   * Approves a pending proposal bound to its exact hash and generation,
   * triggering `<500ms` direct `waitUntil` dispatch.
   */
  approveProposal: (input: ApproveProposalInput) => Promise<TeammateProposal>;
  /** Dismisses a pending or failed proposal (undoable while generation is unchanged). */
  dismissProposal: (input: DismissProposalInput) => Promise<TeammateProposal>;
  /** Acknowledges a `sent_autonomously` or `failed` Home notice. */
  acknowledgeProposal: (
    input: DismissProposalInput
  ) => Promise<TeammateProposal>;
  /** Undoes a dismissed or pre-dispatch approved proposal. */
  undoProposal: (input: UndoProposalInput) => Promise<TeammateProposal>;
  /** Mints a fresh immutable revision for a definitively failed proposal. */
  retryProposal: (input: RetryProposalInput) => Promise<TeammateProposal>;
  /** Re-runs drafting with fresh Brain/Calendar/Playbook evidence without penalizing trust. */
  redraftProposal: (input: RedraftProposalInput) => Promise<TeammateProposal>;
  /** Explicitly reconciles an `unknown_outcome` external delivery. */
  reconcileUnknownOutcome: (
    input: ReconcileUnknownOutcomeInput
  ) => Promise<TeammateProposal>;

  /** Reads the Teammate's real Skill playbook from the company Brain. */
  playbook: (teammateId: string) => Promise<TeammatePlaybook>;
  /** Explicitly updates the Teammate's real Skill playbook so the next draft follows it. */
  updatePlaybook: (input: UpdatePlaybookInput) => Promise<TeammatePlaybook>;

  /** Cursor-paged conversation threads in the Teammate's mailbox. */
  mailbox: (
    input: CursorQueryInput
  ) => Promise<TeammateCursorPage<TeammateThreadSummary>>;
  /** Full chronological message history for one thread. */
  threadMessages: (
    teammateId: string,
    threadId: string
  ) => Promise<TeammateThreadMessage[]>;
  /** Cursor-paged proposal & delivery history in the Teammate's AgentOffice. */
  history: (
    input: CursorQueryInput
  ) => Promise<TeammateCursorPage<TeammateProposal>>;

  /** Shadow-Mode rehearsal: assembles real Brain + Playbook + Calendar draft without sending. */
  rehearseShadow: (
    input: RehearseShadowInput
  ) => Promise<ShadowRehearsalResult>;
  /** Starts a durable follow-up run on `WORKFLOW_RUNS` that auto-cancels on prospect reply. */
  startFollowUp: (input: StartFollowUpInput) => Promise<FollowUpRunView>;
  /** Lists active and recent follow-up runs for a Teammate. */
  followUps: (teammateId: string) => Promise<FollowUpRunView[]>;

  /** Local dev trigger: simulates an inbound email through the real ingress pipeline. */
  simulateInbound: (
    input: SimulateInboundInput
  ) => Promise<SimulatedInboundResult>;
}
