import type { LabInvite, LabRow } from "@grasp-os/shared/interview-lab";
import {
  approvalOf,
  approvedFactsSchema,
  erasedFact,
  factRevision,
  interviewErrors,
  interviewLimits,
  interviewSaveSchema,
  readBackOrder,
} from "@grasp-os/shared/interview-links";
import type {
  ApprovedFact,
  InterviewApproval,
  InterviewProgress,
  InterviewSave,
  InterviewSaved,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import {
  bringsBack,
  goesOnFromKept,
  receiptOf,
} from "@grasp-os/shared/interview-saves";

export interface LabProgress {
  progress: InterviewProgress | null;
  version: number;
  consentAt: number | null;
  completedAt: number | null;
  feedback: string | null;
  lineTimes: (number | null)[];
  page: NonNullable<InterviewSave["page"]> | null;
  receipts: Record<string, string>;
  /** Distinct current facts edited, taken out or added during read-back. */
  corrected: string[];
}

export const emptyProgress = (): LabProgress => ({
  progress: null,
  version: 0,
  consentAt: null,
  completedAt: null,
  feedback: null,
  lineTimes: [],
  page: null,
  receipts: {},
  corrected: [],
});

// Rating and read-back saves can arrive while a grading request is in
// flight. Only changes to the material being evaluated invalidate it.
export const reviewInput = ({ progress, corrected }: LabProgress) =>
  JSON.stringify([
    progress?.phase,
    progress?.lines,
    progress?.person,
    corrected,
    progress?.facts.map(({ id, text, out, agreed, pin }) => [
      id,
      text,
      out,
      agreed,
      pin,
    ]),
  ]);

export const sessionOf = (
  state: LabProgress,
  invite: LabInvite,
  expiresAt: number
): InterviewSession => ({
  state: "open",
  name: invite.name.split(/\s+/u)[0] ?? "",
  team: invite.team,
  company: invite.company,
  lead: null,
  kind: invite.kind,
  closes: new Date(expiresAt).toISOString().slice(0, 10),
  closed: false,
  reminds: false,
  readOnly: false,
  withdrawn: false,
  removing: false,
  progress: state.progress,
  feedback: state.feedback,
  version: state.version,
});

export const approveProgress = async (
  state: LabProgress,
  facts: ApprovedFact[],
  now: number
): Promise<InterviewApproval> => {
  const parsed = approvedFactsSchema.safeParse(facts);
  if (!parsed.success) {
    throw interviewErrors.create("interview.invalid");
  }
  const { progress, version } = state;
  const standing = new Map(
    progress?.facts.filter((fact) => !fact.out).map((fact) => [fact.id, fact])
  );
  const matches = await Promise.all(
    parsed.data.map(async ({ id, revision }) => {
      const fact = standing.get(id);
      return fact && (await factRevision(fact)) === revision ? fact : null;
    })
  );
  if (matches.includes(null)) {
    return { approved: false, version, progress };
  }
  const receipt = await receiptOf(parsed.data);
  const at = state.receipts[receipt] ?? new Date(now).toISOString();
  // Keep a full read-back's worth of retry receipts even if the participant
  // approves one fact at a time, the latest used last: a retried batch
  // stays while new ones push the oldest out, so the record never grows.
  state.receipts = Object.fromEntries(
    [
      ...Object.entries(state.receipts).filter(([key]) => key !== receipt),
      [receipt, at] as const,
    ].slice(-interviewLimits.facts)
  );
  for (const fact of matches) {
    if (fact) {
      fact.agreed = true;
    }
  }
  return { approved: true, receipt, at };
};

/** Approves the facts of a save just kept that it says they agreed to (`InterviewSave.agreed`). */
const approveAgreed = async (
  state: LabProgress,
  agreed: readonly string[] | undefined,
  now: number
): Promise<void> => {
  const facts =
    state.progress === null || agreed === undefined
      ? []
      : await approvalOf(state.progress, agreed);
  if (facts.length > 0) {
    await approveProgress(state, facts, now);
  }
};

export const saveProgress = async (
  state: LabProgress,
  save: InterviewSave,
  now: number
): Promise<InterviewSaved> => {
  const parsed = interviewSaveSchema.safeParse(save);
  if (!parsed.success) {
    throw interviewErrors.create("interview.invalid");
  }
  const { agreed, page, version, progress } = parsed.data;
  const held = state.progress;
  // The lab's version moves only with a save, so its page made the one kept.
  const kept = {
    version: state.version,
    savedByPage: state.page?.id ?? null,
    savedPageSave: state.page?.save ?? null,
    savedVersion: state.version,
  };
  if (
    !goesOnFromKept(kept, version, page) ||
    (held && bringsBack(held, progress))
  ) {
    return { saved: false, version: state.version, progress: held };
  }

  const previous = new Map(held?.facts.map((fact) => [fact.id, fact]));
  const corrected = new Set(state.corrected);
  // Voice notes can add a fact during the spoken read-back without a page pin.
  const readingBack =
    held?.phase === "readback" ||
    held?.wants === "readback" ||
    progress.phase === "readback" ||
    progress.wants === "readback";

  progress.facts = await Promise.all(
    progress.facts.map(async ({ agreed: _agreed, ...fact }) => {
      const before = previous.get(fact.id);
      if (
        fact.out ||
        fact.pin !== undefined ||
        (!before && readingBack) ||
        (before && (before.text !== fact.text || before.record !== fact.record))
      ) {
        corrected.add(fact.id);
      }
      if (fact.out && progress.person === "completed") {
        return erasedFact(fact);
      }
      // Trust only the last saved approval. Dropping a fact, editing it or
      // taking it out ends that approval, even if its old text later returns.
      if (
        before?.agreed &&
        !fact.out &&
        (await factRevision(before)) === (await factRevision(fact))
      ) {
        return { ...fact, agreed: true as const };
      }
      return fact;
    })
  );
  progress.told = state.consentAt !== null;
  if (progress.readBack !== readBackOrder) {
    progress.readBack = readBackOrder;
    progress.confirmed = 0;
  }
  state.corrected = progress.facts
    .filter((fact) => corrected.has(fact.id))
    .map((fact) => fact.id);
  state.lineTimes = progress.lines.map((line, index) =>
    line.removed ? null : (state.lineTimes[index] ?? now)
  );
  if (progress.person === "completed") {
    state.completedAt ??= now;
  }
  state.progress = progress;
  state.page = page ?? null;
  state.version += 1;
  await approveAgreed(state, agreed, now);
  return { saved: true, version: state.version };
};

export const progressStats = ({
  progress,
  corrected,
}: LabProgress): Pick<
  LabRow,
  "durationMs" | "turns" | "facts" | "rating" | "corrections"
> => ({
  durationMs:
    progress?.seenAt === undefined || progress.startedAt === null
      ? 0
      : Math.max(
          0,
          progress.seenAt - progress.startedAt - (progress.awayMs ?? 0)
        ),
  turns:
    progress?.lines.filter((line) => line.from === "person" && !line.removed)
      .length ?? 0,
  facts: progress?.facts.filter((fact) => !fact.out).length ?? 0,
  rating: progress?.rating ?? null,
  corrections: corrected.length,
});
