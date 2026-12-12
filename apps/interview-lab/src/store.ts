import { randomToken, sha256Hex } from "@grasp-os/shared/encoding";
import { labInviteDays, labNotice } from "@grasp-os/shared/interview-lab";
import type {
  LabCommand,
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

import {
  approveProgress,
  emptyProgress,
  saveProgress,
  sessionOf,
} from "./progress.ts";
import {
  agentsOf,
  evaluateInterview,
  grader,
  joinInterview,
} from "./providers.ts";
import { detailOf, rowOf } from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { originOf, reviewConfig, voiceConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { labSpeech } from "./speech.ts";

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
const voiceAgents = (config: Awaited<ReturnType<typeof voiceConfig>>) =>
  (config.LAB_ELEVENLABS_KEY?.trim() ?? "") === ""
    ? new Map<string, string>()
    : agentsOf(config);
const retainUntil = (record: StudyInterview) =>
  record.createdAt + record.invite.retentionDays * day;

// Rating and read-back saves can arrive while a grading request is in
// flight. Only changes to the material being evaluated invalidate it.
const reviewInput = (state: StudyInterview["state"]) => {
  const { progress } = state;
  return JSON.stringify([
    progress?.phase,
    progress?.lines,
    progress?.facts.length,
    progress?.facts.filter((fact) => fact.out).length,
  ]);
};
const noInterview = () => interviewErrors.create("interview.closed");
const unavailable: LabResult = {
  type: "error",
  message: "This interview is no longer available.",
};

const instruction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open") }),
  z.strictObject({ action: z.literal("participate"), input: z.int() }),
  z.strictObject({ action: z.literal("save"), input: interviewSaveSchema }),
  z.strictObject({ action: z.literal("approve"), input: approvedFactsSchema }),
  z.strictObject({
    action: z.literal("giveFeedback"),
    input: interviewFeedbackSchema,
  }),
  z.strictObject({ action: z.literal("openVoice"), input: voiceOpenSchema }),
  z.strictObject({
    action: z.literal("closeVoice"),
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
  #reviewing: string | null = null;

  constructor(ctx: DurableObjectState, env: Settings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS interviews(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, review INTEGER
    );
    CREATE INDEX IF NOT EXISTS expiry ON interviews(expires);
    CREATE INDEX IF NOT EXISTS due ON interviews(review) WHERE review IS NOT NULL;
    CREATE TABLE IF NOT EXISTS access_log(at INTEGER NOT NULL, staff TEXT NOT NULL, action TEXT NOT NULL, interview TEXT);
    CREATE INDEX IF NOT EXISTS recent_access ON access_log(interview,at);
    CREATE INDEX IF NOT EXISTS log_age ON access_log(at);`);
  }

  #arm() {
    const next = this.ctx.storage.sql
      .exec<{ at: number | null }>(
        "SELECT min(at) AS at FROM (SELECT min(expires) AS at FROM interviews UNION ALL SELECT min(review) AS at FROM interviews UNION ALL SELECT min(at)+? AS at FROM access_log)",
        auditRetention
      )
      .one().at;
    if (next !== null) {
      this.ctx.waitUntil(this.ctx.storage.setAlarm(next));
    }
  }

  #write(record: StudyInterview) {
    const { storage } = this.ctx;
    storage.kv.put(record.id, record);
    storage.kv.put(`row:${record.id}`, rowOf(record));
    storage.sql.exec(
      "INSERT INTO interviews(id,expires,review) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET expires=excluded.expires, review=excluded.review",
      record.id,
      record.expiresAt,
      record.reviewAt
    );
    this.#arm();
  }

  #erase(id: string) {
    this.ctx.storage.kv.delete(id);
    this.ctx.storage.kv.delete(`row:${id}`);
    this.ctx.storage.sql.exec("DELETE FROM interviews WHERE id=?", id);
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
      (record.notice !== labNotice || record.state.consentAt === null)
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
    const config = await voiceConfig(this.env);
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
        versions: [...agents.keys()],
        before:
          page.length > pageSize ? (page[pageSize - 1]?.seq ?? null) : null,
      };
    }
    const { invite } = command;
    const agent = agents.get(invite.version);
    if (agent === undefined) {
      return {
        type: "error",
        message: "Set up a research agent before creating an interview.",
      };
    }
    const token = randomToken();
    const invitation = await sha256Hex(token);
    // Keep comparisons meaningful even if a later deployment reuses a label.
    const versionKey = `version:${invite.version}`;
    const pinned = this.ctx.storage.kv.get<string>(versionKey);
    if (pinned !== undefined && pinned !== agent) {
      return {
        type: "error",
        message:
          "This version already belongs to another agent. Give the new agent its own version.",
      };
    }
    this.ctx.storage.kv.put(versionKey, agent);
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.#write({
      id,
      invite,
      agent,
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
    this.#log(staff, "create", id);
    return {
      type: "created",
      id,
      url: `${originOf(this.env)}/?i=${id}#${token}`,
    };
  }

  async manage(staff: string, command: LabCommand): Promise<LabResult> {
    if (command.action === "list" || command.action === "create") {
      return await this.#invitations(staff, command);
    }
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
        const interview = detailOf(record, access);
        if (this.#reviewing === id) {
          interview.reviewStatus = "pending";
        }
        return { type: "detail", interview };
      }
      case "revoke": {
        record.revoked = true;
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
          record.state.completedAt === null ||
          record.reviewAt !== null ||
          this.#reviewing === id
        ) {
          return {
            type: "error",
            message: "Wait for the interview and its review to finish.",
          };
        }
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
    return { locale: record.invite.locale, expiresAt: retainUntil(record) };
  }

  async #join(who: Participant, input: z.output<typeof voiceOpenSchema>) {
    const config = await voiceConfig(this.env);
    const record = this.#authorized(who);
    const now = Date.now();
    if (record.voice && record.voice.until > now) {
      throw interviewErrors.create("interview.voice_elsewhere");
    }
    // A disabled version or a missing secret spends no provider quota.
    if (voiceAgents(config).get(record.invite.version) !== record.agent) {
      throw interviewErrors.create("interview.voice_not_started");
    }
    // Up to eight starts for a participant, including resumes and language
    // switches. Each agent must also cap its own conversation duration.
    if (record.voiceStarts >= 8) {
      throw interviewErrors.create("interview.limited");
    }
    const pass = randomToken();
    record.voiceStarts += 1;
    record.voice = { pass, until: now + 60_000 };
    this.#write(record);
    try {
      const answer = await joinInterview(
        config,
        record.invite,
        record.agent,
        input,
        pass
      );
      if (this.#authorized(who).voice?.pass !== pass) {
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

  async speech(who: Participant, body: string) {
    this.#authorized(who);
    const config = await voiceConfig(this.env);
    const record = this.#authorized(who);
    if (voiceAgents(config).get(record.invite.version) !== record.agent) {
      return new Response(null, { status: 503 });
    }
    // Charge even refused or interrupted requests. The minimum bounds
    // requests for a single character as well as total speech.
    record.speechCharacters += Math.max(200, body.length);
    if (record.speechCharacters > 60_000) {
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
    this.#authorized(who);
    return response;
  }

  async #save(
    record: StudyInterview,
    input: z.output<typeof interviewSaveSchema>,
    now: number
  ) {
    const { state } = record;
    const previous = state.progress;
    const before = reviewInput(state);
    const saved = await saveProgress(state, input, now);
    if (!saved.saved) {
      return saved;
    }
    if (before !== reviewInput(state)) {
      record.notes = record.notes.filter(
        ({ line }) =>
          line === null ||
          (state.progress?.lines[line] !== undefined &&
            state.progress.lines[line]?.removed !== true &&
            previous?.lines[line]?.text === state.progress.lines[line]?.text)
      );
      record.review = null;
      record.grader = null;
      record.findings = [];
      record.reviewStatus = record.reviewAttempts >= 3 ? "failed" : "pending";
      record.reviewAt = null;
    }
    if (
      state.progress?.person === "completed" &&
      record.reviewStatus === "pending" &&
      record.reviewAt === null &&
      record.reviewAttempts < 3
    ) {
      record.reviewAt = now + 2000;
    }
    this.#write(record);
    return saved;
  }

  #participate(record: StudyInterview, notice: number, now: number) {
    const { state } = record;
    if (notice !== labNotice) {
      throw interviewErrors.create("interview.notice_changed");
    }
    if (record.notice !== labNotice) {
      state.consentAt = now;
    }
    record.notice = labNotice;
    record.expiresAt = retainUntil(record);
    this.#write(record);
    return {
      notice: labNotice,
      at: new Date(state.consentAt ?? now).toISOString(),
    };
  }

  async act(who: Participant, data: unknown): Promise<Response> {
    const call = interviewErrors.parse("interview.invalid", instruction, data);
    if (call.action === "openVoice") {
      this.#authorized(who);
      return Response.json(await this.#join(who, call.input));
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
            if (state.progress && record.notice !== labNotice) {
              state.progress.told = false;
            }
            return sessionOf(state, record.invite, retainUntil(record));
          }
          case "participate": {
            return this.#participate(record, call.input, now);
          }
          case "withdraw":
          case "delete": {
            this.#erase(record.id);
            return call.action === "delete"
              ? { deleted: true }
              : { withdrawn: true, at: new Date(now).toISOString() };
          }
          case "save": {
            return await this.#save(record, call.input, now);
          }
          case "approve": {
            const approval = await approveProgress(state, call.input, now);
            if (approval.approved) {
              this.#write(record);
            }
            return approval;
          }
          case "giveFeedback": {
            state.feedback = call.input.trim() || null;
            this.#write(record);
            return { feedback: state.feedback };
          }
          case "closeVoice": {
            if (record.voice?.pass === call.input) {
              record.voice = null;
              this.#write(record);
            }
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
    return Response.json(result);
  }

  override async alarm() {
    const { sql } = this.ctx.storage;
    const now = Date.now();
    sql.exec("DELETE FROM access_log WHERE at<=?", now - auditRetention);
    for (const { id } of sql
      .exec<{ id: string }>(
        "SELECT id FROM interviews WHERE expires<=? LIMIT 100",
        now
      )
      .toArray()) {
      this.#erase(id);
    }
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
        live.reviewAttempts !== record.reviewAttempts ||
        reviewInput(live.state) !== reviewInput(record.state)
      ) {
        return;
      }
      const enabled =
        config.LAB_MISTRAL_KEY !== undefined &&
        agentsOf(config).get(record.invite.version) === record.agent;
      const result = enabled
        ? await evaluateInterview(
            config,
            record.invite.kind,
            record.state.progress
          ).catch(() => null)
        : null;
      const current = this.#read(record.id);
      if (
        !current ||
        current.reviewAttempts !== record.reviewAttempts ||
        reviewInput(current.state) !== reviewInput(record.state)
      ) {
        return;
      }
      current.reviewStatus = enabled ? "failed" : "unavailable";
      if (result) {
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
