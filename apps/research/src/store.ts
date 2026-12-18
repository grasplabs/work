import {
  randomToken,
  sha256Hex,
  sha256HexOfBytes,
} from "@grasp-os/shared/encoding";
import {
  agentPrivacyProblem,
  agentRetentionDays,
  agentVersionInput,
  interviewChoiceSchema,
  labNoticeFor,
  labInviteDays,
  researchMetricsSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  AgentPrivacy,
  AnonymousBenchmark,
  InterviewChoice,
  InterviewerVersion,
  StaffInvite,
  PersonaVersion,
  LabCommand,
  LabInvite,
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
import { and, asc, desc, eq, gt, lte, min } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { z } from "zod";

import { ResearchAudio } from "./audio.ts";
import type { Upload } from "./audio.ts";
import { ResearchCatalogStore } from "./catalog.ts";
import { importLegacy, setAside } from "./db/legacy.ts";
import migrations from "./db/migrations/migrations.js";
import { accessLog, benchmarks } from "./db/schema.ts";
import { InterviewStore } from "./interviews.ts";
import {
  emailLimitKeys,
  enrollmentConfig,
  nextRateLimitExpiry,
  pruneRateLimits,
  reserveEmail,
  sendInvitation,
  verifyEnrollment,
} from "./invitations.ts";
import type { MailOutcome } from "./invitations.ts";
import {
  approveProgress,
  emptyProgress,
  reviewInput,
  saveProgress,
  sessionOf,
} from "./progress.ts";
import {
  ProviderError,
  evaluateInterview,
  grader,
  joinInterview,
  matchesVersion,
  readElevenLabsAgents,
  rubricFor,
  supportsRubric,
  unknownConfiguration,
} from "./providers.ts";
import {
  benchmarkOf,
  contactExpiresAt,
  detailOf,
  eraseContact,
  needsVoiceConsent,
  noticeFor,
  participating,
  profileErased,
  requiresRecording,
  resultsOf,
  withdrawn,
} from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { originOf, reviewConfig, voiceConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { InterviewerVersions, verifiable } from "./versions.ts";
import type { ProviderPin, StoredVersion } from "./versions.ts";

// Anyone can request a link. Only a verified request may spend the mail
// budget. Public responses never identify prior participants or return
// credentials. A delivery completion cannot revive erased or rotated links.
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
const minute = 60_000;
const hour = 60 * minute;
// Keep evidence of staff access and deletion independently of the content.
// A random study ID is the only link. Never copy participant data here.
const auditRetention = 30 * day;
// One entry for listening to an interview's recording, not one per clip:
// another play by the same staff member within this long adds none.
const listeningSession = 15 * minute;
const pageSize = 100;
// Each alarm deletes and erases at most this many interviews of each kind,
// then runs again for the rest.
const batchSize = 100;
// Allow missed 30s heartbeats and a recording retry after two minutes.
// Neither activity nor closing a call can extend its one-hour deadline.
const voiceLease = 150_000;
const voiceLimit = 3_600_000;
// A review runs at most three times on the same transcript: once, then
// again a minute and five minutes after a provider that was throttled,
// down or too slow. Staff can ask again after that.
const reviewRetries = [minute, 5 * minute] as const;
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

// A review needs the grader's key, a current notice for a guided role,
// and a rubric the grader still has. Never the interviewer version: an
// archived one is still reviewed.
const reviewEnabled = (
  record: StudyInterview,
  config: Awaited<ReturnType<typeof reviewConfig>>
) =>
  config.LAB_MISTRAL_KEY !== undefined &&
  (!record.personaVersion?.factGuides || record.notice === noticeFor(record)) &&
  supportsRubric(
    record.configuration?.rubricRevision ?? unknownConfiguration.rubricRevision
  );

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
const unavailable: LabResult = {
  type: "error",
  message: "This interview is no longer available.",
};

const missingVersion = {
  type: "error",
  message: "Add an interviewer version before creating an interview.",
} satisfies LabResult;
const archivedVersion = {
  type: "error",
  message: "This version is archived. Choose a current one.",
} satisfies LabResult;

const respectsPrivacy = (agent: AgentPrivacy, version: StoredVersion) => {
  const days = agentRetentionDays(agent);
  return (
    days !== null &&
    days <= version.providerRetentionDays &&
    (version.zeroRetentionMode !== true || agent.zeroRetentionMode)
  );
};

// Check current privacy even when requesting an older revision. Only staff
// receive the explanation, never a participant.
const checkedAgent = async (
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

const invitationUrl = (env: Settings, id: string, token: string) =>
  `${originOf(env)}/interviews/${id}#${token}`;
const newLink = async () => {
  const token = randomToken();
  return { token, invitation: await sha256Hex(token) };
};
const paused = {
  type: "error",
  message: "Resume the interview experiment first.",
} satisfies LabResult;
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

// Never copy a staff label or the private fact sheet into Stephen's profile.
const personaProfile = ({
  name,
  company,
  team,
  title,
  kind,
}: PersonaVersion) => ({ name, company, team, title, kind });

const pendingInvite = ({
  persona,
  version,
  retentionDays,
}: StaffInvite): LabInvite => ({
  persona,
  version,
  retentionDays,
  // Mail and the initial language picker use English until the participant chooses.
  locale: "en",
  name: "Participant",
  team: "",
  title: "",
  company: "",
  kind: "own",
});

interface Prepared {
  invite: LabInvite;
  version: InterviewerVersion;
  activeVersions: string[];
  personaVersion?: StudyInterview["personaVersion"];
  participantName?: string;
  staff: string | null;
}

export class InterviewLab extends DurableObject<Settings> {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #audio: ResearchAudio;
  readonly #catalog: ResearchCatalogStore;
  readonly #versions: InterviewerVersions;
  readonly #interviews: InterviewStore;
  readonly #joining = new Set<string>();
  // The interviews whose invitation this object is sending now. Lost on
  // restart, when their stored `unconfirmed` shows instead.
  readonly #sending = new Set<string>();
  #reviewing: string | null = null;

  constructor(ctx: DurableObjectState, env: Settings) {
    super(ctx, env);
    this.#db = drizzle(ctx.storage);
    this.#audio = new ResearchAudio(this.#db);
    this.#catalog = new ResearchCatalogStore(this.#db);
    this.#versions = new InterviewerVersions(this.#db);
    this.#interviews = new InterviewStore(this.#db);
    // Nothing reaches the object before its schema is current. An object
    // from before this schema moves its data over first (src/db/legacy.ts)
    // and its alarm then picks up whatever came due meanwhile.
    void ctx.blockConcurrencyWhile(async () => {
      setAside(ctx.storage);
      await migrate(this.#db, migrations);
      const now = Date.now();
      const imported = importLegacy(ctx.storage, this.#db, now);
      this.#catalog.seed(now);
      if (imported) {
        this.#arm();
      }
    });
  }

  /**
   * Sets the alarm for whatever comes due first, not before `floor` when
   * given. Writes nothing else.
   */
  #arm(floor = 1) {
    const oldestAccess = this.#db
      .select({ at: min(accessLog.accessedAt) })
      .from(accessLog)
      .get()?.at;
    const times = [
      this.#interviews.nextDue(),
      this.#audio.nextCleanup(),
      nextRateLimitExpiry(this.#db),
      oldestAccess === null || oldestAccess === undefined
        ? null
        : oldestAccess + auditRetention,
    ].filter((at) => at !== null);
    if (times.length) {
      // 1 is the earliest time an alarm takes.
      void this.ctx.storage.setAlarm(Math.max(1, floor, Math.min(...times)));
    }
  }

  #write(record: StudyInterview, schedule = true) {
    this.#interviews.write(record);
    if (schedule) {
      this.#arm();
    }
  }

  #erase(id: string, schedule = true) {
    this.#audio.remove(id);
    this.#interviews.erase(id);
    if (schedule) {
      this.#arm();
    }
  }

  #read(id: string) {
    const record = this.#interviews.read(id);
    const now = Date.now();
    // Never serve contact details while their erasure alarm is delayed.
    if (record) {
      const due = contactExpiresAt(record);
      if (due !== null && due <= now) {
        eraseContact(record);
      }
    }
    return record && record.expiresAt > now ? record : undefined;
  }

  #authorized(who: Participant, consent = true, revoked = false) {
    const record = this.#read(who.id);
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

  #log(staff: string, action: string, interview: string | null) {
    const now = Date.now();
    if (action === "audio" && interview !== null) {
      // One entry per listening session, whatever else they read meanwhile.
      const last = this.#db
        .select({ at: accessLog.accessedAt })
        .from(accessLog)
        .where(
          and(
            eq(accessLog.interviewId, interview),
            eq(accessLog.staffEmail, staff),
            eq(accessLog.action, "audio")
          )
        )
        .orderBy(desc(accessLog.accessedAt), desc(accessLog.id))
        .limit(1)
        .get();
      if (last && last.at > now - listeningSession) {
        return;
      }
    }
    this.#db
      .insert(accessLog)
      .values({
        interviewId: interview,
        staffEmail: staff,
        action,
        accessedAt: now,
      })
      .run();
    this.#arm();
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
      ...this.#interviews.page(before, Date.now(), pageSize, this.#sending),
    };
  }

  #prepareInvite(
    input: StaffInvite | LabInvite,
    staff: string | null,
    publicVersions: readonly string[] = []
  ): Prepared | Extract<LabResult, { type: "error" }> {
    if (this.#catalog.settings().paused) {
      return paused;
    }
    const personaVersion = input.persona
      ? this.#catalog.resolve(input.persona)
      : undefined;
    if (personaVersion === null) {
      return {
        type: "error",
        message: "Choose a current persona and try again.",
      };
    }
    const base =
      staff === null && "locale" in input ? input : pendingInvite(input);
    const invite = personaVersion
      ? { ...base, ...personaProfile(personaVersion) }
      : base;
    const version = this.#versions.get(invite.version);
    if (version === undefined) {
      return missingVersion;
    }
    const activeVersions =
      staff === null ? [...publicVersions] : [...this.#versions.current()];
    if (!activeVersions.includes(invite.version)) {
      return archivedVersion;
    }
    return {
      invite,
      version,
      activeVersions,
      personaVersion,
      participantName: staff === null ? undefined : input.name,
      staff,
    };
  }

  #issue(
    prepared: Prepared,
    { token, invitation }: Awaited<ReturnType<typeof newLink>>,
    mail?: { email: string; message: string }
  ) {
    const {
      invite,
      version,
      activeVersions,
      personaVersion,
      participantName,
      staff,
    } = prepared;
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.#write({
      ...mail,
      awaitingChoice: staff !== null,
      participantName,
      returning: mail
        ? this.#interviews.hasOpen(mail.email, createdAt)
        : undefined,
      delivery: mail ? "unconfirmed" : undefined,
      personaVersion,
      id,
      invite,
      agent: version.agentId,
      configuration: {
        promptVersion: version.promptVersion,
        model: version.model,
        voice: version.voice,
        conversationSettings: version.conversationSettings,
        rubricRevision: rubricFor(personaVersion),
        activeVersions,
        assignmentMode: staff === null ? "random" : "manual",
        recordingEnabled: false,
        trainingAllowed: false,
      },
      build: this.env.VERSION_METADATA?.id ?? "local",
      createdAt,
      expiresAt:
        createdAt + Math.min(labInviteDays, invite.retentionDays) * day,
      invitation,
      session: null,
      notice: null,
      revoked: false,
      state: emptyProgress(),
      notes: [],
      review: null,
      grader: null,
      findings: [],
      reviewStatus: "pending",
      reviewAt: null,
      reviewAttempts: 0,
      voice: null,
      voiceStarts: 0,
      speechCharacters: 0,
    });
    if (staff !== null) {
      this.#log(staff, mail ? "email" : "create", id);
    }
    return {
      type: "created" as const,
      id,
      url: invitationUrl(this.env, id, token),
    };
  }

  /**
   * The versions a public sign-up may get: the current ones of those
   * staff chose, while the study is running, open to sign-ups, records
   * audio and has a voice provider.
   */
  #publicVersions(voiceReady: boolean) {
    const settings = this.#catalog.settings();
    if (
      settings.paused ||
      !settings.publicRegistration ||
      !this.env.RESEARCH_AUDIO ||
      !voiceReady
    ) {
      return [];
    }
    const current = this.#versions.current();
    return settings.versions.filter((label) => current.has(label));
  }

  async #voiceReady() {
    const config = await voiceConfig(this.env);
    return config.LAB_ELEVENLABS_KEY !== undefined;
  }

  async catalog(): Promise<ResearchCatalog> {
    const [config, voiceReady] = await Promise.all([
      enrollmentConfig(this.env),
      this.#voiceReady(),
    ]);
    const registrationOpen =
      config.enabled && this.#publicVersions(voiceReady).length > 0;
    return {
      // Personas show only while anyone can sign up for one.
      ...(registrationOpen ? this.#catalog.catalog() : { personas: [] }),
      inviteDays: Math.min(
        labInviteDays,
        this.#catalog.settings().retentionDays
      ),
      registrationOpen,
      turnstileSiteKey: registrationOpen ? config.siteKey : null,
    };
  }

  #reserve(keys: Awaited<ReturnType<typeof emailLimitKeys>>) {
    const reserved = reserveEmail(
      this.#db,
      keys,
      this.#catalog.settings().dailyLimit,
      Date.now()
    );
    this.#arm();
    return reserved;
  }

  // A link replaced for a resend goes back, with what became of its own
  // email, only when the new email surely never left. One that may have
  // arrived stays the only usable link.
  async #send(
    id: string,
    url: string,
    previous?: Pick<StudyInterview, "invitation" | "delivery">
  ) {
    const record = this.#read(id);
    if (
      record?.email === undefined ||
      record.revoked ||
      record.invitation === null
    ) {
      return "failed";
    }
    // A resend waits out the cooldown, far longer than a send can take,
    // so no other send of this interview is under way.
    this.#sending.add(id);
    const outcome = await sendInvitation(this.env, {
      email: record.email,
      message: record.message ?? "",
      locale: record.invite.locale,
      url,
    }).finally(() => {
      this.#sending.delete(id);
    });
    // Neither a revocation nor the erasure of its contact details while
    // the mail was under way may be undone by its outcome.
    const current = this.#read(id);
    if (
      current &&
      !current.revoked &&
      current.email !== undefined &&
      (current.invitation === record.invitation || current.session !== null)
    ) {
      current.delivery = outcome;
      if (
        outcome === "failed" &&
        previous !== undefined &&
        current.session === null
      ) {
        current.invitation = previous.invitation;
        current.delivery = previous.delivery;
      }
      this.#write(current);
    }
    return outcome;
  }

  async enroll(input: PublicEnrollment, ip: string): Promise<number> {
    const [config, voiceReady] = await Promise.all([
      enrollmentConfig(this.env),
      this.#voiceReady(),
    ]);
    if (!config.enabled || !this.#publicVersions(voiceReady).length) {
      return 503;
    }
    if (!(await verifyEnrollment(this.env, input.turnstileToken, ip))) {
      return 403;
    }
    const versions = this.#publicVersions(voiceReady);
    const version = versions[Math.floor(Math.random() * versions.length)];
    const selected =
      version === undefined ? undefined : this.#versions.get(version);
    if (!selected) {
      return 503;
    }
    const [link, keys, read] = await Promise.all([
      newLink(),
      emailLimitKeys(input.email, ip),
      checkedAgent(this.env, selected),
    ]);
    // A changed experiment invalidates the draw. Never silently substitute
    // a different interviewer because the selected one failed inspection.
    const current = this.#publicVersions(voiceReady);
    if (
      read.type === "error" ||
      current.length !== versions.length ||
      current.some((label, index) => label !== versions[index])
    ) {
      return 503;
    }
    const persona =
      input.role === "self" ? undefined : this.#catalog.choose(input.personaId);
    if (persona === null) {
      return 400;
    }
    const invite: LabInvite = {
      persona,
      version: selected.label,
      locale: input.locale,
      retentionDays: this.#catalog.settings().retentionDays,
      name: input.name ?? "",
      title: input.title ?? "",
      team: input.team ?? "",
      company: input.company ?? "",
      kind: input.kind ?? "own",
    };
    const prepared = this.#prepareInvite(invite, null, versions);
    if ("type" in prepared) {
      return 503;
    }
    const reservation = this.#reserve(keys);
    if (reservation === "limited") {
      return 429;
    }
    if (reservation === "reserved") {
      const result = this.#issue(prepared, link, {
        email: input.email,
        message: "",
      });
      // Neither provider latency nor a delivery failure should disclose cooldown.
      this.ctx.waitUntil(this.#send(result.id, result.url));
    }
    return 202;
  }

  async #invitationSetup() {
    return {
      voice: await this.#voiceReady(),
      audio: !!this.env.RESEARCH_AUDIO,
      email: typeof this.env.RESEARCH_MAIL?.send === "function",
    };
  }

  async #invitationError(
    action: "create" | "email" | "resend",
    label: string
  ): Promise<LabResult | null> {
    const setup = await this.#invitationSetup();
    if (!setup.voice || !setup.audio) {
      return {
        type: "error",
        message:
          "Configure voice and recording storage before inviting participants.",
      };
    }
    if (action !== "create" && !setup.email) {
      return {
        type: "error",
        message: "Configure email before sending invitations.",
      };
    }
    const version = this.#versions.get(label);
    if (!version || !verifiable(version)) {
      return missingVersion;
    }
    if (version.archivedAt !== null) {
      return archivedVersion;
    }
    const read = await checkedAgent(this.env, version);
    return read.type === "error" ? read : null;
  }

  async #create(staff: string, invite: StaffInvite): Promise<LabResult> {
    const error = await this.#invitationError("create", invite.version);
    if (error) {
      return error;
    }
    const link = await newLink();
    const prepared = this.#prepareInvite(invite, staff);
    return "type" in prepared ? prepared : this.#issue(prepared, link);
  }

  async #email(
    staff: string,
    command: Extract<LabCommand, { action: "email" }>
  ): Promise<LabResult> {
    const error = await this.#invitationError(
      command.action,
      command.invite.version
    );
    if (error) {
      return error;
    }
    const { invite, emails, message } = command;
    const unique = new Map(emails.map((email) => [email.toLowerCase(), email]));
    const batch = await Promise.all(
      [...unique.values()].map(async (email) => ({
        email,
        keys: await emailLimitKeys(email, null),
        link: await newLink(),
      }))
    );
    const prepared = this.#prepareInvite(invite, staff);
    if ("type" in prepared) {
      return prepared;
    }
    const skipped: Record<"cooldown" | "limited", string[]> = {
      cooldown: [],
      limited: [],
    };
    const issued = batch.flatMap(({ email, keys, link }) => {
      const reservation = this.#reserve(keys);
      if (reservation !== "reserved") {
        skipped[reservation].push(email);
        return [];
      }
      return [{ email, ...this.#issue(prepared, link, { email, message }) }];
    });
    const deliveries = await Promise.all(
      issued.map(async ({ id, url, email }) => ({
        email,
        outcome: await this.#send(id, url),
      }))
    );
    const addressesOf = (wanted: MailOutcome) =>
      deliveries.flatMap(({ email, outcome }) =>
        outcome === wanted ? [email] : []
      );
    const failedAddresses = addressesOf("failed");
    return {
      type: "delivery",
      sent: addressesOf("sent").length,
      failed: failedAddresses.length,
      failedAddresses,
      unconfirmedAddresses: addressesOf("unconfirmed"),
      ...skipped,
    };
  }

  async #resend(staff: string, id: string): Promise<LabResult> {
    const before = this.#read(id);
    if (
      before?.email === undefined ||
      before.invitation === null ||
      before.revoked
    ) {
      return unavailable;
    }
    const error = await this.#invitationError("resend", before.invite.version);
    if (error) {
      return error;
    }
    const [keys, link] = await Promise.all([
      emailLimitKeys(before.email, null),
      newLink(),
    ]);
    const record = this.#read(id);
    if (!record || record.revoked || record.invitation !== before.invitation) {
      return unavailable;
    }
    const prepared = this.#prepareInvite(record.invite, staff);
    if ("type" in prepared) {
      return prepared;
    }
    const reservation = this.#reserve(keys);
    if (reservation !== "reserved") {
      return {
        type: "error",
        message:
          reservation === "cooldown"
            ? "Wait 15 minutes after the last email before sending another to this address."
            : "The daily email limit has been reached. It resets at midnight UTC.",
      };
    }
    this.#log(staff, "resend", id);
    const previous = {
      invitation: record.invitation,
      delivery: record.delivery,
    };
    record.invitation = link.invitation;
    record.delivery = "unconfirmed";
    this.#write(record);
    const outcome = await this.#send(
      id,
      invitationUrl(this.env, id, link.token),
      previous
    );
    // Revoked or deleted while under way: its link no longer opens anything.
    const after = this.#read(id);
    if (!after || after.revoked) {
      return unavailable;
    }
    if (outcome === "failed") {
      return {
        type: "error",
        message:
          after.invitation === previous.invitation
            ? "The new email was not sent. The previous link still works. This attempt counts toward the daily limit. Wait 15 minutes before trying again."
            : "The new email was not sent. Refresh to check the invitation before trying again.",
      };
    }
    return { type: outcome === "sent" ? "done" : "unconfirmed" };
  }

  async #research(staff: string): Promise<LabResult> {
    const [config, invitationSetup] = await Promise.all([
      enrollmentConfig(this.env),
      this.#invitationSetup(),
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
            // SAFETY: only #expire writes this table, each row an
            // AnonymousBenchmark as JSON.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            JSON.parse(data) as AnonymousBenchmark
        ),
      versions: this.#versions.list(),
      invitationSetup: {
        ...invitationSetup,
        verification: config.verification,
      },
      enrollmentConfigured:
        config.enabled && invitationSetup.voice && invitationSetup.audio,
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
    return this.#db.transaction((): LabResult => {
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
      this.#log(staff, command.action, null);
      return { type: "done" };
    });
  }

  async manage(staff: string, command: LabCommand): Promise<LabResult> {
    switch (command.action) {
      case "list": {
        return this.#list(staff, command.before);
      }
      case "create": {
        return await this.#create(staff, command.invite);
      }
      case "research": {
        return await this.#research(staff);
      }
      case "settings": {
        const result = this.#catalog.saveSettings(
          command.settings,
          command.expected,
          this.#versions.current(),
          staff,
          Date.now()
        );
        this.#log(staff, command.action, null);
        return result;
      }
      case "savePersona":
      case "archivePersona": {
        const result = this.#catalog.manage(command, Date.now());
        this.#log(staff, command.action, null);
        return result;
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
        return await this.#email(staff, command);
      }
      case "resend": {
        return await this.#resend(staff, command.id);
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
    if (!bucket || this.#read(id)?.recordingConsent === undefined) {
      return unavailable;
    }
    this.#log(staff, "audio", id);
    const base64 = await this.#audio.read(bucket, id, clip).catch(() => null);
    return base64 !== null && this.#read(id)?.recordingConsent !== undefined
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
    const record = this.#read(id);
    if (!record) {
      return unavailable;
    }
    this.#log(staff, action, id);
    switch (command.action) {
      case "read": {
        const access = this.#db
          .select({
            at: accessLog.accessedAt,
            staff: accessLog.staffEmail,
            action: accessLog.action,
          })
          .from(accessLog)
          .where(
            and(
              eq(accessLog.interviewId, id),
              gt(accessLog.accessedAt, Date.now() - auditRetention)
            )
          )
          .orderBy(desc(accessLog.accessedAt), desc(accessLog.id))
          .limit(10)
          .all();
        const interview = detailOf(
          record,
          access,
          this.#reviewing === id,
          this.#sending.has(id)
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
        if (
          record.revoked ||
          record.state.progress?.person !== "completed" ||
          record.reviewAt !== null ||
          this.#reviewing === id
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
    this.#write(record);
    return { type: "done" };
  }

  /**
   * Claims the interview for `who`'s browser. Its cookie lasts as long as
   * the interview may be kept (`cookieUntil`), so agreeing late in the
   * invitation's 30 days never locks the participant out. The session
   * shows the retention deadline even before agreement. Once staff revoked the link,
   * the browser that holds it sees only that, to take the interview back
   * (`afterRevocation`); no other browser may claim it.
   */
  claim(who: Participant, invitation: string | null) {
    const record = this.#read(who.id);
    if (!record || (record.revoked && record.session !== who.session)) {
      throw noInterview();
    }
    if (record.revoked) {
      return {
        session: {
          locale: record.invite.locale,
          revoked: true as const,
          ...legacyAudioOption(record),
        },
        cookieUntil: retainUntil(record),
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
    return { session: this.#session(record), cookieUntil: retainUntil(record) };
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
    return resultsOf(this.#authorized(who, false), this.#reviewing === who.id);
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
      throw interviewErrors.create("interview.limited");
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
    const record = this.#read(who.id);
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

  // Only an interview that runs its course leaves its statistics. Deleting,
  // withdrawing or revoking it earlier leaves nothing. One that can't be
  // summed up, or even read, is still deleted on time, and one that fails
  // leaves the others to go ahead. Says whether every one went.
  #expire(now: number) {
    let cleared = true;
    for (const id of this.#interviews.expired(now, batchSize)) {
      let benchmark: AnonymousBenchmark | null = null;
      try {
        const expired = this.#interviews.read(id);
        benchmark = expired ? benchmarkOf(expired) : null;
      } catch {
        console.error("research.benchmark_failed");
      }
      try {
        this.#db.transaction(() => {
          if (benchmark) {
            this.#db
              .insert(benchmarks)
              .values({
                id: crypto.randomUUID(),
                dataJson: JSON.stringify(benchmark),
              })
              .run();
          }
          this.#erase(id, false);
        });
      } catch {
        console.error("research.expiry_failed");
        cleared = false;
      }
    }
    return cleared;
  }

  #eraseContacts(now: number) {
    for (const id of this.#interviews.contactsDue(now, batchSize)) {
      try {
        const record = this.#read(id);
        if (!record) {
          // An index row without its interview must never stay due.
          this.#interviews.setContactDue(id, null);
          continue;
        }
        // Persist the redaction applied on read. Schedule once after the batch.
        this.#write(record, false);
      } catch {
        // Tried again in an hour, not at once: the alarm would otherwise
        // run again and again on the one that fails.
        console.error("research.contact_erasure_failed");
        this.#interviews.setContactDue(id, now + hour);
      }
    }
  }

  // Whatever fails, the alarm is set again. After a failure the next run
  // waits an hour: a row that fails every time, still due, would otherwise
  // run the alarm again and again.
  override async alarm() {
    const now = Date.now();
    let failed = false;
    try {
      // Erasure first: nothing after it may keep what is due to go.
      this.#db
        .delete(accessLog)
        .where(lte(accessLog.accessedAt, now - auditRetention))
        .run();
      pruneRateLimits(this.#db, now);
      failed = !this.#expire(now);
      this.#eraseContacts(now);
      await this.#audio.clean(this.env.RESEARCH_AUDIO);
      await this.#review(now);
    } catch {
      console.error("research.alarm_failed");
      failed = true;
    } finally {
      this.#arm(failed ? now + hour : undefined);
    }
  }

  async #review(now: number) {
    const id = this.#interviews.reviewDue(now);
    const record = id === undefined ? undefined : this.#read(id);
    if (!record) {
      return;
    }
    if (!record.state.progress) {
      record.reviewAt = null;
      this.#write(record, false);
      return;
    }
    // Before the paid call, count the run and schedule its retry, so an
    // eviction mid-call retries, at most the runs a transcript gets,
    // rather than calling again at once or never. A newer revision or
    // deletion wins the race.
    record.reviewAttempts += 1;
    const retry = reviewRetries[record.reviewAttempts - 1];
    record.reviewAt = retry === undefined ? null : now + retry;
    record.reviewStatus = retry === undefined ? "failed" : "pending";
    this.#write(record, false);
    // Alarms are serialized. While this object is live, show the in-flight
    // review and refuse manual retries. After eviction staff can retry.
    this.#reviewing = record.id;
    try {
      const config = await reviewConfig(this.env);
      const unchanged = (live: StudyInterview | undefined) =>
        live !== undefined &&
        !live.revoked &&
        live.reviewAttempts === record.reviewAttempts &&
        reviewInput(live.state) === reviewInput(record.state);
      if (!unchanged(this.#read(record.id))) {
        return;
      }
      let outcome:
        | Awaited<ReturnType<typeof evaluateInterview>>
        | ProviderError
        | null = null;
      if (reviewEnabled(record, config)) {
        outcome = await evaluateInterview(
          config,
          record.invite.kind,
          record.state.progress,
          record.state.corrected,
          record.personaVersion,
          record.invite.persona?.variant
        ).catch((error: unknown) =>
          error instanceof ProviderError
            ? error
            : new ProviderError("mistral", "schema")
        );
      }
      const current = this.#read(record.id);
      if (!current || !unchanged(current)) {
        return;
      }
      if (outcome === null || outcome instanceof ProviderError) {
        const retrying =
          outcome?.transient === true && current.reviewAt !== null;
        if (!retrying) {
          current.reviewAt = null;
          current.reviewStatus =
            outcome === null || outcome.unavailable ? "unavailable" : "failed";
        }
      } else {
        current.discovered = outcome.discovered;
        current.roleReview = outcome.roleReview;
        current.review = outcome.review;
        current.grader = grader;
        current.findings = outcome.findings;
        current.reviewStatus = "ready";
        current.reviewAt = null;
      }
      this.#write(current, false);
    } finally {
      this.#reviewing = null;
    }
  }
}
