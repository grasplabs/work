import {
  randomToken,
  sha256Hex,
  sha256HexOfBytes,
} from "@grasp-os/shared/encoding";
import {
  labInviteDays,
  researchMetricsSchema,
} from "@grasp-os/shared/interview-lab";
import type {
  AnonymousBenchmark,
  LabCommand,
  LabInvite,
  PublicEnrollment,
  ResearchCatalog,
  LabResult,
  LabRow,
} from "@grasp-os/shared/interview-lab";
import {
  approvedFactsSchema,
  interviewErrors,
  interviewFeedbackSchema,
  interviewSaveSchema,
} from "@grasp-os/shared/interview-links";
import { voiceOpenSchema } from "@grasp-os/shared/interview-voice";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { ResearchAudio } from "./audio.ts";
import type { Upload } from "./audio.ts";
import { ResearchCatalogStore } from "./catalog.ts";
import {
  emailLimitKeys,
  enrollmentConfig,
  verifyEnrollment,
  reserveEmail,
  sendInvitation,
  pruneEmailLimits,
} from "./invitations.ts";
import {
  approveProgress,
  emptyProgress,
  reviewInput,
  saveProgress,
  sessionOf,
} from "./progress.ts";
import {
  unknownConfiguration,
  matchesVersion,
  rubricFor,
  versionsOf,
  evaluateInterview,
  grader,
  joinInterview,
} from "./providers.ts";
import type { Interviewer } from "./providers.ts";
import {
  benchmarkOf,
  contactExpiresAt,
  detailOf,
  eraseContact,
  resultsOf,
  rowOf,
  noticeFor,
  profileErased,
  requiresRecording,
  withdrawn,
} from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { originOf, reviewConfig, voiceConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { labSpeech } from "./speech.ts";

// Anyone can request a link. Only a verified request may spend the mail
// budget. Public responses never identify prior participants or return
// credentials. A delivery completion cannot revive erased or rotated links.
// The study belongs to Grasp alone. One small SQLite object owns its invite
// index, responses and staff access log. No customer store or service binding.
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
// Keep evidence of staff access and deletion independently of the content.
// A random study ID is the only link. Never copy participant data here.
const auditRetention = 30 * day;
const pageSize = 100;
// Allow missed 30s heartbeats and a recording retry after two minutes.
// Neither activity nor closing a call can extend its one-hour deadline.
const voiceLease = 150_000;
const voiceLimit = 3_600_000;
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
const voiceAgents = (config: Awaited<ReturnType<typeof voiceConfig>>) =>
  config.LAB_ELEVENLABS_KEY === undefined
    ? new Map<string, Interviewer>()
    : versionsOf(config);
const clearReview = (record: StudyInterview) => {
  record.review = null;
  record.grader = null;
  record.findings = [];
  record.discovered = undefined;
  record.roleReview = undefined;
};

const reviewEnabled = (
  record: StudyInterview,
  config: Awaited<ReturnType<typeof reviewConfig>>
) =>
  config.LAB_MISTRAL_KEY !== undefined &&
  (!record.personaVersion?.factGuides || record.notice === noticeFor(record)) &&
  matchesVersion(
    versionsOf(config).get(record.invite.version),
    record.agent,
    record.configuration
  );

const retainUntil = (record: StudyInterview) =>
  record.createdAt + record.invite.retentionDays * day;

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
const instruction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open") }),
  z.strictObject({
    action: z.literal("participate"),
    input: z.int(),
    record: z.boolean().default(false),
  }),
  z.strictObject({ action: z.literal("removeRecording") }),
  z.strictObject({
    action: z.literal("save"),
    metrics: researchMetricsSchema.optional(),
    input: interviewSaveSchema.refine(
      ({ progress }) => progress.mode !== "type"
    ),
  }),
  z.strictObject({ action: z.literal("approve"), input: approvedFactsSchema }),
  z.strictObject({
    action: z.literal("giveFeedback"),
    input: interviewFeedbackSchema,
  }),
  z.strictObject({
    action: z.literal("openVoice"),
    input: voiceOpenSchema.refine(({ textOnly }) => !textOnly),
  }),
  z.strictObject({
    action: z.enum(["closeVoice", "discardVoice", "renewVoice"]),
    input: z.string().max(128),
  }),
  z.strictObject({ action: z.literal("withdraw") }),
  z.strictObject({ action: z.literal("delete") }),
]);

