import { createAuditEvent } from "@grasp-os/shared/audit";
import { teammateRecipientOf } from "@grasp-os/shared/inbound-mail";
import { log } from "@grasp-os/shared/log";
import { proposalHash } from "@grasp-os/shared/teammate-actions";
import type {
  TeammateAction,
  TeammateApprovalProposal,
} from "@grasp-os/shared/teammate-actions";
import { DurableObject } from "cloudflare:workers";
import { and, eq, inArray, ne, lt, or, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import migrations from "../db/agent-office/migrations/migrations.js";
import {
  teammateDecisions,
  teammateMailboxes,
  teammatePrincipals,
  teammateRuns,
} from "../db/core/schema.ts";
import { holds } from "../db/d1.ts";
import { migrateOnWake } from "../db/migrate.ts";
import { ObjectOutbox } from "../object-outbox.ts";
import { admitTeammate, runEngine } from "../workflows/engine.ts";

const replySchema = z.strictObject({
  id: z.string(),
  principal: z.string(),
  contact: z.email(),
  approvedBy: z.string().optional(),
  subject: z.string(),
  original: z.string(),
  messageId: z.string(),
  thread: z.string(),
  badge: z.enum(["verified", "outside", "unverified", "shared"]),
  address: z.email(),
  generation: z.int(),
});
type Reply = z.infer<typeof replySchema>;
type Decision = Extract<
  TeammateAction,
  { type: "approve" | "skip" | "dismiss" | "retry" }
>;
type Principal = typeof teammatePrincipals.$inferSelect;
interface Wake extends Record<string, SqlStorageValue> {
  id: string;
  phase: string;
  attempts: number;
}
const backoff = [5000, 15_000, 60_000, 300_000, 1_800_000];

interface Stored extends Record<string, SqlStorageValue> {
  at: number;
  edited: number;
  trust: "asks_first";
  attempt: number;
  content: string;
  draft: string;
  digest: string;
  status: TeammateApprovalProposal["status"];
}

const envelope = (reply: Reply, body: string) => ({
  id: reply.id,
  generation: reply.generation,
  from: reply.address,
  to: [reply.contact],
  cc: [],
  subject: /^re:/iu.test(reply.subject)
    ? reply.subject
    : `Re: ${reply.subject}`,
  text: body,
  headers: {
    "In-Reply-To": reply.messageId,
    References:
      reply.thread === reply.messageId
        ? reply.messageId
        : `${reply.thread} ${reply.messageId}`,
  },
});

interface ReplyGateway {
  grantReply: (message: unknown, conversation: unknown) => Promise<unknown>;
  send: (message: unknown, grant: unknown) => Promise<{ messageId: string }>;
}
const gatewayOf = (binding: unknown): binding is ReplyGateway =>
  binding !== null &&
  typeof binding === "object" &&
  typeof Reflect.get(binding, "grantReply") === "function" &&
  typeof Reflect.get(binding, "send") === "function";

const refused = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  [
    "E_DAILY_LIMIT_EXCEEDED",
    "E_RATE_LIMIT_EXCEEDED",
    "E_SENDER_NOT_VERIFIED",
    "E_VALIDATION_ERROR",
    "E_CONTENT_TOO_LARGE",
    "E_ACCOUNT_SUSPENDED",
  ].includes(error.code);

// The office is the sole writer of the proposal. D1 has only the sponsor
// index and status. Replaying a wake reuses the same run and event keys.
export class AgentOffice extends DurableObject<Env> {
  readonly #audit: ObjectOutbox;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    this.#audit = new ObjectOutbox(ctx, this.env, () => {
      this.#arm();
    });
  }
  #arm() {
    const { next } = this.ctx.storage.sql
      .exec<{ next: number | null }>("SELECT MIN(next_at) AS next FROM wakeups")
      .one();
    const due = Math.min(this.#audit.nextWake() ?? Infinity, next ?? Infinity);
    if (Number.isFinite(due)) {
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Math.max(Date.now(), due)));
    }
  }
  #queue(id: string, phase: string) {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO wakeups(id,phase,next_at) VALUES(?,?,?)",
      id,
      phase,
      Date.now() + 5000
    );
  }
  async #attempt(wake: Wake) {
    const { id, phase, attempts } = wake;
    const generation = this.#authority()?.generation;
    const { sql } = this.ctx.storage;
    try {
      if (phase === "authority") {
        await this.#pushAuthority(id);
      } else if (phase === "held") {
        await this.#releaseHeld();
      } else {
        await this.#sync(id, phase);
      }
      if (this.#authority()?.generation === generation) {
        sql.exec("DELETE FROM wakeups WHERE id=? AND phase=?", id, phase);
      }
      return true;
    } catch {
      if (this.#authority()?.generation !== generation) {
        return false;
      }
      const delay =
        backoff[
          phase === "authority" || phase === "held"
            ? Math.min(attempts, backoff.length - 1)
            : attempts
        ];
      this.ctx.storage.transactionSync(() => {
        const changed = sql
          .exec(
            "UPDATE wakeups SET attempts=attempts+1,next_at=? WHERE id=? AND phase=? AND attempts=? RETURNING id",
            delay === undefined ? null : Date.now() + delay,
            id,
            phase,
            attempts
          )
          .toArray();
        if (delay === undefined && changed.length) {
          sql.exec(
            "UPDATE proposals SET status='failed' WHERE id=? AND status IN ('approved','drafting')",
            id
          );
          this.#record(id, "teammate.sync_failed");
        }
      });
      if (delay === undefined) {
        this.#audit.deliverSoon();
      }
      log.warn("teammate.sync_failed", { id, phase, attempts });
      return false;
    } finally {
      this.#arm();
    }
  }
  override async alarm() {
    try {
      await this.#audit.drain();
      const due = this.ctx.storage.sql
        .exec<Wake>(
          "SELECT id,phase,attempts FROM wakeups WHERE next_at<=? ORDER BY next_at,rowid",
          Date.now()
        )
        .toArray();
      await Promise.all(due.map(async (wake) => await this.#attempt(wake)));
    } finally {
      this.#arm();
    }
  }
  #authority() {
    return this.ctx.storage.sql
      .exec<{
        principal: string;
        sponsor: string;
        generation: number;
        status: Principal["status"];
        synced: number;
      }>("SELECT * FROM authority")
      .toArray()[0];
  }
  #active(generation: number) {
    const current = this.#authority();
    return (
      current?.generation === generation &&
      current.status === "active" &&
      current.synced === 1
    );
  }
  async #pushAuthority(id: string) {
    const current = this.#authority();
    if (!current || current.principal !== id) {
      throw new Error("Missing teammate");
    }
    const { generation, principal, status, sponsor } = current;
    // A pause already blocks the office. Project it immediately even if
    // Connect is temporarily unreachable. Never activate before fencing.
    if (status !== "paused") {
      await this.env.CONNECT.fenceTeammate({ principal, generation });
    }
    const projected = await drizzle(this.env.DB)
      .update(teammatePrincipals)
      .set({ generation, status, sponsor })
      .where(
        and(
          eq(teammatePrincipals.id, principal),
          or(
            eq(teammatePrincipals.generation, generation - 1),
            and(
              eq(teammatePrincipals.generation, generation),
              eq(teammatePrincipals.status, status),
              eq(teammatePrincipals.sponsor, sponsor)
            )
          )
        )
      )
      .returning({ id: teammatePrincipals.id });
    if (!projected.length) {
      throw new Error("Teammate authority is out of sync");
    }
    if (status === "paused") {
      await this.env.CONNECT.fenceTeammate({ principal, generation });
    }
    if (status === "revoked") {
      // Include waits left behind by earlier sponsor or pause generations.
      const runs = await drizzle(this.env.DB)
        .select({ id: teammateRuns.id })
        .from(teammateRuns)
        .where(
          and(
            eq(teammateRuns.principal, principal),
            notInArray(teammateRuns.status, [
              "complete",
              "terminated",
              "errored",
            ])
          )
        );
      await Promise.all(
        runs.map(async (run) => {
          await runEngine(this.env).terminate(run.id);
        })
      );
    }
    const release =
      status === "active" && (await holds(this.env, memberMayAct(sponsor)));
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      if (
        !sql
          .exec(
            "UPDATE authority SET synced=1 WHERE generation=? AND synced=0 RETURNING principal",
            generation
          )
          .toArray().length
      ) {
        return;
      }
      if (release) {
        sql.exec("UPDATE proposals SET status='drafting' WHERE status='held'");
        sql.exec("DELETE FROM wakeups WHERE phase='held'");
        sql.exec(
          "INSERT OR REPLACE INTO wakeups(id,phase,next_at) SELECT id,status,? FROM proposals WHERE status IN ('drafting','pending')",
          Date.now()
        );
      }
    });
  }
  async #releaseHeld(throwIfInactive = true) {
    const authority = this.#authority();
    if (!authority || authority.status !== "active") {
      return;
    }
    if (!(await holds(this.env, memberMayAct(authority.sponsor)))) {
      if (throwIfInactive) {
        throw new Error("Sponsor inactive");
      }
      return;
    }
    const { sql } = this.ctx.storage;
    const promoted = this.ctx.storage.transactionSync(() => {
      if (!this.#active(authority.generation)) {
        return [];
      }
      const rows = sql
        .exec<{ id: string }>(
          "UPDATE proposals SET status='drafting' WHERE status='held' RETURNING id"
        )
        .toArray();
      sql.exec("DELETE FROM wakeups WHERE phase='held'");
      for (const { id } of rows) {
        this.#queue(id, "drafting");
      }
      return rows.map((row) => row.id);
    });
    await Promise.all(
      promoted.map(
        async (id) =>
          await this.#attempt({ id, phase: "drafting", attempts: 0 })
      )
    );
  }
  async changeAuthority(
    current: Principal,
    action: "pause" | "resume" | "revoke" | "reassignSponsor",
    actor: string,
    next?: string
  ) {
    const { id, generation, sponsor, status } = current;
    if (
      status === "revoked" ||
      (action === "pause" && status !== "active") ||
      (action === "resume" && status !== "paused") ||
      (action === "reassignSponsor" && next === undefined)
    ) {
      return false;
    }
    const { sql } = this.ctx.storage;
    const changed = this.ctx.storage.transactionSync(() => {
      sql.exec(
        "INSERT OR IGNORE INTO authority VALUES(?,?,?,?,1)",
        id,
        generation,
        status,
        sponsor
      );
      if (
        !sql
          .exec(
            "UPDATE authority SET generation=generation+1,status=?,sponsor=?,synced=0 WHERE generation=? AND principal=? AND status=? AND synced=1 RETURNING principal",
            {
              revoke: "revoked",
              pause: "paused",
              resume: "active",
              reassignSponsor: status,
            }[action],
            next ?? sponsor,
            generation,
            id,
            status
          )
          .toArray().length
      ) {
        return false;
      }
      // Fence the old workflow and approval token together. A claimed
      // delivery stays uncertain until its own gateway receipt arrives.
      sql.exec(
        "DELETE FROM wakeups WHERE id IN (SELECT id FROM proposals WHERE status IN ('drafting','pending','approved','held','failed'))"
      );
      if (action === "revoke") {
        sql.exec(
          "UPDATE proposals SET status='skipped',at=? WHERE status IN ('drafting','pending','approved','held','failed')",
          Date.now()
        );
      } else {
        sql.exec(
          "UPDATE mail_messages SET content=json_set(content,'$.generation',?) WHERE id IN (SELECT id FROM proposals WHERE status IN ('drafting','pending','approved','held','failed'))",
          generation + 1
        );
        sql.exec(
          "UPDATE proposals SET attempt=attempt+1,digest=lower(hex(randomblob(32))),status=CASE WHEN status='drafting' THEN 'held' WHEN status='approved' THEN 'pending' ELSE status END WHERE status IN ('drafting','pending','approved','failed')"
        );
      }
      this.#queue(id, "authority");
      this.#record(
        id,
        action === "reassignSponsor"
          ? "teammate.reassign_sponsor"
          : `teammate.${action}`,
        actor,
        next === undefined ? {} : { previousSponsor: sponsor, sponsor: next }
      );
      return true;
    });
    if (changed) {
      this.#audit.deliverSoon();
      const synced = await this.#attempt({
        id,
        phase: "authority",
        attempts: 0,
      });
      return synced ? true : ("pending" as const);
    }
    return false;
  }
  #record(
    id: string,
    action: string,
    userId?: string,
    detail: Record<string, string> = {}
  ) {
    this.#audit.add(
      createAuditEvent(
        {
          actor:
            userId === undefined
              ? { type: "system" }
              : { type: "person", userId },
          action,
          target: { type: "teammate_run", id },
          detail,
        },
        "core"
      )
    );
  }
  #read(id: string) {
    return this.ctx.storage.sql
      .exec<Stored>(
        "SELECT at,edited,trust,content,draft,digest,status,attempt FROM proposals JOIN mail_messages USING(id) WHERE id=?",
        id
      )
      .toArray()[0];
  }
  async #owner(reply: Reply, receiving = false) {
    return await drizzle(this.env.DB)
      .select({
        principal: teammatePrincipals.id,
        sponsor: teammatePrincipals.sponsor,
        activeSponsor: memberMayAct(teammatePrincipals.sponsor).mapWith(
          Boolean
        ),
        generation: teammatePrincipals.generation,
        display: teammateMailboxes.display,
        status: teammatePrincipals.status,
        focus: teammatePrincipals.focus,
        tone: teammatePrincipals.tone,
      })
      .from(teammatePrincipals)
      .innerJoin(
        teammateMailboxes,
        eq(teammateMailboxes.principal, teammatePrincipals.id)
      )
      .where(
        and(
          eq(teammatePrincipals.id, reply.principal),
          receiving
            ? ne(teammatePrincipals.status, "revoked")
            : eq(teammatePrincipals.status, "active"),
          receiving
            ? undefined
            : eq(teammatePrincipals.generation, reply.generation),
          eq(teammateMailboxes.address, reply.address),
          eq(teammateMailboxes.retired, false),
          receiving ? undefined : memberMayAct(teammatePrincipals.sponsor)
        )
      )
      .get();
  }
  async #sync(id: string, phase: string) {
    const row = this.#read(id);
    if (!row || row.status !== phase) {
      return;
    }
    const reply = replySchema.parse(JSON.parse(row.content));
    const { generation, principal } = reply;
    if (!this.#active(generation)) {
      return;
    }
    const owner = await this.#owner(reply);
    if (!owner) {
      throw new Error("Mailbox disabled");
    }
    const db = drizzle(this.env.DB);
    const { attempt } = row;
    const draftId = attempt === 0 ? id : `${id}-retry-${attempt}`;
    const start = async (runId: string, delivery: boolean) => {
      const pin = {
        type: "teammate",
        principal,
        generation,
        proposal: id,
        attempt,
        delivery,
      } as const;
      await db
        .insert(teammateRuns)
        .values({ id: runId, principal, generation, status: "queued" })
        .onConflictDoNothing();
      await admitTeammate(this.env, runId, pin);
    };
    if (phase === "drafting") {
      await start(draftId, false);
      return;
    }
    await db
      .insert(teammateDecisions)
      .values({
        id,
        sponsor: owner.sponsor,
        generation,
        status: row.status,
        digest: row.digest,
      })
      .onConflictDoUpdate({
        target: teammateDecisions.id,
        set: {
          status: row.status,
          digest: row.digest,
          sponsor: owner.sponsor,
          generation,
        },
        setWhere: or(
          lt(teammateDecisions.generation, generation),
          and(
            eq(teammateDecisions.generation, generation),
            phase === "pending" && attempt > 0
              ? inArray(teammateDecisions.status, ["approved", "failed"])
              : eq(
                  teammateDecisions.status,
                  phase === "dismissed" ? "unknown_outcome" : "pending"
                )
          )
        ),
      });
    if (phase === "approved" || phase === "skipped") {
      // A preserved draft has no waiting run under its new attempt.
      if (
        attempt > 0 &&
        !(await db
          .select({ id: teammateRuns.id })
          .from(teammateRuns)
          .where(eq(teammateRuns.id, draftId))
          .get())
      ) {
        if (phase === "approved") {
          await start(
            `${id}-delivery-${row.digest.slice(0, 16)}-${attempt}`,
            true
          );
        }
        return;
      }
      const sent = await runEngine(this.env).sendEvent(draftId, "decision", id);
      if (sent === "refused") {
        throw new Error("Decision delivery failed");
      }
      if (sent === "ended" && phase === "approved") {
        // A fresh run skips the expired wait. Its stable key survives a lost admission response.
        await start(
          `${id}-delivery-${row.digest.slice(0, 16)}-${attempt}`,
          true
        );
      }
    }
  }
  async receive(
    reply: Reply,
    introduction?: { memberId: string; contacts: string[] }
  ) {
    const { id, thread, contact, principal } = reply;
    const { sql } = this.ctx.storage;
    const owner = await this.#owner(reply, true);
    if (!owner) {
      return false;
    }
    const stored = this.ctx.storage.transactionSync(() => {
      sql.exec(
        "INSERT OR IGNORE INTO authority VALUES(?,?,?,?,1)",
        principal,
        owner.generation,
        owner.status,
        owner.sponsor
      );
      const authority = this.#authority();
      if (!authority || authority.status === "revoked") {
        return false;
      }
      if (sql.exec("SELECT 1 FROM inbox WHERE id=?", id).toArray().length) {
        return "duplicate";
      }
      if (introduction) {
        // An introduction establishes participants, never a reply to the colleague.
        for (const participant of introduction.contacts) {
          sql.exec(
            "INSERT OR IGNORE INTO mail_threads(id,contact,shared) VALUES(?,?,1)",
            reply.messageId,
            participant
          );
        }
        sql.exec("INSERT INTO inbox VALUES(?,?)", id, reply.badge);
        this.#record(id, "teammate.received", introduction.memberId, {
          introducedBy: introduction.memberId,
        });
        return "introduced";
      }
      const [parent] = sql
        .exec<{ shared: number }>(
          "SELECT shared FROM mail_threads WHERE id=? AND contact=?",
          thread,
          contact
        )
        .toArray();
      if (!parent || reply.badge !== "outside") {
        return false;
      }
      const badge = parent.shared ? "shared" : reply.badge;
      sql.exec(
        "INSERT OR IGNORE INTO mail_threads(id,contact,shared) SELECT ?,contact,shared FROM mail_threads WHERE id=?",
        reply.messageId,
        thread
      );
      sql.exec("INSERT INTO inbox VALUES(?,?)", id, badge);
      sql.exec(
        "INSERT INTO mail_messages VALUES(?,?,?)",
        id,
        thread,
        JSON.stringify({ ...reply, badge, generation: authority.generation })
      );
      const held = !owner.activeSponsor || !this.#active(authority.generation);
      sql.exec(
        "INSERT INTO proposals(id,draft,digest,status,at) VALUES(?,'','',?,?)",
        id,
        held ? "held" : "drafting",
        Date.now()
      );
      if (!held) {
        this.#queue(id, "drafting");
      } else if (authority.status === "active" && !owner.activeSponsor) {
        this.#queue(id, "held");
      }
      this.#record(id, "teammate.received");
      return held ? "held" : true;
    });
    if (stored === true || stored === "held" || stored === "introduced") {
      this.#audit.deliverSoon();
    }
    if (stored === "held") {
      this.#arm();
    }
    if (stored === true) {
      await this.#attempt({ id, phase: "drafting", attempts: 0 });
    }
    return stored !== false;
  }
  async draft(id: string, generation: number, attempt: number) {
    const row = this.#read(id);
    if (
      !row ||
      row.attempt !== attempt ||
      row.status !== "drafting" ||
      !this.#active(generation)
    ) {
      return row?.status ?? "missing";
    }
    const reply = replySchema.parse(JSON.parse(row.content));
    const owner = await this.#owner(reply);
    if (!owner || reply.generation !== generation) {
      return this.#retry(id, row, "drafting");
    }
    const { draftReply } = await import("./draft.ts");
    const result = await draftReply(
      this.env,
      owner.display,
      reply.subject,
      reply.original,
      { focus: owner.focus, tone: owner.tone }
    ).catch(() => null);
    if (!result) {
      return this.#retry(id, row, "drafting");
    }
    const status = "body" in result ? "pending" : "skipped";
    const body = "body" in result ? result.body : result.reason;
    const digest = await proposalHash(envelope(reply, body));
    const won = this.ctx.storage.transactionSync(() => {
      if (
        !this.#active(generation) ||
        this.#read(id)?.content !== row.content ||
        this.#read(id)?.attempt !== attempt
      ) {
        return false;
      }
      if (
        !this.ctx.storage.sql
          .exec(
            "UPDATE proposals SET status=?,draft=?,digest=? WHERE id=? AND status='drafting' RETURNING id",
            status,
            body,
            digest,
            id
          )
          .toArray().length
      ) {
        return false;
      }
      this.#queue(id, status);
      this.#record(
        id,
        status === "pending" ? "teammate.proposed" : "teammate.skipped"
      );
      return true;
    });
    if (won) {
      this.#audit.deliverSoon();
      await this.#attempt({ id, phase: status, attempts: 0 });
    }
    return this.#read(id)?.status ?? "missing";
  }
  async #reviewAgain(
    userId: string,
    decision: Decision,
    row: Stored | undefined
  ) {
    const { id } = decision;
    const current = this.#authority();
    if (
      !current ||
      current.sponsor !== userId ||
      row?.status !== "failed" ||
      row.digest !== decision.digest ||
      !this.#active(current.generation)
    ) {
      return false;
    }
    const reply = replySchema.parse(JSON.parse(row.content));
    if (reply.generation !== current.generation) {
      return false;
    }
    const phase = row.draft === "" ? "drafting" : "pending";
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "UPDATE proposals SET status=?,attempt=attempt+1 WHERE id=?",
        phase,
        id
      );
      this.#queue(id, phase);
      this.#record(id, "teammate.retry", userId);
    });
    this.#audit.deliverSoon();
    await this.#attempt({ id, phase, attempts: 0 });
    return true;
  }
  async decide(userId: string, decision: Decision) {
    const { id } = decision;
    const row = this.#read(id);
    if (decision.type === "retry") {
      return await this.#reviewAgain(userId, decision, row);
    }
    if (decision.type === "dismiss") {
      if (
        row?.status !== "unknown_outcome" ||
        row.digest !== decision.digest ||
        this.#authority()?.sponsor !== userId
      ) {
        return false;
      }
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "UPDATE proposals SET status='dismissed',at=? WHERE id=?",
          Date.now(),
          id
        );
        this.#record(id, "teammate.dismissed", userId);
        this.#queue(id, "dismissed");
      });
      this.#audit.deliverSoon();
      await this.#attempt({ id, phase: "dismissed", attempts: 0 });
      return true;
    }
    if (!row || row.status !== "pending" || row.digest !== decision.digest) {
      return false;
    }
    const reply: Reply = replySchema.parse(JSON.parse(row.content));
    const body = decision.type === "approve" ? decision.body : row.draft;
    const digest = await proposalHash(envelope(reply, body));
    const owner = await this.#owner(reply);
    if (owner?.sponsor !== userId) {
      return false;
    }
    const status = decision.type === "approve" ? "approved" : "skipped";
    const { sql } = this.ctx.storage;
    const won = this.ctx.storage.transactionSync(() => {
      if (!this.#active(reply.generation)) {
        return false;
      }
      if (
        !sql
          .exec(
            "UPDATE proposals SET at=?,edited=?,status=?,draft=?,digest=? WHERE id=? AND digest=? AND status='pending' RETURNING id",
            Date.now(),
            Number(row.edited === 1 || body !== row.draft),
            status,
            body,
            digest,
            id,
            decision.digest
          )
          .toArray().length
      ) {
        return false;
      }
      if (status === "approved") {
        sql.exec(
          "UPDATE mail_messages SET content=json_set(content,'$.approvedBy',?) WHERE id=?",
          userId,
          id
        );
      }
      this.#queue(id, status);
      this.#record(id, `teammate.${status}`, userId);
      return true;
    });
    if (won) {
      this.#audit.deliverSoon();
      await this.#attempt({ id, phase: status, attempts: 0 });
    }
    return won;
  }
  async deliver(id: string, generation: number, attempt: number) {
    const row = this.#read(id);
    if (!row || row.attempt !== attempt || row.status !== "approved") {
      return row?.status ?? "missing";
    }
    const reply: Reply = replySchema.parse(JSON.parse(row.content));
    const mail = envelope(reply, row.draft);
    if (
      reply.generation !== generation ||
      (await proposalHash(mail)) !== row.digest
    ) {
      throw new Error("Proposal changed");
    }
    const owner = await this.#owner(reply);
    if (!owner) {
      return this.#retry(id, row, "approved");
    }
    const { sql } = this.ctx.storage;
    // A local capture and receipt are the same durable insert. Before an
    // external call, reserve the key as unknown. Only a positive reply can
    // settle that key, never another attempt after losing the response.
    const local = import.meta.env.DEV;
    const message = {
      ...mail,
      from: { email: mail.from, name: owner.display },
      teammate: true,
    };
    const gateway: unknown = this.env.EMAIL;
    const managed = teammateRecipientOf(mail.from);
    let grant: unknown;
    if (!local) {
      if (!gatewayOf(gateway) || !managed) {
        return this.#retry(id, row, "approved");
      }
      try {
        grant = await gateway.grantReply(message, {
          name: owner.display,
          handle: managed.handle,
          number: managed.number,
          parent: reply.messageId,
          participants: mail.to,
        });
      } catch {
        return this.#retry(id, row, "approved");
      }
    }
    const capturedId = `<${id}@${mail.from.split("@")[1]}>`;
    const claimed = this.ctx.storage.transactionSync(() => {
      const current = this.#read(id);
      if (
        !this.#active(generation) ||
        current?.status !== "approved" ||
        current.attempt !== attempt ||
        current.digest !== row.digest
      ) {
        return false;
      }
      const status = local ? "sent" : "unknown_outcome";
      if (
        !sql
          .exec(
            "INSERT OR IGNORE INTO receipts VALUES(?,?,?) RETURNING id",
            id,
            status,
            local ? JSON.stringify({ ...mail, messageId: capturedId }) : null
          )
          .toArray().length
      ) {
        return false;
      }
      if (local) {
        sql.exec(
          "INSERT INTO mail_threads(id,contact) VALUES(?,?)",
          capturedId,
          reply.contact
        );
      }
      sql.exec(
        "UPDATE proposals SET status=?,at=? WHERE id=?",
        status,
        Date.now(),
        id
      );
      this.#record(id, local ? "teammate.sent" : "teammate.dispatch");
      return true;
    });
    if (!claimed) {
      return this.#read(id)?.status;
    }
    this.#audit.deliverSoon();
    if (!local && gatewayOf(gateway)) {
      let sent;
      try {
        sent = await gateway.send(message, grant);
      } catch (error) {
        if (refused(error)) {
          return this.#retry(id, row, "unknown_outcome");
        }
        return "unknown_outcome";
      }
      this.ctx.storage.transactionSync(() => {
        const parent = sent.messageId.startsWith("<")
          ? sent.messageId
          : `<${sent.messageId}>`;
        sql.exec(
          "INSERT OR IGNORE INTO mail_threads(id,contact) VALUES(?,?)",
          parent,
          reply.contact
        );
        sql.exec(
          "UPDATE receipts SET status='sent',delivery=? WHERE id=?",
          sent.messageId,
          id
        );
        sql.exec(
          "UPDATE proposals SET status='sent',at=? WHERE id=?",
          Date.now(),
          id
        );
        this.#record(id, "teammate.sent");
      });
      this.#audit.deliverSoon();
    }
    return "sent";
  }
  #retry(
    id: string,
    row: Stored,
    expected: "approved" | "unknown_outcome" | "drafting"
  ) {
    const { sql } = this.ctx.storage;
    const changed = this.ctx.storage.transactionSync(() => {
      if (
        !sql
          .exec(
            "UPDATE proposals SET status='failed' WHERE id=? AND status=? AND attempt=? AND digest=? RETURNING id",
            id,
            expected,
            row.attempt,
            row.digest
          )
          .toArray().length
      ) {
        return false;
      }
      // A definitive refusal can arrive after reassignment, while the
      // uncertain delivery was excluded from the generation change.
      const current = this.#authority();
      if (current) {
        sql.exec(
          "UPDATE mail_messages SET content=json_set(content,'$.generation',?) WHERE id=?",
          current.generation,
          id
        );
      }
      // Only a definitive refusal from the caller that claimed delivery
      // can release a receipt. A competing preflight must never release it.
      if (expected === "unknown_outcome") {
        sql.exec(
          "DELETE FROM receipts WHERE id=? AND status='unknown_outcome'",
          id
        );
      }
      this.#record(
        id,
        expected === "drafting" ? "teammate.draft_failed" : "teammate.refused"
      );
      return true;
    });
    if (changed) {
      this.#audit.deliverSoon();
    }
    return this.#read(id)?.status ?? "missing";
  }
  async list(userId: string): Promise<TeammateApprovalProposal[]> {
    const authority = this.#authority();
    if (authority?.sponsor !== userId) {
      return [];
    }
    if (
      authority.status === "active" &&
      this.ctx.storage.sql
        .exec("SELECT 1 FROM proposals WHERE status='held' LIMIT 1")
        .toArray().length
    ) {
      await this.#releaseHeld(false);
    }
    return this.ctx.storage.sql
      .exec<Stored>(
        "SELECT at,edited,trust,content,draft,digest,status FROM proposals JOIN mail_messages USING(id) ORDER BY at DESC,proposals.rowid DESC"
      )
      .toArray()
      .map(({ content, draft, digest, status, at, edited, trust }) => {
        const { id, contact, original, subject, badge, approvedBy }: Reply =
          replySchema.parse(JSON.parse(content));
        return {
          id,
          contact,
          original,
          subject,
          badge,
          body: draft,
          at,
          edited: edited === 1,
          approvedByYou: approvedBy === userId,
          trust,
          digest,
          status,
        };
      });
  }
}
