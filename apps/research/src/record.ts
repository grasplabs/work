import {
  labContactRetentionDays,
  labNoticeFor,
} from "@grasp-os/shared/interview-lab";
import type {
  AnonymousBenchmark,
  LabDetail,
  LabInvite,
  LabResult,
  LabRow,
  LabTerms,
  PersonaVersion,
} from "@grasp-os/shared/interview-lab";

import { assessmentOf } from "./assessment.ts";
import { progressStats } from "./progress.ts";
import type { LabProgress } from "./progress.ts";
import { unknownConfiguration } from "./providers.ts";

export interface StudyInterview {
  // Staff invites start pending. Public sign-ups already chose. Older links omit this flag.
  awaitingChoice?: boolean;
  // Staff can find a participant by name while the live interviewer sees only the role.
  participantName?: string;
  recordingConsent?: number;
  // Earlier optional recording removals did not end participation.
  endedWithAudioRemoval?: true;
  // Separate US processing agreement for participants on notices 6–11.
  voiceProcessingConsentAt?: number;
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
    for (const terms of [
      "optional",
      "recorded",
      "previousBenchmarked",
      "usVoice",
      "optionalTraining",
      "separateAudioDeletion",
    ] as const) {
      if (agreed(terms)) {
        return terms;
      }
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
  (record.notice ===
    labNoticeFor(record.personaVersion, "previousBenchmarked") ||
    record.notice === labNoticeFor(record.personaVersion, "usVoice") ||
    record.notice === labNoticeFor(record.personaVersion, "optionalTraining") ||
    record.notice ===
      labNoticeFor(record.personaVersion, "separateAudioDeletion") ||
    record.notice === labNoticeFor(record.personaVersion, "benchmarked"));

export const participating = (record: StudyInterview) =>
  record.state.consentAt !== null && record.notice === noticeFor(record);

export const needsVoiceConsent = (record: StudyInterview) =>
  participating(record) &&
  termsOf(record) !== "usVoice" &&
  termsOf(record) !== "optionalTraining" &&
  termsOf(record) !== "separateAudioDeletion" &&
  termsOf(record) !== "benchmarked" &&
  record.voiceProcessingConsentAt === undefined;

/** Withdrawing an agreed recording ends the interview, including an older optional opt-in. */
export const withdrawn = (record: StudyInterview) =>
  record.endedWithAudioRemoval === true ||
  (requiresRecording(record) && record.recordingConsent === undefined);

const day = 86_400_000;
export const contactWindowMs = labContactRetentionDays * day;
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
  const at = record.createdAt + contactWindowMs;
  return record.expiresAt > at && hasContact(record) ? at : null;
};

/**
 * An interview on the participant's own work can't resume once
 * its contact details are due for erasure: the interviewer would only
 * have the erased profile to greet. Its transcript stays to read,
 * withdraw from or delete. A persona's profile is fictional and stays.
 */
export const profileErased = (record: StudyInterview, now: number) =>
  record.personaVersion === undefined &&
  now >= record.createdAt + contactWindowMs;

// List rows are cached, and a delayed alarm must not extend visibility.
// The persona's fictional name replaces any private invitation name.
export const visibleRow = (row: LabRow, now: number): LabRow => {
  if (now < row.createdAt + contactWindowMs) {
    return row;
  }
  const { email: _email, ...rest } = row;
  return row.personaName === undefined
    ? { ...rest, ...anonymous }
    : { ...rest, name: row.personaName };
};

/**
 * Erases contact details only: the interview, its transcript and
 * recordings stay, and so do whether its invitation was delivered and
 * whether it went to a returning participant, which name no one.
 */
export const eraseContact = (record: StudyInterview) => {
  record.email = undefined;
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

/**
 * How its review stands: once staff revoked the link, one that isn't
 * ready never comes, and while one runs, in progress whatever is stored.
 */
const reviewStatusOf = (
  record: StudyInterview,
  reviewing: boolean
): LabDetail["reviewStatus"] => {
  if (record.revoked && record.reviewStatus !== "ready") {
    return "unavailable";
  }
  return reviewing ? "pending" : record.reviewStatus;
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
    reviewStatusOf(record, reviewing) === "pending",
    record.invite.locale
  );
};

/**
 * The delivery staff see. A send is stored as `unconfirmed` until its
 * outcome is: it may arrive whether or not the object lives to hear back.
 * It shows as `pending` only while this object is `sending` it. A stored
 * `pending` was written by an older version.
 */
export const shownDelivery = (
  delivery: LabRow["delivery"],
  sending: boolean
): LabRow["delivery"] => {
  if (delivery === undefined) {
    return undefined;
  }
  if (sending) {
    return "pending";
  }
  return delivery === "pending" ? "unconfirmed" : delivery;
};

/**
 * The revision of `rowOf`: bump it whenever a row it makes would differ,
 * and the list makes every stored row again as it next reads it.
 */
export const rowRevision = 1;

export const rowOf = (
  record: StudyInterview,
  assessment = resultsOf(record)
): LabRow => ({
  ...record.invite,
  ...(record.awaitingChoice === true && { awaitingChoice: true }),
  name: record.participantName ?? record.invite.name,
  metrics: record.metrics,
  recordingRequired: requiresRecording(record),
  recordedMs: record.recordedMs,
  ...(record.email !== undefined && { email: record.email }),
  ...(record.delivery !== undefined && { delivery: record.delivery }),
  ...(record.returning !== undefined && { returning: record.returning }),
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
  reviewing = false,
  sending = false
): LabDetail => {
  const assessment = resultsOf(record, reviewing);
  const row = rowOf(record, assessment);
  const delivery = shownDelivery(row.delivery, sending);
  return {
    access,
    ...row,
    ...(delivery !== undefined && { delivery }),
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
    reviewStatus: reviewStatusOf(record, reviewing),
  };
};

// Exact times could single an interview out among the few of a month:
// durations count in ten-second steps, the interviewer's response time,
// a matter of seconds, in whole seconds.
const roundTo = (step: number) => (ms: number) => Math.round(ms / step) * step;
const toTenSeconds = roundTo(10_000);
const toSecond = roundTo(1000);

/**
 * `benchmark` with its durations rounded to ten seconds, its response time
 * to a second: a benchmark as this lab keeps it.
 */
const coarseBenchmark = (
  benchmark: AnonymousBenchmark
): AnonymousBenchmark => ({
  ...benchmark,
  durationMs: toTenSeconds(benchmark.durationMs),
  metrics: benchmark.metrics && {
    ...benchmark.metrics,
    participantMs: toTenSeconds(benchmark.metrics.participantMs),
    interviewerMs: toTenSeconds(benchmark.metrics.interviewerMs),
    silenceMs: toTenSeconds(benchmark.metrics.silenceMs),
    overlapMs: toTenSeconds(benchmark.metrics.overlapMs),
    responseMs: toSecond(benchmark.metrics.responseMs),
  },
});

/**
 * What an expired interview leaves for comparisons, only when it was
 * completed under the "benchmarked" terms and never revoked or withdrawn,
 * coarsened (`coarseBenchmark`).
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
  return coarseBenchmark({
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
    durationMs: row.durationMs,
    review: row.review,
    roleReview: row.roleReview,
    metrics: row.metrics,
    month: new Date(record.createdAt).toISOString().slice(0, 7),
  });
};

/** What staff see for an interview that is gone, or can't do this. */
export const unavailable: LabResult = {
  type: "error",
  message: "This interview is no longer available.",
};
