import { randomToken, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import {
  agentPrivacyProblem,
  agentVersionInput,
  interviewChoiceSchema,
  labNoticeFor,
  researchMetricsSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  AnonymousBenchmark,
  InterviewChoice,
  LabCommand,
  LabSession,
  PublicEnrollment,
  ResearchCatalog,
  LabResult,
} from "@grasp-os/shared/interview-lab";
import {
  approvedFactsSchema,
  interviewErrors,
  interviewFeedbackSchema,
  interviewSaveSchema,
} from "@grasp-os/shared/interview-links";
import { voiceOpenSchema } from "@grasp-os/shared/interview-voice";
import { DurableObject } from "cloudflare:workers";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { z } from "zod";

import { AccessLog } from "./access-log.ts";
import { ResearchAudio } from "./audio.ts";
import type { Upload } from "./audio.ts";
import { ResearchCatalogStore, personaProfile } from "./catalog.ts";
import migrations from "./db/migrations/migrations.js";
import { benchmarks } from "./db/schema.ts";
import { InterviewStore } from "./interviews.ts";
import {
  Invitations,
  enrollmentConfig,
  invitationSetup,
} from "./invitations.ts";
import {
  approveProgress,
  reviewInput,
  saveProgress,
  sessionOf,
} from "./progress.ts";
import {
  joinInterview,
  matchesVersion,
  readElevenLabsAgents,
  rubricFor,
  unknownConfiguration,
} from "./providers.ts";
import {
  detailOf,
  needsVoiceConsent,
  noticeFor,
  participating,
  profileErased,
  requiresRecording,
  resultsOf,
  unavailable,
  withdrawn,
} from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { voiceConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { Upkeep } from "./upkeep.ts";
import {
  InterviewerVersions,
  checkedAgent,
  respectsPrivacy,
  verifiable,
} from "./versions.ts";
import type { ProviderPin } from "./versions.ts";

// The study belongs to Grasp alone. One small SQLite object owns its
// interviews, interviewer versions, personas and staff access log
// (src/db/schema.ts). No customer store or service binding.
// - A forwarded URL is a credential until first use. Claim only on a POST
//   after a person presses Open. Keep only the hashes and replace the invite
//   with that browser's session in the same synchronous write.
// - Re-check the session and expiry on every operation. Time alone denies
//   access even when the alarm has yet to delete the interview.
// - Save and approval hash facts locally under the input gate. Never hold
//   that gate on a provider. Charge before asking one and check again on
//   return so revocation, erasure and newer saves always win.
// - The browser can lie about duration, completion and closing the call.
//   Budget issued credentials and spoken text, not its reports. No audio,
//   tokens, interview content or provider errors go into logs.
const day = 86_400_000;
const pageSize = 100;
// Allow missed 30s heartbeats and a recording retry after two minutes.
// Neither activity nor closing a call can extend its one-hour deadline.
const voiceLease = 150_000;
const voiceLimit = 3_600_000;
const voiceStartLimit = 8;
const activeVoice = ({ voice }: StudyInterview, now: number) =>
  voice && voice.until > now && voice.deadline > now ? voice : null;
const renewVoice = (record: StudyInterview, pass: string, now: number) => {
  const voice = activeVoice(record, now);
  if (voice?.pass !== pass) {
    return false;
  }
  voice.until = Math.min(now + voiceLease, voice.deadline);
  return true;
};
const clearTraining = (record: StudyInterview) => {
  if (record.configuration) {
    record.configuration.trainingAllowed = false;
  }
};
const clearReview = (record: StudyInterview) => {
  record.review = null;
  record.grader = null;
  record.findings = [];
  record.discovered = undefined;
  record.roleReview = undefined;
};

const retainUntil = (record: StudyInterview) =>
  record.createdAt + record.invite.retentionDays * day;

/** The interview as the page resumes it, with its last call's metrics. */
const resumed = (record: StudyInterview): LabSession => {
  const { state } = record;
  if (state.progress && record.notice !== noticeFor(record)) {
    state.progress.told = false;
  }
  return {
    ...sessionOf(state, record.invite, retainUntil(record)),
    ...(record.metrics && { metrics: record.metrics }),
  };
};

const interviewFailure = (error: unknown) =>
  error instanceof Error ? error : new Error("Interview unavailable");

const noInterview = () => interviewErrors.create("interview.closed");

const refuseWithdrawn = (record: StudyInterview) => {
  if (withdrawn(record)) {
    throw interviewErrors.create("interview.withdrawn");
  }
};

// A pre-upgrade optional recorder shuts itself off before requesting erasure.
// That client cannot keep talking or committing answers if the request fails.
const recordingProtocol = z.literal(2).optional();
const staleRecorder = (record: StudyInterview, protocol: 2 | undefined) =>
  protocol !== 2 &&
  record.recordingConsent !== undefined &&
  !requiresRecording(record);
const requireCurrentRecorder = (
  record: StudyInterview,
  protocol: 2 | undefined
) => {
  if (staleRecorder(record, protocol)) {
    throw interviewErrors.create("interview.notice_changed");
  }
};
const instruction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open") }),
  z.strictObject({
    action: z.literal("chooseInterview"),
    input: interviewChoiceSchema,
  }),
  z.strictObject({
    action: z.literal("participate"),
    input: z.int(),
    record: z.boolean().default(false),
    training: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal("agreeVoiceProcessing"),
    input: z.literal(1),
  }),
  z.strictObject({ action: z.literal("withdrawTraining") }),
  z.strictObject({
    action: z.literal("removeRecording"),
    endInterview: z.literal(true).optional(),
  }),
  z.strictObject({
    action: z.literal("save"),
    recordingProtocol,
    metrics: researchMetricsSchema.optional(),
    input: interviewSaveSchema.refine(
      ({ progress }) => progress.mode !== "type"
    ),
  }),
  z.strictObject({
    action: z.literal("approve"),
    recordingProtocol,
    input: approvedFactsSchema,
  }),
  z.strictObject({
    action: z.literal("giveFeedback"),
    input: interviewFeedbackSchema,
  }),
  z.strictObject({
    action: z.literal("openVoice"),
    recordingProtocol,
    input: voiceOpenSchema.refine(({ textOnly }) => !textOnly),
  }),
  z.strictObject({
    action: z.enum(["closeVoice", "discardVoice", "renewVoice"]),
    recordingProtocol,
    input: z.string().max(128),
  }),
  z.strictObject({ action: z.literal("withdraw") }),
  z.strictObject({ action: z.literal("delete") }),
]);
type Instruction = z.output<typeof instruction>;
// After staff revoke a link the original browser can only erase data.
// Earlier agreements also allow erasing just the audio.
const afterRevocation: ReadonlySet<Instruction["action"]> = new Set([
  "removeRecording",
  "withdraw",
  "delete",
]);

