import { labNoticeFor } from "@grasp-os/shared/interview-lab";
import type {
  LabDetail,
  LabInvite,
  LabRow,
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

// Only an accepted optional notice carries forward its original terms.
// Opening an invitation before the change did not establish consent.
export const requiresRecording = (record: StudyInterview) =>
  record.state.consentAt === null ||
  record.notice !== labNoticeFor(record.personaVersion);

export const noticeFor = (record: StudyInterview) =>
  labNoticeFor(record.personaVersion, requiresRecording(record));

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
