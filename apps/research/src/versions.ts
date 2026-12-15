import { interviewerVersionInputSchema } from "@grasp-os/shared/interview-lab";
import type {
  InterviewerVersion,
  InterviewerVersionInput,
} from "@grasp-os/shared/interview-lab";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { interviewerVersions } from "./db/schema.ts";

// The table's check holds provider recording off on every row.
const versionOf = ({
  providerRecordingOff: _off,
  ...version
}: typeof interviewerVersions.$inferSelect): InterviewerVersion => ({
  ...version,
  providerRecordingOff: true,
});

/**
 * The interviewer versions staff added in the admin, by label. A version
 * never changes once added: a new prompt, model, voice or setting is a new
 * version under a new label, so every interview issued with a label was
 * held with exactly what it names, and results stay comparable. Archiving
 * stops new invitations and sign-ups from getting it; interviews already
 * issued with it go on, and their results and reviews stay.
 */
export class InterviewerVersions {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** Every version, archived ones too, oldest first. */
  list(): InterviewerVersion[] {
    return this.#db
      .select()
      .from(interviewerVersions)
      .orderBy(
        asc(interviewerVersions.createdAt),
        asc(interviewerVersions.label)
      )
      .all()
      .map(versionOf);
  }

  /** The version `label` names, archived or not. */
  get(label: string): InterviewerVersion | undefined {
    const row = this.#db
      .select()
      .from(interviewerVersions)
      .where(eq(interviewerVersions.label, label))
      .get();
    return row && versionOf(row);
  }

  /** The labels new invitations and sign-ups may use. */
  current(): Set<string> {
    return new Set(
      this.#db
        .select({ label: interviewerVersions.label })
        .from(interviewerVersions)
        .where(isNull(interviewerVersions.archivedAt))
        .all()
        .map(({ label }) => label)
    );
  }

  /**
   * Adds `input` under its label, unless a version already has it. Checks
   * `input` again, whoever parsed it: a version never runs client
   * interviews' agent or one that isn't an agent ID.
   */
  add(input: InterviewerVersionInput, staff: string, now: number) {
    const version = interviewerVersionInputSchema.parse(input);
    return (
      this.#db
        .insert(interviewerVersions)
        .values({ ...version, createdAt: now, createdBy: staff })
        .onConflictDoNothing()
        .returning({ label: interviewerVersions.label })
        .get() !== undefined
    );
  }

  /** Archives `label`, unless it is missing or archived already. */
  archive(label: string, staff: string, now: number) {
    return (
      this.#db
        .update(interviewerVersions)
        .set({ archivedAt: now, archivedBy: staff })
        .where(
          and(
            eq(interviewerVersions.label, label),
            isNull(interviewerVersions.archivedAt)
          )
        )
        .returning({ label: interviewerVersions.label })
        .get() !== undefined
    );
  }
}
