import {
  labContactRetentionDays,
  labNoticeFor,
} from "@grasp-os/shared/interview-lab";
import type {
  AnonymousBenchmark,
  LabDetail,
  LabInvite,
  LabRow,
  LabTerms,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";

import { assessmentOf } from "./assessment.ts";
import { progressStats } from "./progress.ts";
import type { LabProgress } from "./progress.ts";
import { unknownConfiguration } from "./providers.ts";

export interface StudyInterview {
  // Staff can find a participant by name while the live interviewer sees only the role.
  participantName?: string;
  recordingConsent?: number;
  recordedMs?: number;
  finalUpload?: { pass: string; until: number };
  metrics?: LabRow["metrics"];
  configuration?: LabDetail["configuration"];
  id: string;
  invite: LabInvite;
  personaVersion?: PersonaVersion;
  discovered?: number[];
  roleReview?: LabRow["roleReview"];
  email?: string;
  delivery?: LabRow["delivery"];
  returning?: boolean;
  message?: string;
  agent: string;
  build: string;
  createdAt: number;
  expiresAt: number;
  invitation: string | null;
  session: string | null;
  revoked: boolean;
  notice: number | null;
  state: LabProgress;
  notes: LabDetail["notes"];
  review: LabDetail["review"];
  grader: string | null;
  findings: LabDetail["findings"];
  reviewStatus: LabDetail["reviewStatus"];
  reviewAt: number | null;
  reviewAttempts: number;
  voice: { pass: string; until: number; deadline: number } | null;
  voiceStarts: number;
  speechCharacters: number;
}

// An accepted earlier notice carries forward its original terms. Opening
// an invitation before a change did not establish consent.
const termsOf = (record: StudyInterview): LabTerms => {
  const agreed = (terms: LabTerms) =>
    record.notice === labNoticeFor(record.personaVersion, terms);
  if (record.state.consentAt !== null) {
    if (agreed("optional")) {
      return "optional";
    }
    if (agreed("recorded")) {
      return "recorded";
    }
  }
  return "benchmarked";
};

export const requiresRecording = (record: StudyInterview) =>
  termsOf(record) !== "optional";

export const noticeFor = (record: StudyInterview) =>
  labNoticeFor(record.personaVersion, termsOf(record));

/** Only the participants who agreed to it leave anonymous statistics behind. */
export const retainsAnonymousStats = (record: StudyInterview) =>
  record.state.consentAt !== null &&
  record.notice === labNoticeFor(record.personaVersion, "benchmarked");

/** A required recording taken back ends the interview: nothing of it changes after. */
export const withdrawn = (record: StudyInterview) =>
  requiresRecording(record) && record.recordingConsent === undefined;

const day = 86_400_000;
// Who the participant is, rather than the role they play: their address,
// staff's message to them, their name, and on their own work its profile.
// A persona's profile is fictional and stays.
const profileKeys = ["name", "company", "team", "title"] as const;
const anonymous = {
  name: "Participant",
  company: "",
  team: "",
  title: "",
} satisfies Pick<LabInvite, (typeof profileKeys)[number]>;
const hasContact = (record: StudyInterview) =>
  record.email !== undefined ||
  record.message !== undefined ||
  record.participantName !== undefined ||
  (record.personaVersion === undefined &&
    profileKeys.some((key) => record.invite[key] !== anonymous[key]));

/** When the interview's contact details are erased, if it outlives them and still has any. */
export const contactExpiresAt = (record: StudyInterview) => {
  const at = record.createdAt + labContactRetentionDays * day;
  return record.expiresAt > at && hasContact(record) ? at : null;
};

/**
 * An unfinished interview on the participant's own work can't go on once
 * its contact details are due for erasure: the interviewer would only
 * have the erased profile to greet. Its transcript stays to read,
 * withdraw from or delete. A persona's profile is fictional and stays.
 */
export const profileErased = (record: StudyInterview, now: number) =>
  record.personaVersion === undefined &&
  record.state.completedAt === null &&
  now >= record.createdAt + labContactRetentionDays * day;

/** Erases contact details only: the interview, its transcript and recordings stay. */
export const eraseContact = (record: StudyInterview) => {
  record.email = undefined;
  record.delivery = undefined;
  record.returning = undefined;
  record.message = undefined;
  record.participantName = undefined;
  if (record.personaVersion === undefined) {
    record.invite = { ...record.invite, ...anonymous };
  }
};

const statusOf = (record: StudyInterview): LabRow["status"] => {
  if (record.revoked) {
    return "revoked";
  }
  if (record.state.completedAt !== null) {
    return "completed";
  }
  if (record.state.consentAt !== null) {
    return "started";
  }
  return record.session === null ? "invited" : "opened";
};

export const resultsOf = (record: StudyInterview, reviewing = false) => {
  const { progress } = record.state;
  if (progress?.person !== "completed") {
    return null;
  }
  return assessmentOf(
    progress,
    record.personaVersion,
    record.reviewStatus === "ready" ? record.discovered : undefined,
    reviewing || record.reviewStatus === "pending",
    record.invite.locale
  );
};

export const rowOf = (
  record: StudyInterview,
  assessment = resultsOf(record)
): LabRow => ({
  ...record.invite,
  name: record.participantName ?? record.invite.name,
  metrics: record.metrics,
  recordingRequired: requiresRecording(record),
  recordedMs: record.recordedMs,
  ...(record.email !== undefined && {
    email: record.email,
    delivery: record.delivery,
    returning: record.returning,
  }),
  ...(record.personaVersion && { personaName: record.personaVersion.name }),
  score: assessment?.score ?? undefined,
  ...(assessment?.weightedScore !== undefined && {
    weightedScore: assessment.weightedScore,
    roleReview: record.roleReview,
  }),
  id: record.id,
  createdAt: record.createdAt,
  expiresAt: record.expiresAt,
  status: statusOf(record),
  completedAt: record.state.completedAt,
  review: record.reviewStatus === "ready" ? record.review : null,
  ...progressStats(record.state),
});

export const detailOf = (
  record: StudyInterview,
  access: LabDetail["access"],
  reviewing = false
): LabDetail => {
  const assessment = resultsOf(record, reviewing);
  return {
    access,
    ...rowOf(record, assessment),
    personaVersion: record.personaVersion,
    assessment: assessment ?? undefined,
    build: record.build,
    grader: record.reviewStatus === "ready" ? record.grader : null,
    agent: record.agent,
    configuration: record.configuration ?? unknownConfiguration,
    consentAt: record.state.consentAt,
    progress: record.state.progress,
    feedback: record.state.feedback,
    notes: record.notes,
    lineTimes: record.state.lineTimes,
    corrected: record.state.corrected,
    findings: record.reviewStatus === "ready" ? record.findings : [],
    reviewStatus: reviewing ? "pending" : record.reviewStatus,
  };
};

// Exact milliseconds could single an interview out; whole seconds do not.
const toSecond = (ms: number) => Math.round(ms / 1000) * 1000;

/**
 * What an expired interview leaves for comparisons, only when it was
 * completed under the "benchmarked" terms and never revoked or withdrawn.
 * Its times are rounded to whole seconds.
 */
export const benchmarkOf = (
  record: StudyInterview
): AnonymousBenchmark | null => {
  if (
    record.state.completedAt === null ||
    record.revoked ||
    withdrawn(record) ||
    !retainsAnonymousStats(record)
  ) {
    return null;
  }
  const row = rowOf(record);
  return {
    version: row.version,
    locale: row.locale,
    kind: row.kind,
    persona: row.persona,
    personaName: row.personaName,
    score: row.score,
    weightedScore: row.weightedScore,
    rating: row.rating,
    facts: row.facts,
    corrections: row.corrections,
    durationMs: toSecond(row.durationMs),
    review: row.review,
    roleReview: row.roleReview,
    metrics: row.metrics && {
      ...row.metrics,
      participantMs: toSecond(row.metrics.participantMs),
      interviewerMs: toSecond(row.metrics.interviewerMs),
      silenceMs: toSecond(row.metrics.silenceMs),
      overlapMs: toSecond(row.metrics.overlapMs),
      responseMs: toSecond(row.metrics.responseMs),
    },
    month: new Date(record.createdAt).toISOString().slice(0, 7),
  };
};
