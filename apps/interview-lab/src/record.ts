import type {
  LabDetail,
  LabInvite,
  LabRow,
} from "@grasp-os/shared/interview-lab";

import { progressStats } from "./progress.ts";
import type { LabProgress } from "./progress.ts";

export interface StudyInterview {
  id: string;
  invite: LabInvite;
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
  voice: { pass: string; until: number } | null;
  voiceStarts: number;
  speechCharacters: number;
}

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

export const rowOf = (record: StudyInterview): LabRow => ({
  ...record.invite,
  id: record.id,
  createdAt: record.createdAt,
  expiresAt: record.expiresAt,
  status: statusOf(record),
  completedAt: record.state.completedAt,
  review: record.review,
  ...progressStats(record.state),
});

export const detailOf = (
  record: StudyInterview,
  access: LabDetail["access"]
): LabDetail => ({
  access,
  ...rowOf(record),
  build: record.build,
  grader: record.grader,
  agent: record.agent,
  consentAt: record.state.consentAt,
  progress: record.state.progress,
  feedback: record.state.feedback,
  notes: record.notes,
  lineTimes: record.state.lineTimes,
  corrected: record.state.corrected,
  findings: record.findings,
  reviewStatus: record.reviewStatus,
});