const allowsAudioDeletion = (record: StudyInterview) =>
  record.notice !== labNoticeFor(record.personaVersion, "benchmarked");

const pastVoice = (record: StudyInterview) =>
  profileErased(record, Date.now()) ||
  (participating(record) && record.recordingConsent === undefined);

const legacyAudioOption = (record: StudyInterview) =>
  record.recordingConsent !== undefined && allowsAudioDeletion(record)
    ? { separateAudioDeletion: true as const }
    : {};

export interface Participant {
  id: string;
  session: string;
}

export class InterviewLab extends DurableObject<Settings> {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #audio: ResearchAudio;
  readonly #catalog: ResearchCatalogStore;
  readonly #versions: InterviewerVersions;
  readonly #interviews: InterviewStore;
  readonly #accessLog: AccessLog;
  readonly #invitations: Invitations;
  readonly #upkeep: Upkeep;
  readonly #joining = new Set<string>();

  constructor(ctx: DurableObjectState, env: Settings) {
    super(ctx, env);
    this.#db = drizzle(ctx.storage);
    this.#audio = new ResearchAudio(this.#db);
    this.#catalog = new ResearchCatalogStore(this.#db);
    this.#versions = new InterviewerVersions(this.#db);
    this.#interviews = new InterviewStore(this.#db);
    this.#accessLog = new AccessLog(this.#db);
    this.#invitations = new Invitations(
      this.#db,
      {
        catalog: this.#catalog,
        versions: this.#versions,
        interviews: this.#interviews,
        accessLog: this.#accessLog,
      },
      {
        arm: () => {
          this.#arm();
        },
        waitUntil: (work) => {
          ctx.waitUntil(work);
        },
      }
    );
    this.#upkeep = new Upkeep(this.#db, {
      audio: this.#audio,
      interviews: this.#interviews,
      accessLog: this.#accessLog,
    });
    // Nothing reaches the object before its schema is current.
    void ctx.blockConcurrencyWhile(async () => {
      await migrate(this.#db, migrations);
      this.#catalog.seed(Date.now());
    });
  }

  /**
   * Sets the alarm for whatever comes due first, not before `floor` when
   * given. Writes nothing else.
   */
  #arm(floor = 1) {
    const due = this.#upkeep.nextDue();
    if (due !== null) {
      // 1 is the earliest time an alarm takes.
      void this.ctx.storage.setAlarm(Math.max(1, floor, due));
    }
  }

  #write(record: StudyInterview) {
    this.#interviews.write(record);
    this.#arm();
  }

  #erase(id: string) {
    this.#audio.remove(id);
    this.#interviews.erase(id);
    this.#arm();
  }

  #authorized(who: Participant, consent = true, revoked = false) {
    const record = this.#interviews.live(who.id);
    if (
      !record ||
      (record.revoked && !revoked) ||
      record.session !== who.session
    ) {
      throw noInterview();
    }
    if (consent && !participating(record)) {
      throw interviewErrors.create("interview.not_participating");
    }
    return record;
  }

  /** Makes `change`, and logs it with it, only once it is made. */
  #logged(staff: string, action: string, change: () => LabResult): LabResult {
    return this.#db.transaction(() => {
      const result = change();
      if (result.type === "done") {
        this.#log(staff, action, null);
      }
      return result;
    });
  }

  #log(staff: string, action: string, interview: string | null) {
    if (this.#accessLog.add(staff, action, interview, Date.now())) {
      this.#arm();
    }
  }

  /** The version an interview was issued with, while it still matches its pin. */
  #pinned(record: StudyInterview) {
    const version = this.#versions.get(record.invite.version);
    return version &&
      verifiable(version) &&
      matchesVersion(version, record.agent, record.configuration)
      ? version
      : undefined;
  }

  #list(staff: string, before: number | undefined): LabResult {
    if (before === undefined) {
      this.#log(staff, "list", null);
    }
    return {
      type: "list",
      ...this.#interviews.page(
        before,
        Date.now(),
        pageSize,
        this.#invitations.sending
      ),
    };
  }

  async catalog(): Promise<ResearchCatalog> {
    return await this.#invitations.catalog(this.env);
  }

  async enroll(input: PublicEnrollment, ip: string): Promise<number> {
    return await this.#invitations.enroll(this.env, input, ip);
  }

  async #research(staff: string): Promise<LabResult> {
    const [config, setup] = await Promise.all([
      enrollmentConfig(this.env),
      invitationSetup(this.env),
    ]);
    this.#log(staff, "research", null);
    return {
      type: "research",
      personas: this.#catalog.personas(),
      settings: this.#catalog.settings(),
      // Never in the order interviews expired: that could link one back.
      benchmarks: this.#db
        .select({ data: benchmarks.dataJson })
        .from(benchmarks)
        .orderBy(asc(benchmarks.dataJson))
        .all()
        .map(
          ({ data }) =>
            // SAFETY: only Upkeep writes this table, each row an
            // AnonymousBenchmark as JSON.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            JSON.parse(data) as AnonymousBenchmark
        ),
      versions: this.#versions.list(),
      invitationSetup: {
        ...setup,
        verification: config.verification,
      },
      enrollmentConfigured: config.enabled && setup.voice && setup.audio,
    };
  }

  // Re-read before the transaction. Only the provider's configuration
  // can be saved, and only if it still matches what staff selected.
  async #addVersion(
    staff: string,
    command: Extract<LabCommand, { action: "addVersion" }>
  ): Promise<LabResult> {
    const { version } = command;
    const read = await readElevenLabsAgents(this.env, {
      action: "inspectAgent",
      agentId: version.agentId,
    });
    if (read.type !== "agent") {
      return read;
    }
    const verified = agentVersionInput(version.label, read.agent);
    if (!verified) {
      return {
        type: "error",
        message:
          agentPrivacyProblem(read.agent) ??
          "Check the agent’s privacy settings in ElevenLabs.",
      };
    }
    if (
      !matchesVersion(verified, version.agentId, version) ||
      read.agent.zeroRetentionMode !== (command.zeroRetentionMode ?? false) ||
      verified.providerRetentionDays !== version.providerRetentionDays
    ) {
      return {
        type: "error",
        message:
          "The agent’s settings changed. Check again to review the latest settings.",
      };
    }
    return this.#manageVersion(staff, {
      action: "addVersion",
      version: verified,
      provider: {
        providerVersionId: read.versionId ?? null,
        zeroRetentionMode: read.agent.zeroRetentionMode,
      },
    });
  }

  #manageVersion(
    staff: string,
    command:
      | Extract<LabCommand, { action: "archiveVersion" }>
      | (Extract<LabCommand, { action: "addVersion" }> & {
          provider: ProviderPin;
        })
  ): LabResult {
    const now = Date.now();
    return this.#logged(staff, command.action, () => {
      if (command.action === "addVersion") {
        if (
          !this.#versions.add(command.version, staff, now, command.provider)
        ) {
          return {
            type: "error",
            code: "label_taken",
            message:
              "A version already has this label. Give the new configuration a label of its own.",
          };
        }
      } else {
        if (!this.#versions.archive(command.label, staff, now)) {
          return {
            type: "error",
            message: "This version is archived already or doesn't exist.",
          };
        }
        this.#catalog.retireVersion(command.label, staff, now);
      }
      return { type: "done" };
    });
  }

  async manage(staff: string, command: LabCommand): Promise<LabResult> {
    switch (command.action) {
      case "list": {
        return this.#list(staff, command.before);
      }
      case "create": {
        return await this.#invitations.create(this.env, staff, command.invite);
      }
      case "research": {
        return await this.#research(staff);
      }
      case "settings": {
        return this.#logged(staff, command.action, () =>
          this.#catalog.saveSettings(
            command.settings,
            command.expected,
            this.#versions.current(),
            staff,
            Date.now()
          )
        );
      }
      case "savePersona":
      case "archivePersona": {
        return this.#logged(staff, command.action, () =>
          this.#catalog.manage(command, Date.now())
        );
      }
      case "listAgents":
      case "inspectAgent": {
        const read = await readElevenLabsAgents(this.env, command);
        this.#log(staff, command.action, null);
        return read.type === "agent"
          ? { type: "agent", agent: read.agent }
          : read;
      }
      case "addVersion": {
        return await this.#addVersion(staff, command);
      }
      case "archiveVersion": {
        return this.#manageVersion(staff, command);
      }
      case "email": {
        return await this.#invitations.email(this.env, staff, command);
      }
      case "resend": {
        return await this.#invitations.resend(this.env, staff, command.id);
      }
      case "audio": {
        return await this.#play(staff, command.id, command.clip);
      }
      case "read":
      case "review":
      case "revoke":
      case "note":
      case "delete": {
        return this.#manageRecord(staff, command);
      }
      default: {
        return command satisfies never;
      }
    }
  }

  async #play(staff: string, id: string, clip: string): Promise<LabResult> {
    const bucket = this.env.RESEARCH_AUDIO;
    if (!bucket || this.#interviews.live(id)?.recordingConsent === undefined) {
      return unavailable;
    }
    this.#log(staff, "audio", id);
    const base64 = await this.#audio.read(bucket, id, clip).catch(() => null);
    return base64 !== null &&
      this.#interviews.live(id)?.recordingConsent !== undefined
      ? { type: "audio", base64 }
      : unavailable;
  }

  #manageRecord(
    staff: string,
    command: Extract<
      LabCommand,
      { action: "read" | "review" | "revoke" | "note" | "delete" }
    >
  ): LabResult {
    const { id, action } = command;
    const record = this.#interviews.live(id);
    if (!record) {
      return unavailable;
    }
    switch (command.action) {
      case "read": {
        this.#log(staff, action, id);
        const interview = detailOf(
          record,
          this.#accessLog.recent(id, Date.now()),
          this.#upkeep.isReviewing(id),
          this.#invitations.sending.has(id)
        );
        if (record.recordingConsent !== undefined) {
          interview.recording = {
            consentedAt: record.recordingConsent,
            clips: this.#audio.clips(id),
          };
        }
        return { type: "detail", interview };
      }
      case "revoke": {
        // The link and any call end. The participant's own browser keeps
        // its session, which can still withdraw or delete the interview.
        record.revoked = true;
        clearTraining(record);
        record.finalUpload = undefined;
        record.reviewAt = null;
        record.invitation = null;
        record.voice = null;
        break;
      }
      case "delete": {
        this.#log(staff, action, id);
        this.#erase(id);
        return { type: "done" };
      }
      case "note": {
        const { line, text } = command;
        const turn = line === null ? null : record.state.progress?.lines[line];
        if (
          record.state.consentAt === null ||
          turn === undefined ||
          turn?.removed === true
        ) {
          return unavailable;
        }
        if (record.notes.length >= 100) {
          return {
            type: "error",
            message: "This interview already has 100 notes.",
          };
        }
        record.notes.push({ line, text, at: Date.now(), author: staff });
        break;
      }
      case "review": {
        if (record.revoked) {
          return {
            type: "error",
            message: "This link was revoked, so no AI review can run.",
          };
        }
        if (
          record.state.progress?.person !== "completed" ||
          record.reviewAt !== null ||
          this.#upkeep.isReviewing(id)
        ) {
          return {
            type: "error",
            message: "Wait for the interview and its review to finish.",
          };
        }
        // Asked again by staff: a fresh run of retries.
        clearReview(record);
        record.reviewAt = Date.now();
        record.reviewStatus = "pending";
        record.reviewAttempts = 0;
        break;
      }
      default: {
        return command satisfies never;
      }
    }
    this.#log(staff, action, id);
    this.#write(record);
    return { type: "done" };
  }

  /**
   * Claims the interview for `who`'s browser. The session shows the
   * retention deadline even before agreement. Once staff revoked the
   * link, the browser that holds it sees only that, to take the interview
   * back (`afterRevocation`); no other browser may claim it.
   */
  claim(who: Participant, invitation: string | null) {
    const record = this.#interviews.live(who.id);
    if (!record || (record.revoked && record.session !== who.session)) {
      throw noInterview();
    }
    if (record.revoked) {
      return {
        locale: record.invite.locale,
        revoked: true as const,
        ...legacyAudioOption(record),
      };
    }
    if (record.session !== who.session) {
      if (invitation === null || record.invitation !== invitation) {
        throw noInterview();
      }
      record.session = who.session;
      record.invitation = null;
      this.#write(record);
    }
    return this.#session(record);
  }

  #session(record: StudyInterview) {
    const agreed = participating(record);
    const recordingConsent = agreed && record.recordingConsent !== undefined;
    const voiceEnded = pastVoice(record);
    return {
      ...(record.awaitingChoice === false && { languageChosen: true }),
      ...(record.awaitingChoice === true && {
        choice: record.personaVersion
          ? { personas: [] }
          : this.#catalog.catalog(),
      }),
      locale: record.invite.locale,
      recordingRequired: requiresRecording(record) || withdrawn(record),
      participating: agreed,
      ...(needsVoiceConsent(record) &&
        !withdrawn(record) &&
        !voiceEnded && {
          // Reading results requires no new agreement. Only a spoken addition does.
          needsVoiceConsent:
            record.state.progress?.person === "completed"
              ? ("add" as const)
              : ("resume" as const),
        }),
      recordingAvailable: this.env.RESEARCH_AUDIO !== undefined,
      recordingConsent,
      recorded: (record.recordedMs ?? 0) > 0,
      ...((voiceEnded || record.voiceStarts >= voiceStartLimit) && {
        voiceLimitReached: true,
      }),
      ...(this.#recordingFull(record) && { recordingFull: true }),
      ...legacyAudioOption(record),
      trainingAllowed: record.configuration?.trainingAllowed === true,
      expiresAt:
        record.state.consentAt === null
          ? retainUntil(record)
          : record.expiresAt,
      ...(record.personaVersion &&
        record.invite.persona && {
          persona: {
            ...record.personaVersion,
            factGuides: record.personaVersion.factGuides?.map(({ topic }) => ({
              topic,
            })),
            variant: record.invite.persona.variant,
          },
        }),
    };
  }

  #chooseInterview(record: StudyInterview, input: InterviewChoice) {
    if (
      record.awaitingChoice !== true ||
      record.state.consentAt !== null ||
      (input.role === "assigned") !== (record.personaVersion !== undefined)
    ) {
      throw interviewErrors.create("interview.invalid");
    }
    const { invite } = record;
    invite.locale = input.locale;
    if (input.role === "self") {
      invite.name = input.name;
      invite.kind = input.kind;
      invite.team = input.team ?? "";
      invite.title = input.title ?? "";
      invite.company = input.company ?? "";
    } else if (input.role !== "assigned") {
      const persona = this.#catalog.choose(
        input.role === "persona" ? input.personaId : undefined
      );
      const revision = persona && this.#catalog.resolve(persona);
      if (!persona || !revision || !record.configuration) {
        throw interviewErrors.create("interview.invalid");
      }
      record.invite = { ...invite, persona, ...personaProfile(revision) };
      record.personaVersion = revision;
      record.configuration.rubricRevision = rubricFor(revision);
    }
    record.awaitingChoice = false;
    this.#write(record);
    return this.#session(record);
  }

  results(who: Participant) {
    return resultsOf(
      this.#authorized(who, false),
      this.#upkeep.isReviewing(who.id)
    );
  }

  #canUseVoice(record: StudyInterview) {
    return (
      !needsVoiceConsent(record) &&
      !withdrawn(record) &&
      record.recordingConsent !== undefined &&
      !!this.env.RESEARCH_AUDIO
    );
  }

  #voiceSession(who: Participant) {
    const record = this.#authorized(who);
    if (profileErased(record, Date.now())) {
      throw interviewErrors.create("interview.ended");
    }
    if (this.#catalog.settings().paused || !this.#canUseVoice(record)) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    return record;
  }

  #recordingFull(record: StudyInterview) {
    return (
      record.recordingConsent !== undefined && !this.#audio.hasRoom(record.id)
    );
  }

  #availableVoice(who: Participant, protocol: 2 | undefined) {
    const record = this.#voiceSession(who);
    requireCurrentRecorder(record, protocol);
    const now = Date.now();
    if (activeVoice(record, now)) {
      throw interviewErrors.create("interview.voice_elsewhere");
    }
    // A missing version or one that no longer matches the pin spends no
    // provider quota. An archived one still serves interviews issued with it.
    const version = this.#pinned(record);
    if (!version) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    // Up to eight starts for a participant, including resumes and language
    // switches. Each agent must also cap its own conversation duration.
    if (record.voiceStarts >= voiceStartLimit || this.#recordingFull(record)) {
      throw interviewErrors.create("interview.voice_limit_reached");
    }
    return { record, version };
  }

  async #join(
    who: Participant,
    {
      input,
      recordingProtocol: protocol,
    }: Extract<Instruction, { action: "openVoice" }>
  ) {
    const config = await voiceConfig(this.env);
    const { version } = this.#availableVoice(who, protocol);
    const read = await checkedAgent(config, version);
    if (read.type === "error") {
      throw interviewErrors.create("interview.voice_not_started");
    }
    // Consent, the pin or the active call may have changed during inspection.
    const { record, version: checkedVersion } = this.#availableVoice(
      who,
      protocol
    );
    if (
      !matchesVersion(read.agent, record.agent, record.configuration) ||
      !respectsPrivacy(read.agent, checkedVersion)
    ) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    const now = Date.now();
    const pass = randomToken();
    record.finalUpload = undefined;
    record.voiceStarts += 1;
    record.voice = {
      pass,
      until: now + voiceLease,
      deadline: now + voiceLimit,
    };
    this.#write(record);
    try {
      const answer = await joinInterview(
        config,
        record.invite,
        record.agent,
        input,
        pass,
        read.versionId
      );
      if (activeVoice(this.#voiceSession(who), Date.now())?.pass !== pass) {
        throw noInterview();
      }
      return answer;
    } catch {
      const current = this.#authorized(who);
      if (current.voice?.pass === pass) {
        current.voice = null;
        this.#write(current);
      }
      throw interviewErrors.create("interview.voice_not_started");
    }
  }

  #closeVoice(record: StudyInterview, pass: string, now: number) {
    const voice = activeVoice(record, now);
    if (voice?.pass === pass) {
      if (record.recordingConsent !== undefined) {
        record.finalUpload = {
          pass,
          until: Math.min(now + 60_000, voice.deadline),
        };
      }
      record.voice = null;
      this.#interviews.touch(record);
    }
  }

  #renewVoice(
    record: StudyInterview,
    pass: string,
    now: number,
    protocol: 2 | undefined
  ) {
    if (
      staleRecorder(record, protocol) ||
      profileErased(record, now) ||
      !this.#canUseVoice(record) ||
      this.#recordingFull(record) ||
      !renewVoice(record, pass, now)
    ) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    this.#interviews.touch(record);
  }

  #withdrawTraining(record: StudyInterview, now: number) {
    // A stale tab may still hold a call. Pause it before changing
    // permission and keep the final recorded clip eligible for upload.
    if (record.voice) {
      this.#closeVoice(record, record.voice.pass, now);
    }
    clearTraining(record);
    this.#write(record);
  }

  #removeRecording(record: StudyInterview, endInterview: boolean | undefined) {
    // The old optional-recording dialog promised continued access.
    // Reject a stale press until they see and confirm the new choice.
    if (
      record.recordingConsent !== undefined &&
      !requiresRecording(record) &&
      endInterview !== true
    ) {
      record.voice = null;
      record.finalUpload = undefined;
      this.#write(record);
      throw interviewErrors.create("interview.notice_changed");
    }
    if (!allowsAudioDeletion(record)) {
      throw interviewErrors.create("interview.notice_changed");
    }
    // Older clients could remove only the audio. Respect that request without
    // erasing a transcript they did not ask to delete or letting the call resume.
    if (record.recordingConsent !== undefined) {
      record.voice = null;
      record.endedWithAudioRemoval = true;
    }
    clearTraining(record);
    record.recordingConsent = undefined;
    record.recordedMs = undefined;
    record.finalUpload = undefined;
    this.#audio.remove(record.id);
    this.#write(record);
  }

  #discardVoice(record: StudyInterview, pass: string) {
    // Close can win the race. Both passes belong to the latest start,
    // and a retry must never revoke a later call.
    if (record.voice?.pass === pass || record.finalUpload?.pass === pass) {
      record.voice = null;
      record.finalUpload = undefined;
      if (record.recordingConsent !== undefined) {
        this.#audio.remove(record.id, record.voiceStarts);
        record.recordedMs = this.#audio.recordedMs(record.id);
      }
      this.#interviews.touch(record);
      this.#arm();
    }
  }

  #recordingSession(who: Participant, pass: string) {
    const record = this.#interviews.live(who.id);
    if (
      !record ||
      record.revoked ||
      record.session !== who.session ||
      !participating(record) ||
      record.recordingConsent === undefined ||
      (activeVoice(record, Date.now())?.pass !== pass &&
        !(
          record.finalUpload?.pass === pass &&
          record.finalUpload.until > Date.now()
        ))
    ) {
      return null;
    }
    return record;
  }

  async upload(who: Participant, { clip, pass, wav }: Upload) {
    const bucket = this.env.RESEARCH_AUDIO;
    if (!bucket || !this.#recordingSession(who, pass)) {
      return 403;
    }
    const digest = await sha256HexOfBytes(wav);
    const record = this.#recordingSession(who, pass);
    if (!record) {
      return 403;
    }
    const key = this.#audio.reserve(who.id, record.voiceStarts, clip, digest);
    if (typeof key === "number") {
      return key;
    }
    this.#arm();
    await this.ctx.storage.sync();
    if (!this.#recordingSession(who, pass)) {
      this.#audio.discard(key, false);
      this.#arm();
      return 403;
    }
    try {
      await bucket.put(key, wav);
    } catch {
      this.#audio.discard(key, true);
      this.#arm();
      return 503;
    }
    const current = this.#recordingSession(who, pass);
    if (!current || !this.#audio.commit(key)) {
      this.#audio.discard(key, false);
      this.#arm();
      return 403;
    }
    renewVoice(current, pass, Date.now());
    current.recordedMs = (current.recordedMs ?? 0) + clip.durationMs;
    this.#interviews.touch(current);
    this.#arm();
    return 204;
  }

  /**
   * Charges the guide's speech budget for a line of `characters`, before
   * the Worker asks the voice provider to say it (src/index.ts). 204 when
   * it may, 429 once the budget is spent, 503 when the interview's
   * interviewer version can't be used.
   */
  chargeSpeech(who: Participant, characters: number): 204 | 429 | 503 {
    const record = this.#voiceSession(who);
    if (!this.#pinned(record)) {
      return 503;
    }
    // The guide runs before a call. Allow up to 60 short clips including
    // replays and language changes. The live conversation has its own audio.
    record.speechCharacters += Math.max(200, characters);
    if (record.speechCharacters > 12_000) {
      return 429;
    }
    this.#interviews.touch(record);
    return 204;
  }

  #writeProgress(record: StudyInterview, changed: boolean, now: number) {
    if (changed) {
      // A changed transcript is a new review, with its own retries.
      clearReview(record);
      record.reviewStatus = "pending";
      record.reviewAt = null;
      record.reviewAttempts = 0;
    }
    if (
      record.state.progress?.person === "completed" &&
      record.reviewStatus === "pending" &&
      record.reviewAt === null &&
      record.reviewAttempts === 0
    ) {
      record.reviewAt = now + 2000;
    }
    this.#write(record);
  }

  #canReopen(
    record: StudyInterview,
    now: number,
    addition: StudyInterview["state"]["progress"],
    previousLines: number
  ) {
    if (profileErased(record, now) || !this.#canUseVoice(record)) {
      return false;
    }
    const canStart =
      !this.#recordingFull(record) &&
      (record.voiceStarts < voiceStartLimit ||
        activeVoice(record, now) !== null);
    // An earlier optional opt-in could complete without any audio. Keep
    // that result intact until this addition has a durable first clip.
    if (
      record.recordingConsent !== undefined &&
      this.#audio.recordedMs(record.id) === 0
    ) {
      if (canStart || (record.finalUpload?.until ?? 0) > now) {
        throw interviewErrors.create("interview.voice_closing");
      }
      return false;
    }
    // A real addition may arrive after the last call closes if its first
    // save needed a retry. Preserve those answers alongside the saved audio.
    if (
      addition?.adding === true &&
      addition.lines.slice(previousLines).some(({ from }) => from === "person")
    ) {
      return true;
    }
    return canStart;
  }

  async #save(
    who: Participant,
    state: StudyInterview["state"],
    { input, metrics }: Extract<Instruction, { action: "save" }>,
    now: number
  ) {
    const { progress: previous, version } = state;
    const before = reviewInput(state);
    const saved = await saveProgress(state, input, now);
    if (!saved.saved) {
      return saved;
    }
    // The gate serializes participant edits. A provider or upload already
    // in flight can still finish during hashing, so merge into the latest row.
    const record = this.#authorized(who);
    if (record.state.version !== version) {
      return {
        saved: false,
        version: record.state.version,
        progress: record.state.progress,
      };
    }
    refuseWithdrawn(record);
    // A tab opened before the change must not discard an existing result
    // by starting an addition before the participant agrees.
    if (
      previous?.person === "completed" &&
      state.progress?.person !== "completed"
    ) {
      if (needsVoiceConsent(record)) {
        throw interviewErrors.create("interview.notice_changed");
      }
      if (
        !this.#canReopen(record, now, state.progress, previous.lines.length)
      ) {
        // Another tab can use the last start without changing the version.
        // Restore the completed copy instead of retrying an impossible edit.
        return { saved: false, version, progress: previous };
      }
    }
    // A close can precede the last upload. Leave the version untouched so
    // the same save can succeed once the first clip is durable.
    // Already completed interviews can still be rated without a new clip.
    if (
      previous?.person !== "completed" &&
      state.progress?.person === "completed" &&
      record.recordingConsent !== undefined &&
      (!this.env.RESEARCH_AUDIO || this.#audio.recordedMs(record.id) === 0)
    ) {
      throw interviewErrors.create("interview.voice_closing");
    }
    record.state = state;
    if (metrics) {
      record.metrics = metrics;
    }
    const changed = before !== reviewInput(state);
    if (changed) {
      record.notes = record.notes.filter(
        ({ line }) =>
          line === null ||
          (state.progress?.lines[line] !== undefined &&
            state.progress.lines[line]?.removed !== true &&
            previous?.lines[line]?.text === state.progress.lines[line]?.text)
      );
    }
    this.#writeProgress(record, changed, now);
    return saved;
  }

  async #approve(
    who: Participant,
    state: StudyInterview["state"],
    input: z.output<typeof approvedFactsSchema>,
    now: number
  ) {
    const before = reviewInput(state);
    const approval = await approveProgress(state, input, now);
    if (!approval.approved) {
      return approval;
    }
    const current = this.#authorized(who);
    if (current.state.version !== state.version) {
      return {
        approved: false,
        version: current.state.version,
        progress: current.state.progress,
      };
    }
    current.state = state;
    this.#writeProgress(current, before !== reviewInput(state), now);
    return approval;
  }

  #participate(
    record: StudyInterview,
    {
      input: notice,
      record: recordAudio,
      training,
    }: Extract<Instruction, { action: "participate" }>,
    now: number
  ) {
    const { state } = record;
    const agreed = participating(record);
    // New participants must explicitly agree to both uses. A retry must
    // match the stored agreement, including any later withdrawal.
    if (
      notice !== noticeFor(record) ||
      (requiresRecording(record) && !recordAudio) ||
      (!agreed && !training) ||
      (agreed &&
        (recordAudio !== (record.recordingConsent !== undefined) ||
          training !== (record.configuration?.trainingAllowed === true)))
    ) {
      throw interviewErrors.create("interview.notice_changed");
    }
    if (recordAudio && !this.env.RESEARCH_AUDIO) {
      throw interviewErrors.create("interview.invalid");
    }
    if (!agreed) {
      // A new choice only covers future calls. Never make clips from
      // an earlier notice available under this consent.
      if (record.notice !== null) {
        this.#audio.remove(record.id);
      }
      state.consentAt = now;
      record.configuration = {
        ...(record.configuration ?? unknownConfiguration),
        recordingEnabled: recordAudio,
        trainingAllowed: training,
      };
      record.recordingConsent = recordAudio ? now : undefined;
      record.recordedMs = recordAudio ? 0 : undefined;
      record.voice = null;
      record.finalUpload = undefined;
      record.notice = notice;
      record.expiresAt = retainUntil(record);
      this.#write(record);
    }
    return {
      notice,
      at: new Date(state.consentAt ?? now).toISOString(),
    };
  }

  #agreeVoiceProcessing(record: StudyInterview, now: number) {
    refuseWithdrawn(record);
    if (profileErased(record, now)) {
      throw interviewErrors.create("interview.ended");
    }
    if (needsVoiceConsent(record)) {
      record.voiceProcessingConsentAt = now;
      this.#write(record);
    }
  }

  #forAction(who: Participant, action: Instruction["action"]) {
    const record = this.#authorized(
      who,
      ![
        "chooseInterview",
        "open",
        "participate",
        "withdraw",
        "delete",
      ].includes(action),
      afterRevocation.has(action)
    );
    if (
      record.awaitingChoice === true &&
      (action === "open" || action === "participate")
    ) {
      throw interviewErrors.create("interview.invalid");
    }
    return record;
  }

  async act(who: Participant, data: unknown) {
    const call = interviewErrors.parse("interview.invalid", instruction, data);
    if (call.action === "openVoice") {
      this.#authorized(who);
      // Only one tab can inspect the agent and request a token at a time.
      if (this.#joining.has(who.id)) {
        throw interviewErrors.create("interview.voice_elsewhere");
      }
      this.#joining.add(who.id);
      try {
        return await this.#join(who, call);
      } finally {
        this.#joining.delete(who.id);
      }
    }
    // A gate rejection resets a Durable Object. Return expected errors out
    // of the gate and throw them only after it has opened again.
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        const record = this.#forAction(who, call.action);
        const { state } = record;
        const now = Date.now();
        switch (call.action) {
          case "chooseInterview": {
            return this.#chooseInterview(record, call.input);
          }
          case "open": {
            return resumed(record);
          }
          case "participate": {
            return this.#participate(record, call, now);
          }
          case "agreeVoiceProcessing": {
            this.#agreeVoiceProcessing(record, now);
            return null;
          }
          case "withdrawTraining": {
            if (record.configuration?.trainingAllowed === true) {
              this.#withdrawTraining(record, now);
            }
            return null;
          }
          case "removeRecording": {
            this.#removeRecording(record, call.endInterview);
            return { removed: true };
          }
          case "withdraw":
          case "delete": {
            this.#erase(record.id);
            return call.action === "delete"
              ? { deleted: true }
              : { withdrawn: true, at: new Date(now).toISOString() };
          }
          case "save": {
            requireCurrentRecorder(record, call.recordingProtocol);
            return await this.#save(who, state, call, now);
          }
          case "approve": {
            requireCurrentRecorder(record, call.recordingProtocol);
            refuseWithdrawn(record);
            return await this.#approve(who, state, call.input, now);
          }
          case "giveFeedback": {
            refuseWithdrawn(record);
            state.feedback = call.input.trim() || null;
            this.#write(record);
            return { feedback: state.feedback };
          }
          case "renewVoice": {
            this.#renewVoice(record, call.input, now, call.recordingProtocol);
            return null;
          }
          case "discardVoice": {
            this.#discardVoice(record, call.input);
            return null;
          }
          case "closeVoice": {
            this.#closeVoice(record, call.input, now);
            return null;
          }
          default: {
            return call satisfies never;
          }
        }
      } catch (error) {
        return interviewFailure(error);
      }
    });
    if (result instanceof Error) {
      throw result;
    }
    return result;
  }

  // Whatever fails, the alarm is set again.
  override async alarm() {
    this.#arm(await this.#upkeep.run(this.env));
  }
}