export interface Participant {
  id: string;
  session: string;
}

export class InterviewLab extends DurableObject<Settings> {
  readonly #audio: ResearchAudio;
  readonly #catalog: ResearchCatalogStore;
  #reviewing: string | null = null;

  constructor(ctx: DurableObjectState, env: Settings) {
    super(ctx, env);
    this.#audio = new ResearchAudio(ctx.storage.sql);
    this.#catalog = new ResearchCatalogStore(ctx.storage);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS interviews(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, review INTEGER, contact_expires INTEGER
    )`);
    // Interviews from before contact erasure are due at once: the alarm then
    // erases what is past its 30 days and schedules the rest. 1 is the
    // earliest time an alarm takes.
    const migrating =
      sql
        .exec(
          "SELECT 1 FROM pragma_table_info('interviews') WHERE name='contact_expires'"
        )
        .toArray().length === 0;
    if (migrating) {
      sql.exec(`ALTER TABLE interviews ADD COLUMN contact_expires INTEGER;
      UPDATE interviews SET contact_expires=1`);
    }
    // Nothing here links back to an interview or a participant: a random
    // key, so not even the storage order follows when interviews expired.
    sql.exec(`CREATE TABLE IF NOT EXISTS anonymous_benchmarks(id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS recipients(id TEXT PRIMARY KEY, email TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recipient_email ON recipients(email);
    CREATE INDEX IF NOT EXISTS expiry ON interviews(expires);
    CREATE INDEX IF NOT EXISTS due ON interviews(review) WHERE review IS NOT NULL;
    CREATE INDEX IF NOT EXISTS contact_due ON interviews(contact_expires) WHERE contact_expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS access_log(at INTEGER NOT NULL, staff TEXT NOT NULL, action TEXT NOT NULL, interview TEXT);
    CREATE INDEX IF NOT EXISTS recent_access ON access_log(interview,at);
    CREATE INDEX IF NOT EXISTS log_age ON access_log(at);`);
    if (migrating) {
      this.#arm();
    }
  }

  #arm() {
    const next = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT min(at) AS at FROM (SELECT min(expires) AS at FROM interviews UNION ALL SELECT min(review) AS at FROM interviews UNION ALL SELECT min(contact_expires) AS at FROM interviews UNION ALL SELECT min(at)+? AS at FROM access_log UNION ALL SELECT min(cleanup) AS at FROM audio)",
        auditRetention
      )
      .one().at;
    const cleanup = pruneEmailLimits(this.ctx.storage);
    if (next !== null || cleanup !== null) {
      this.ctx.waitUntil(
        this.ctx.storage.setAlarm(
          Math.max(1, Math.min(next ?? Infinity, cleanup ?? Infinity))
        )
      );
    }
  }

  #write(record: StudyInterview, schedule = true) {
    const { storage } = this.ctx;
    storage.kv.put(record.id, record);
    storage.kv.put(`row:${record.id}`, rowOf(record));
    storage.sql.exec(
      "INSERT INTO interviews(id,expires,review,contact_expires) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET expires=excluded.expires, review=excluded.review, contact_expires=excluded.contact_expires",
      record.id,
      record.expiresAt,
      record.reviewAt,
      contactExpiresAt(record)
    );
    if (schedule) {
      this.#arm();
    }
  }

  #erase(id: string, schedule = true) {
    this.#audio.remove(id);
    this.ctx.storage.kv.delete(id);
    this.ctx.storage.kv.delete(`row:${id}`);
    this.ctx.storage.sql.exec("DELETE FROM recipients WHERE id=?", id);
    this.ctx.storage.sql.exec("DELETE FROM interviews WHERE id=?", id);
    if (schedule) {
      this.#arm();
    }
  }

  #read(id: string) {
    const record = this.ctx.storage.kv.get<StudyInterview>(id);
    return record && record.expiresAt > Date.now() ? record : undefined;
  }

  #authorized(who: Participant, consent = true) {
    const record = this.#read(who.id);
    if (!record || record.revoked || record.session !== who.session) {
      throw noInterview();
    }
    if (
      consent &&
      (record.notice !== noticeFor(record) || record.state.consentAt === null)
    ) {
      throw interviewErrors.create("interview.not_participating");
    }
    return record;
  }

  #log(staff: string, action: string, id: string | null) {
    this.ctx.storage.sql.exec(
      "INSERT INTO access_log VALUES(?,?,?,?)",
      Date.now(),
      staff,
      action,
      id
    );
    this.#arm();
  }

  async #invitations(
    staff: string,
    command: Extract<LabCommand, { action: "list" | "create" }>
  ): Promise<LabResult> {
    const [config, enrollment] = await Promise.all([
      voiceConfig(this.env),
      command.action === "list" ? enrollmentConfig(this.env) : null,
    ]);
    const agents = voiceAgents(config);
    if (command.action === "list") {
      if (command.before === undefined) {
        this.#log(staff, "list", null);
      }
      const page = this.ctx.storage.sql
        .exec<{ id: string; seq: number }>(
          "SELECT id,seq FROM interviews WHERE seq<? AND expires>? ORDER BY seq DESC LIMIT ?",
          command.before ?? Number.MAX_SAFE_INTEGER,
          Date.now(),
          pageSize + 1
        )
        .toArray();
      const rows = page
        .slice(0, pageSize)
        .flatMap(
          ({ id }) => this.ctx.storage.kv.get<LabRow>(`row:${id}`) ?? []
        );
      return {
        type: "list",
        rows,
        versions: this.#availableVersions(agents),
        enrollmentConfigured:
          enrollment?.enabled === true && !!this.env.RESEARCH_AUDIO,
        before:
          page.length > pageSize ? (page[pageSize - 1]?.seq ?? null) : null,
      };
    }
    const link = await newLink();
    const prepared = this.#prepareInvite(command.invite, agents, staff);
    return prepared.type === "error" ? prepared : this.#issue(prepared, link);
  }

  #availableVersions(
    agents: Map<string, Interviewer>,
    labels = [...agents.keys()]
  ) {
    return labels.filter((label) => {
      const current = agents.get(label);
      const pinned = this.ctx.storage.kv.get<string | Interviewer>(
        `version:${label}`
      );
      if (pinned === undefined) {
        return current !== undefined;
      }
      return typeof pinned === "string"
        ? matchesVersion(current, pinned)
        : matchesVersion(current, pinned.agent, pinned);
    });
  }

  #prepareInvite(
    input: LabInvite,
    agents: Map<string, Interviewer>,
    staff: string | null
  ) {
    if (this.#catalog.settings().paused) {
      return paused;
    }
    const personaVersion = input.persona
      ? this.#catalog.resolve(input.persona)
      : undefined;
    if (personaVersion === null) {
      return {
        type: "error" as const,
        message: "Choose a current persona and try again.",
      };
    }
    // Only the role's public profile goes to the interviewer. The immutable
    // fact sheet belongs to the participant and the separate grader.
    const invite = personaVersion
      ? {
          ...input,
          name: personaVersion.name,
          company: personaVersion.company,
          team: personaVersion.team,
          title: personaVersion.title,
          kind: personaVersion.kind,
        }
      : input;
    const interviewer = agents.get(invite.version);
    if (interviewer === undefined) {
      return {
        type: "error" as const,
        message: "Set up a research agent before creating an interview.",
      };
    }
    // Keep comparisons meaningful even if a later deployment reuses a label.
    const activeVersions =
      staff === null
        ? this.#publicVersions(agents)
        : this.#availableVersions(agents);
    if (!activeVersions.includes(invite.version)) {
      return {
        type: "error" as const,
        message:
          "This version has changed. Give the new configuration its own version.",
      };
    }
    return {
      type: "ready" as const,
      invite,
      interviewer,
      activeVersions,
      personaVersion,
      participantName:
        staff !== null && personaVersion ? input.name : undefined,
      staff,
    };
  }

  #issue(
    prepared: {
      invite: LabInvite;
      interviewer: Interviewer;
      activeVersions: string[];
      personaVersion?: StudyInterview["personaVersion"];
      participantName?: string;
      staff: string | null;
    },
    { token, invitation }: Awaited<ReturnType<typeof newLink>>,
    mail?: { email: string; message: string }
  ) {
    const {
      invite,
      interviewer,
      activeVersions,
      personaVersion,
      participantName,
      staff,
    } = prepared;
    const { agent, ...metadata } = interviewer;
    this.ctx.storage.kv.put(`version:${invite.version}`, interviewer);
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    let returning;
    if (mail) {
      const { sql } = this.ctx.storage;
      const email = mail.email.toLowerCase();
      returning =
        sql
          .exec(
            "SELECT 1 FROM recipients JOIN interviews USING(id) WHERE email=? AND expires>? LIMIT 1",
            email,
            createdAt
          )
          .toArray().length > 0;
      sql.exec("INSERT INTO recipients VALUES(?,?)", id, email);
    }
    this.#write({
      ...mail,
      participantName,
      returning,
      delivery: mail ? "pending" : undefined,
      personaVersion,
      id,
      invite,
      agent,
      configuration: {
        ...metadata,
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

  #publicVersions(agents: Map<string, Interviewer>) {
    const settings = this.#catalog.settings();
    if (
      settings.paused ||
      !settings.publicRegistration ||
      !this.env.RESEARCH_AUDIO
    ) {
      return [];
    }
    return this.#availableVersions(agents, settings.versions);
  }

  async catalog(): Promise<ResearchCatalog> {
    const [config, voice] = await Promise.all([
      enrollmentConfig(this.env),
      voiceConfig(this.env),
    ]);
    const registrationOpen =
      config.enabled && this.#publicVersions(voiceAgents(voice)).length > 0;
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
      this.ctx.storage,
      keys,
      this.#catalog.settings().dailyLimit
    );
    this.#arm();
    return reserved;
  }

  async #send(id: string, url: string, previous?: string) {
    const record = this.#read(id);
    if (
      record?.email === undefined ||
      record.revoked ||
      record.invitation === null
    ) {
      return false;
    }
    const sent = await sendInvitation(this.env, {
      email: record.email,
      message: record.message ?? "",
      locale: record.invite.locale,
      url,
    });
    const current = this.#read(id);
    if (
      current &&
      !current.revoked &&
      (current.invitation === record.invitation || current.session !== null)
    ) {
      current.delivery = sent ? "sent" : "failed";
      if (!sent && previous !== undefined && current.session === null) {
        current.invitation = previous;
      }
      this.#write(current);
    }
    return sent;
  }

  async enroll(input: PublicEnrollment, ip: string): Promise<number> {
    const [config, voice] = await Promise.all([
      enrollmentConfig(this.env),
      voiceConfig(this.env),
    ]);
    const agents = voiceAgents(voice);
    if (!config.enabled || !this.#publicVersions(agents).length) {
      return 503;
    }
    if (!(await verifyEnrollment(this.env, input.turnstileToken, ip))) {
      return 403;
    }
    const [link, keys] = await Promise.all([
      newLink(),
      emailLimitKeys(input.email, ip),
    ]);
    // Re-check the active experiment and pin both choices after all awaits.
    const versions = this.#publicVersions(agents);
    const version = versions[Math.floor(Math.random() * versions.length)];
    if (version === undefined) {
      return 503;
    }
    const persona =
      input.role === "self" ? undefined : this.#catalog.choose(input.personaId);
    if (persona === null) {
      return 400;
    }
    const invite: LabInvite = {
      persona,
      version,
      locale: input.locale,
      retentionDays: this.#catalog.settings().retentionDays,
      name: input.name ?? "",
      title: input.title ?? "",
      team: input.team ?? "",
      company: input.company ?? "",
      kind: input.kind ?? "own",
    };
    const prepared = this.#prepareInvite(invite, agents, null);
    if (prepared.type === "error") {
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

  async #email(
    staff: string,
    command: Extract<LabCommand, { action: "email" }>
  ): Promise<LabResult> {
    const { invite, emails, message } = command;
    const [config, batch] = await Promise.all([
      voiceConfig(this.env),
      Promise.all(
        emails.map(async (email) => ({
          email,
          keys: await emailLimitKeys(email, null),
          link: await newLink(),
        }))
      ),
    ]);
    const prepared = this.#prepareInvite(invite, voiceAgents(config), staff);
    if (prepared.type === "error") {
      return prepared;
    }
    const issued = batch.flatMap(({ email, keys, link }) =>
      this.#reserve(keys) === "reserved"
        ? [this.#issue(prepared, link, { email, message })]
        : []
    );
    const deliveries = await Promise.all(
      issued.map(async ({ id, url }) => await this.#send(id, url))
    );
    const sent = deliveries.filter(Boolean).length;
    return { type: "delivery", sent, failed: emails.length - sent };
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
    const [keys, link, config] = await Promise.all([
      emailLimitKeys(before.email, null),
      newLink(),
      voiceConfig(this.env),
    ]);
    const record = this.#read(id);
    if (!record || record.revoked || record.invitation !== before.invitation) {
      return unavailable;
    }
    const prepared = this.#prepareInvite(
      record.invite,
      voiceAgents(config),
      staff
    );
    if (prepared.type === "error") {
      return prepared;
    }
    if (this.#reserve(keys) !== "reserved") {
      return {
        type: "error",
        message: "The email limit has been reached. Try again later.",
      };
    }
    this.#log(staff, "resend", id);
    record.invitation = link.invitation;
    record.delivery = "pending";
    this.#write(record);
    return (await this.#send(
      id,
      invitationUrl(this.env, id, link.token),
      before.invitation
    ))
      ? { type: "done" }
      : {
          type: "error",
          message: "The invitation could not be sent. Try again later.",
        };
  }

  async manage(staff: string, command: LabCommand): Promise<LabResult> {
    if (command.action === "list" || command.action === "create") {
      return await this.#invitations(staff, command);
    }
    switch (command.action) {
      case "research": {
        this.#log(staff, command.action, null);
        return {
          ...this.#catalog.research(),
          // Never in the order interviews expired: that could link one back.
          benchmarks: this.ctx.storage.sql
            .exec<{ data: string }>(
              "SELECT data FROM anonymous_benchmarks ORDER BY data"
            )
            .toArray()
            .map(
              ({ data }) =>
                // SAFETY: only #expire writes this table, each row an
                // AnonymousBenchmark as JSON.
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                JSON.parse(data) as AnonymousBenchmark
            ),
        };
      }
      case "settings":
      case "savePersona":
      case "archivePersona": {
        const result = this.#catalog.manage(command);
        this.#log(staff, command.action, null);
        return result ?? unavailable;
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
        const access = this.ctx.storage.sql
          .exec<{ at: number; staff: string; action: string }>(
            "SELECT at,staff,action FROM access_log WHERE interview=? AND at>? ORDER BY at DESC, rowid DESC LIMIT 10",
            id,
            Date.now() - auditRetention
          )
          .toArray();
        const interview = detailOf(record, access, this.#reviewing === id);
        if (record.recordingConsent !== undefined) {
          interview.recording = {
            consentedAt: record.recordingConsent,
            clips: this.#audio.clips(id),
          };
        }
        return { type: "detail", interview };
      }
      case "revoke": {
        record.revoked = true;
        record.finalUpload = undefined;
        record.reviewAt = null;
        record.session = null;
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
        clearReview(record);
        record.reviewAt = Date.now();
        record.reviewStatus = "pending";
        break;
      }
      default: {
        return command satisfies never;
      }
    }
    this.#write(record);
    return { type: "done" };
  }

  claim(who: Participant, invitation: string | null) {
    const record = this.#read(who.id);
    if (!record || record.revoked) {
      throw noInterview();
    }
    if (record.session !== who.session) {
      if (invitation === null || record.invitation !== invitation) {
        throw noInterview();
      }
      record.session = who.session;
      record.invitation = null;
      this.#write(record);
    }
    return {
      locale: record.invite.locale,
      recordingRequired: requiresRecording(record),
      participating: record.notice === noticeFor(record),
      recordingAvailable: this.env.RESEARCH_AUDIO !== undefined,
      recordingConsent:
        record.notice === noticeFor(record) &&
        record.recordingConsent !== undefined,
      recorded: (record.recordedMs ?? 0) > 0,
      expiresAt: retainUntil(record),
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

  results(who: Participant) {
    return resultsOf(this.#authorized(who, false), this.#reviewing === who.id);
  }

  #canUseVoice(record: StudyInterview) {
    return (
      !requiresRecording(record) ||
      (record.recordingConsent !== undefined && !!this.env.RESEARCH_AUDIO)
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

  async #join(who: Participant, input: z.output<typeof voiceOpenSchema>) {
    const config = await voiceConfig(this.env);
    const record = this.#voiceSession(who);
    const now = Date.now();
    if (activeVoice(record, now)) {
      throw interviewErrors.create("interview.voice_elsewhere");
    }
    // A disabled version or a missing secret spends no provider quota.
    if (
      !matchesVersion(
        voiceAgents(config).get(record.invite.version),
        record.agent,
        record.configuration
      )
    ) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    // Up to eight starts for a participant, including resumes and language
    // switches. Each agent must also cap its own conversation duration.
    if (record.voiceStarts >= 8) {
      throw interviewErrors.create("interview.limited");
    }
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
        record.configuration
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
      this.#write(record);
    }
  }

  #removeRecording(record: StudyInterview) {
    if (requiresRecording(record)) {
      record.voice = null;
    }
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
      this.#write(record);
    }
  }

  #recordingSession(who: Participant, pass: string) {
    const record = this.#read(who.id);
    if (
      !record ||
      record.revoked ||
      record.session !== who.session ||
      record.notice !== noticeFor(record) ||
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
    if (requiresRecording(record) && clip.channels !== 2) {
      return 400;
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
    this.#write(current);
    return 204;
  }

  async speech(who: Participant, body: string) {
    this.#voiceSession(who);
    const config = await voiceConfig(this.env);
    const record = this.#voiceSession(who);
    if (
      !matchesVersion(
        voiceAgents(config).get(record.invite.version),
        record.agent,
        record.configuration
      )
    ) {
      return new Response(null, { status: 503 });
    }
    // The guide runs before a call. Allow up to 60 short clips including
    // replays and language changes. The live conversation has its own audio.
    record.speechCharacters += Math.max(200, body.length);
    if (record.speechCharacters > 12_000) {
      return new Response(null, { status: 429 });
    }
    this.#write(record);
    const response = await labSpeech(
      new Request(`${originOf(this.env)}/api/speech`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      config
    );
    this.#voiceSession(who);
    return response;
  }

  #writeProgress(record: StudyInterview, changed: boolean, now: number) {
    if (changed) {
      clearReview(record);
      record.reviewStatus = record.reviewAttempts >= 3 ? "failed" : "pending";
      record.reviewAt = null;
    }
    if (
      record.state.progress?.person === "completed" &&
      record.reviewStatus === "pending" &&
      record.reviewAt === null &&
      record.reviewAttempts < 3
    ) {
      record.reviewAt = now + 2000;
    }
    this.#write(record);
  }

  async #save(
    who: Participant,
    state: StudyInterview["state"],
    {
      input,
      metrics,
    }: Extract<z.output<typeof instruction>, { action: "save" }>,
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
    // A close can precede the last upload. Leave the version untouched so
    // the same save can succeed once the first clip is durable.
    if (
      state.progress?.person === "completed" &&
      requiresRecording(record) &&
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
    notice: number,
    now: number,
    recordAudio: boolean
  ) {
    const { state } = record;
    if (
      notice !== noticeFor(record) ||
      (requiresRecording(record) && !recordAudio)
    ) {
      throw interviewErrors.create("interview.notice_changed");
    }
    // A second tab with an earlier choice cannot silently switch recording
    // on or off. Reopening the link recovers the choice already on file.
    if (
      record.notice === notice &&
      recordAudio !== (record.recordingConsent !== undefined)
    ) {
      throw interviewErrors.create("interview.notice_changed");
    }
    if (recordAudio && !this.env.RESEARCH_AUDIO) {
      throw interviewErrors.create("interview.invalid");
    }
    if (record.notice !== notice) {
      // A new choice only covers future calls. Never make clips from
      // an earlier notice available under this consent.
      if (record.notice !== null) {
        this.#audio.remove(record.id);
      }
      state.consentAt = now;
      record.configuration = {
        ...(record.configuration ?? unknownConfiguration),
        recordingEnabled: recordAudio,
        trainingAllowed: false,
      };
      record.recordingConsent = recordAudio ? now : undefined;
      record.recordedMs = recordAudio ? 0 : undefined;
      record.voice = null;
      record.finalUpload = undefined;
    }
    record.notice = notice;
    record.expiresAt = retainUntil(record);
    this.#write(record);
    return {
      notice,
      at: new Date(state.consentAt ?? now).toISOString(),
    };
  }

  async act(who: Participant, data: unknown) {
    const call = interviewErrors.parse("interview.invalid", instruction, data);
    if (call.action === "openVoice") {
      this.#authorized(who);
      return await this.#join(who, call.input);
    }
    // A gate rejection resets a Durable Object. Return expected errors out
    // of the gate and throw them only after it has opened again.
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        const record = this.#authorized(
          who,
          !["open", "participate", "withdraw", "delete"].includes(call.action)
        );
        const { state } = record;
        const now = Date.now();
        switch (call.action) {
          case "open": {
            if (state.progress && record.notice !== noticeFor(record)) {
              state.progress.told = false;
            }
            return sessionOf(state, record.invite, retainUntil(record));
          }
          case "participate": {
            return this.#participate(record, call.input, now, call.record);
          }
          case "removeRecording": {
            this.#removeRecording(record);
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
            return await this.#save(who, state, call, now);
          }
          case "approve": {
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
            if (
              !this.#canUseVoice(record) ||
              !renewVoice(record, call.input, now)
            ) {
              throw interviewErrors.create("interview.voice_not_started");
            }
            this.#write(record);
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
        return error instanceof Error
          ? error
          : new Error("Interview unavailable");
      }
    });
    if (result instanceof Error) {
      throw result;
    }
    return result;
  }

  // Only an interview that runs its course leaves its statistics. Deleting,
  // withdrawing or revoking it earlier leaves nothing.
  #expire(now: number) {
    const { kv, sql } = this.ctx.storage;
    for (const { id } of sql
      .exec<{ id: string }>(
        "SELECT id FROM interviews WHERE expires<=? LIMIT 100",
        now
      )
      .toArray()) {
      const expired = kv.get<StudyInterview>(id);
      const benchmark = expired && benchmarkOf(expired);
      this.ctx.storage.transactionSync(() => {
        if (benchmark) {
          sql.exec(
            "INSERT INTO anonymous_benchmarks(id,data) VALUES(?,?)",
            crypto.randomUUID(),
            JSON.stringify(benchmark)
          );
        }
        this.#erase(id, false);
      });
    }
  }

  #eraseContacts(now: number) {
    const { sql } = this.ctx.storage;
    for (const { id } of sql
      .exec<{ id: string }>(
        "SELECT id FROM interviews WHERE contact_expires<=? AND expires>? LIMIT 100",
        now,
        now
      )
      .toArray()) {
      const record = this.#read(id);
      if (!record) {
        // An index row without its interview must never stay due.
        sql.exec("UPDATE interviews SET contact_expires=NULL WHERE id=?", id);
        continue;
      }
      const due = contactExpiresAt(record);
      if (due !== null && due <= now) {
        eraseContact(record);
        sql.exec("DELETE FROM recipients WHERE id=?", id);
      }
      // The alarm schedules the next run once it is done.
      this.#write(record, false);
    }
  }

  override async alarm() {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM access_log WHERE at<=?", now - auditRetention);
    this.#expire(now);
    this.#eraseContacts(now);
    await this.#audio.clean(() => {
      this.#arm();
    }, this.env.RESEARCH_AUDIO);
    const [next] = sql
      .exec<{ id: string }>(
        "SELECT id FROM interviews WHERE review<=? AND expires>? ORDER BY review LIMIT 1",
        now,
        now
      )
      .toArray();
    const record = next && this.#read(next.id);
    if (!record?.state.progress) {
      if (record) {
        record.reviewAt = null;
        this.#write(record);
      }
      this.#arm();
      return;
    }
    // An interrupted review becomes retryable by staff, never an unbounded
    // stream of paid calls. A newer revision or deletion wins the race.
    record.reviewAt = null;
    record.reviewStatus = "failed";
    record.reviewAttempts += 1;
    this.#write(record);
    // Alarms are serialized. While this object is live, show the in-flight
    // review and refuse manual retries. After eviction staff can retry.
    this.#reviewing = record.id;
    try {
      const config = await reviewConfig(this.env);
      const live = this.#read(record.id);
      if (
        !live ||
        live.revoked ||
        live.reviewAttempts !== record.reviewAttempts ||
        reviewInput(live.state) !== reviewInput(record.state)
      ) {
        return;
      }
      const enabled = reviewEnabled(live, config);
      const result = enabled
        ? await evaluateInterview(
            config,
            record.invite.kind,
            record.state.progress,
            record.state.corrected,
            record.personaVersion,
            record.invite.persona?.variant
          ).catch(() => null)
        : null;
      const current = this.#read(record.id);
      if (
        !current ||
        current.revoked ||
        current.reviewAttempts !== record.reviewAttempts ||
        reviewInput(current.state) !== reviewInput(record.state)
      ) {
        return;
      }
      current.reviewStatus = enabled ? "failed" : "unavailable";
      if (result) {
        current.discovered = result.discovered;
        current.roleReview = result.roleReview;
        current.review = result.review;
        current.grader = grader;
        current.findings = result.findings;
        current.reviewStatus = "ready";
      }
      this.#write(current);
    } finally {
      this.#reviewing = null;
    }
  }
}
