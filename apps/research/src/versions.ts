import {
  agentRetentionDays,
  interviewerVersionInputSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  AgentPrivacy,
  InterviewerVersion,
  InterviewerVersionInput,
} from "@grasp-os/shared/interview-lab";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { interviewerVersions } from "./db/schema.ts";
import { matchesVersion, readElevenLabsAgents } from "./providers.ts";
import type { Settings } from "./settings.ts";

// A legacy agent ID alone cannot establish what participants would hear.
export const verifiable = (version: InterviewerVersion) =>
  ![
    version.model,
    version.voice,
    version.promptVersion,
    version.conversationSettings,
  ].includes("unspecified");

export interface ProviderPin {
  providerVersionId: string | null;
  zeroRetentionMode: boolean;
}

type StoredVersion = InterviewerVersion &
  Pick<
    typeof interviewerVersions.$inferSelect,
    "providerVersionId" | "zeroRetentionMode"
  >;

export const respectsPrivacy = (
  agent: AgentPrivacy,
  version: StoredVersion
) => {
  const days = agentRetentionDays(agent);
  return (
    days !== null &&
    days <= version.providerRetentionDays &&
    (version.zeroRetentionMode !== true || agent.zeroRetentionMode)
  );
};

// Check current privacy even when requesting an older revision. Only staff
// receive the explanation, never a participant.
export const checkedAgent = async (
  config: Pick<Settings, "LAB_ELEVENLABS_KEY">,
  version: StoredVersion
) => {
  const command = { action: "inspectAgent", agentId: version.agentId } as const;
  const live = await readElevenLabsAgents(config, command);
  const pinned = version.providerVersionId;
  const read =
    live.type === "agent" &&
    respectsPrivacy(live.agent, version) &&
    pinned !== null &&
    live.versionId !== pinned
      ? await readElevenLabsAgents(config, command, pinned)
      : live;
  if (read.type !== "agent") {
    console.error("research.agent_unavailable");
    return {
      type: "error" as const,
      message:
        "Couldn’t verify this interviewer with ElevenLabs. Check the agent and try again.",
    };
  }
  if (!respectsPrivacy(read.agent, version)) {
    console.error("research.agent_privacy");
    return {
      type: "error" as const,
      message:
        "Restore the interviewer’s recording and retention settings in ElevenLabs before inviting participants.",
    };
  }
  if (
    (pinned !== null && read.versionId !== pinned) ||
    !matchesVersion(read.agent, version.agentId, version)
  ) {
    console.error("research.agent_changed");
    return {
      type: "error" as const,
      message:
        "This interviewer changed in ElevenLabs. Restore the saved settings for existing links or add a new version for new invitations.",
    };
  }
  return read;
};

// The table's check holds provider recording off on every row.
const versionOf = ({
  providerRecordingOff: _off,
  zeroRetentionMode: _mode,
  providerVersionId: _id,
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
  get(label: string): StoredVersion | undefined {
    const row = this.#db
      .select()
      .from(interviewerVersions)
      .where(eq(interviewerVersions.label, label))
      .get();
    return (
      row && {
        ...versionOf(row),
        providerVersionId: row.providerVersionId,
        zeroRetentionMode: row.zeroRetentionMode,
      }
    );
  }

  /** The labels new invitations and sign-ups may use. */
  current(): Set<string> {
    return new Set(
      this.list()
        .filter((version) => version.archivedAt === null && verifiable(version))
        .map(({ label }) => label)
    );
  }

  /**
   * Adds `input` under its label, unless a version already has it. Checks
   * `input` again, whoever parsed it: a version never runs client
   * interviews' agent or one that isn't an agent ID.
   */
  add(
    input: InterviewerVersionInput,
    staff: string,
    now: number,
    provider: ProviderPin
  ) {
    const version = interviewerVersionInputSchema.parse(input);
    return (
      this.#db
        .insert(interviewerVersions)
        .values({ ...version, ...provider, createdAt: now, createdBy: staff })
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
