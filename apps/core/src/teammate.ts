import { actorOf, auditActorSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateErrors } from "@grasp-os/shared/teammates";
import type {
  Card,
  Decision,
  Input,
  Key,
  Profile,
  Reason,
  Receipt,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { wakeFor } from "./alarms.ts";
import { migrateOnWake } from "./db/migrate.ts";
import migrations from "./db/teammate/migrations/migrations.js";
import { CoreObject } from "./durable-objects.ts";
import { ObjectOutbox } from "./object-outbox.ts";
import {
  changeProfile,
  digest,
  eraseProfile,
  eventFor,
  live,
  permitted,
  personEdges,
  refuse,
  touch,
} from "./teammate-access.ts";
import type { Row } from "./teammate-access.ts";
import { targetOf, pageOf } from "./teammate-input.ts";
import type { Proof, Reference } from "./teammate-writing.ts";

// These columns are written only after validating the corresponding model result
// or bounded extraction. The SQLite schema also enforces JSON validity.
const stored = <T extends Proof | Reference[] | Reason[]>(
  text: string,
  shape: T extends unknown[] ? "array" : "object"
): T =>
  z
    .custom<T>(
      (value) =>
        value !== null &&
        typeof value === "object" &&
        Array.isArray(value) === (shape === "array")
    )
    .parse(JSON.parse(text));
interface Draft extends Record<string, SqlStorageValue> {
  id: string;
  thread_id: string;
  revision: number;
  epoch: number;
  attempt: string | null;
  state: Card["state"];
  lease_until: number | null;
  copied_by: string | null;
  copied_at: number | null;
  settled_at: number | null;
  decided_by: string | null;
  created_at: number;
  message_id: string;
  body: string | null;
  proof: string | null;
  reasons: string;
  failure: Card["failure"];
  updated_at: number;
  contact: string | null;
  contact_hash: string | null;
  subject: string;
  task: string;
  files: string;
  audience: "member" | "former" | "outside";
  author: string | null;
  participant: string | null;
  sync_version: number;
}
interface Book extends Record<string, SqlStorageValue> {
  version: number;
  body: string;
  created_at: number;
}
interface Job {
  kind: string;
  lookup: string;
  operation_id: string;
  teammate_id: string;
}
const iso = (ms: number) => new Date(ms).toISOString();
const actor = (row: Row) =>
  auditActorSchema.parse({
    type: "teammate",
    teammateId: row.id,
    ownerId: row.owner_id,
    generation: row.generation,
  });
const joined =
  "t.contact,t.contact_hash,t.subject,t.audience,t.person_id participant,m.person_id author from drafts d join threads t on d.thread_id=t.id join messages m on m.id=d.message_id";
const fields = `select d.*,m.files,m.body task,${joined}`;
type Summary = Pick<
  Draft,
  | "id"
  | "thread_id"
  | "subject"
  | "updated_at"
  | "contact"
  | "author"
  | "participant"
  | "contact_hash"
>;
export class Teammate extends CoreObject {
  readonly #sql = this.ctx.storage.sql;
  readonly #outbox: ObjectOutbox;
  #tail = Promise.resolve(true);
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    this.#outbox = new ObjectOutbox(ctx, this.env, () => {
      this.#wake();
    });
  }
  async #serial<T>(run: () => Promise<T>): Promise<T> {
    const before = this.#tail;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#tail = promise;
    await before;
    try {
      return await run();
    } finally {
      resolve(true);
    }
  }
  #wake() {
    wakeFor(this.ctx, [
      () => this.#outbox.nextWake(),
      () =>
        this.#sql
          .exec<{ at: number | null }>(
            "select min(at) at from (select min(sync_due) at from drafts union all select min(lease_until) from drafts where state='writing' union all select prepare_until from meta)"
          )
          .one().at,
    ]);
  }
  #commit(event: AuditEvent, write: () => void) {
    this.#outbox.refuseWhenFull();
    this.ctx.storage.transactionSync(() => {
      write();
      this.#outbox.add(event);
    });
    this.#outbox.deliverSoon();
    this.#wake();
  }
  #version() {
    return this.#sql
      .exec<{ n: number }>(
        "update meta set next_version=next_version+1 where terminal=0 returning next_version n"
      )
      .one().n;
  }
  #book() {
    return this.#sql
      .exec<Book>(
        "select * from playbook_versions order by version desc limit 1"
      )
      .one();
  }
  #draft(id: string) {
    const [row] = this.#sql.exec<Draft>(`${fields} where d.id=?`, id).toArray();
    return row ?? refuse("not_found");
  }
  prepare(id: string, body: string, until: number) {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        "insert into meta(singleton,teammate_id,next_version,prepare_until) values(1,?,0,?)",
        id,
        until
      );
      this.#sql.exec(
        "insert into playbook_versions(version,body,created_at) values(1,?,?)",
        body,
        Date.now()
      );
    });
    this.#wake();
  }
  async calendar(by: Identity, input: Input<"calendar">): Promise<Profile> {
    const { changeCalendar } = await import("./teammate-calendar.ts");
    return await this.#serial(
      async () => await changeCalendar(this.env, by, input)
    );
  }
  async update(by: Identity, input: Input<"update">): Promise<Profile> {
    return await this.#serial(
      async () => await changeProfile(this.env, by, input)
    );
  }
  async erase(by: Identity, input: Key, address?: string): Promise<Receipt> {
    return await this.#serial(
      async () => await eraseProfile(this.env, by, input, address)
    );
  }
  async playbook(
    user: string,
    key: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    const page = await pageOf(this.env, user, "book", key);
    const rows = this.#sql
      .exec<Book>(
        "select * from playbook_versions where version<? order by version desc limit ?",
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.limit + 1
      )
      .toArray();
    const result = await page.finish(
      rows.map(({ version, body, created_at }) => ({
        version,
        body,
        createdAt: iso(created_at),
      })),
      (item) => [item.version, ""]
    );
    await live(this.env, user, key, "owner");
    return result;
  }
  async savePlaybook(by: Identity, key: Input<"savePlaybook">) {
    return await this.#serial(async () => {
      await live(this.env, by.userId, key, "owner");
      if (this.#book().version !== key.version) {
        return refuse("conflict");
      }
      const version = key.version + 1;
      this.#commit(
        eventFor(actorOf(by), key, "playbook.saved", { version }),
        () => {
          this.#sql.exec(
            "insert into playbook_versions values(?,?,?,?)",
            version,
            key.body,
            by.userId,
            Date.now()
          );
        }
      );
      return { version };
    });
  }
  async #allowed(key: Key, draft: Summary) {
    const edges = [
      ...(draft.author === null
        ? []
        : [{ kind: "person" as const, lookup: draft.author }]),
      ...(draft.participant === null
        ? []
        : [{ kind: "person" as const, lookup: draft.participant }]),
      ...(draft.contact_hash === null
        ? []
        : [{ kind: "address" as const, lookup: draft.contact_hash }]),
    ];
    if (
      edges.length &&
      (await drizzle(this.env.DB).get<{ ok: number }>(
        sql`select 1 ok where ${permitted(key.teammateId, edges)}`
      )) === undefined
    ) {
      refuse("not_found");
    }
  }
  async assign(by: Identity, input: Input<"assign">): Promise<Receipt> {
    const { teammateId, generation, subject, task, suggestTimes } = input;
    const key = { teammateId, generation };
    const check = async () => {
      await live(this.env, by.userId, key, "public", true);
    };
    const row = await live(this.env, by.userId, key, "public", true);
    if (suggestTimes && row.starter !== "demos") {
      return refuse("invalid");
    }
    const target = await targetOf(this.env, by, input.to, row.outside_mail);
    const { references } = await import("./teammate-writing.ts");
    const files = await references(this.env, input.files, check);
    const request = await digest(this.env, [
      "assign",
      by.userId,
      teammateId,
      input.key,
    ]);
    const hash = await digest(this.env, [
      target.address,
      subject,
      task,
      files.map((file) => file.digest),
      suggestTimes,
    ]);
    const edges = [
      ...(await personEdges(this.env, by.userId)),
      ...(target.person === null
        ? [{ kind: "address" as const, lookup: target.hash }]
        : await personEdges(this.env, target.person)),
    ];
    const job = await this.#serial(async () => {
      await check();
      const [prior] = this.#sql
        .exec<{ id: string; input_hash: string }>(
          "select id,input_hash from messages where request_key=?",
          request
        )
        .toArray();
      if (prior) {
        return prior.input_hash === hash
          ? { id: prior.id }
          : refuse("conflict");
      }
      if (
        this.#sql
          .exec(
            "select 1 from erasure_cleanup where kind='request' and lookup=?",
            request
          )
          .toArray().length
      ) {
        return refuse("forbidden");
      }
      if (
        target.person === null &&
        this.#sql
          .exec(
            "select 1 from erasure_cleanup where kind='address' and lookup=?",
            target.hash
          )
          .toArray().length > 0
      ) {
        return refuse("forbidden");
      }
      const db = drizzle(this.env.DB);
      const guard = permitted(teammateId, edges);
      const [first, ...rest] = touch(this.env, teammateId, edges, guard);
      if (!first) {
        return refuse("invalid");
      }
      await db.batch([first, ...rest]);
      if (
        (await db.get<{ ok: number }>(
          sql`select 1 ok from teammates where id=${teammateId} and generation=${generation} and state='active' and ${guard} and (select id from users where lower(email)=${target.address}) is ${target.person}`
        )) === undefined
      ) {
        return refuse("forbidden");
      }
      const id = `tmmsg_${crypto.randomUUID()}`;
      const thread = `tmthread_${crypto.randomUUID()}`;
      const draftId = `tmdraft_${crypto.randomUUID()}`;
      const attempt = crypto.randomUUID();
      const now = Date.now();
      this.#commit(
        eventFor(actorOf(by), key, "assigned", { draftId, origin: "form" }),
        () => {
          this.#sql.exec(
            "insert into threads values(?,?,?,?,?,?,1,?,?)",
            thread,
            target.address,
            target.hash,
            target.person,
            target.audience,
            subject,
            now,
            now
          );
          this.#sql.exec(
            "insert into messages(id,thread_id,kind,request_key,input_hash,person_id,recipient,subject,body,files,suggest_times,created_at) values(?,?,'assignment',?,?,?,?,?,?,?,?,?)",
            id,
            thread,
            request,
            hash,
            by.userId,
            target.address,
            subject,
            task,
            JSON.stringify(files),
            Number(suggestTimes),
            now
          );
          this.#sql.exec(
            "insert into drafts(id,thread_id,message_id,state,revision,epoch,attempt,lease_until,reasons,sync_version,sync_due,created_at,updated_at) values(?,?,?,'writing',1,1,?,?,?,?,?,?,?)",
            draftId,
            thread,
            id,
            attempt,
            now + 120_000,
            JSON.stringify([target.person === null ? "outside" : "internal"]),
            this.#version(),
            now,
            now,
            now
          );
        }
      );
      return { id, draftId };
    });
    if (job.draftId !== undefined) {
      await this.#write(row, job.draftId);
    }
    await live(this.env, by.userId, key);
    return { id: job.id };
  }
  async #write(row: Row, id: string) {
    if (row.owner_id === null) {
      return;
    }
    const key = { teammateId: row.id, generation: row.generation };
    const draft = this.#draft(id);
    const book = this.#book();
    const reader = row.owner_id;
    const check = async () => {
      await this.#allowed(key, draft);
      await live(this.env, reader, key, "owner", true);
      const current = this.#draft(id);
      if (
        draft.attempt === null ||
        current.attempt !== draft.attempt ||
        current.epoch !== draft.epoch ||
        (current.lease_until ?? 0) <= Date.now() ||
        this.#book().version !== book.version
      ) {
        refuse("conflict");
      }
    };
    const trigger = actor(row);
    let result: { proof: Proof; reasons: Reason[] } | undefined;
    try {
      if (
        draft.contact === null ||
        draft.audience === "former" ||
        draft.author === null
      ) {
        throw teammateErrors.create("teammate.changed");
      }
      const { writeDraft } = await import("./teammate-writing.ts");
      const suggestTimes =
        this.#sql
          .exec<{ suggest_times: number }>(
            "select suggest_times from messages where thread_id=?",
            draft.thread_id
          )
          .one().suggest_times === 1;
      result = await writeDraft(this.env, {
        reader,
        trigger,
        provenance: [row.id, id],
        setup: {
          name: row.name,
          role: row.role,
          hue: row.hue,
          shape: row.shape,
          starter: row.starter,
          playbook: book.body,
          outsideMail: row.outside_mail,
        },
        subject: draft.subject,
        task: draft.task,
        audience: draft.audience,
        files: stored<Reference[]>(draft.files, "array"),
        suggestTimes,
        sample: false,
        check,
        bookVersion: book.version,
      });
    } catch {
      log.warn("teammate.writing_failed", { draftId: id });
    }
    await this.#serial(async () => {
      try {
        await check();
      } catch {
        return;
      }
      const now = Date.now();
      const body = result?.proof.body ?? draft.body;
      this.#commit(
        eventFor(trigger, key, "draft.written", {
          draftId: id,
          revision: draft.revision + 1,
          outcome: result ? "written" : "writing",
        }),
        () => {
          this.#sql.exec(
            "update drafts set state='review',revision=revision+1,attempt=null,lease_until=null,body=?,proof=?,reasons=?,failure=?,sync_version=?,sync_due=?,updated_at=? where id=? and attempt=?",
            body === "" ? null : body,
            result ? JSON.stringify(result.proof) : draft.proof,
            result ? JSON.stringify(result.reasons) : draft.reasons,
            result ? null : "writing",
            this.#version(),
            now,
            now,
            id,
            draft.attempt
          );
        }
      );
    });
    await this.#project(id);
  }
  async threads(
    user: string,
    key: Input<"threads">
  ): ReturnType<TeammatesApi["threads"]> {
    await live(this.env, user, key, "review");
    const page = await pageOf(this.env, user, "threads", key);
    const rows = this.#sql
      .exec<Summary>(
        `select d.id,d.thread_id,d.updated_at,${joined} where d.state!='dismissed' and (d.updated_at,d.id)<(?,?) order by d.updated_at desc,d.id desc limit ?`,
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.id,
        page.limit + 1
      )
      .toArray();
    const { items, next } = await page.finish(rows, (row) => [
      row.updated_at,
      row.id,
    ]);
    const visible = await Promise.all(
      items.map(async (row) => {
        try {
          await this.#allowed(key, row);
          return row;
        } catch {
          return null;
        }
      })
    );
    const result = {
      next,
      items: visible.flatMap((row) =>
        row
          ? [
              {
                threadId: row.thread_id,
                subject: row.subject,
                contact: row.contact,
                draftId: row.id,
                updatedAt: iso(row.updated_at),
              },
            ]
          : []
      ),
    };
    await live(this.env, user, key, "review");
    return result;
  }
  async messages(
    user: string,
    key: Input<"messages">
  ): ReturnType<TeammatesApi["messages"]> {
    const [row] = this.#sql
      .exec<{ id: string; draft: string; at: number }>(
        "select m.id,d.id draft,m.created_at at from messages m join drafts d on d.message_id=m.id where m.thread_id=?",
        key.threadId
      )
      .toArray();
    if (!row) {
      return refuse("not_found");
    }
    const card = await this.draft(user, { ...key, draftId: row.draft });
    return {
      items: [
        {
          id: row.id,
          kind: "assignment",
          at: iso(row.at),
          body: card.task,
          files: card.sources.filter((source) => source.kind === "reference"),
        },
      ],
      next: null,
    };
  }
  async projection(user: string, key: Input<"draft">, version: number) {
    const draft = this.#draft(key.draftId);
    await this.#allowed(key, draft);
    const row = await live(this.env, user, key, "review", true);
    const current = this.#draft(key.draftId);
    if (current.state === "dismissed" || current.sync_version !== version) {
      return null;
    }
    return {
      ...key,
      name: row.name,
      hue: row.hue,
      shape: row.shape,
      state: current.state,
      revision: current.revision,
      failure: current.failure,
      dueAt: null,
    };
  }
  async #covered(proof: Proof | null, key: Key, row: Row) {
    const { stillCovered } = await import("./teammate-calendar.ts");
    return (
      proof === null ||
      proof.slots.length === 0 ||
      (await stillCovered(this.env, key, row.owner_id, proof.grantIds))
    );
  }
  async draft(user: string, key: Input<"draft">): Promise<Card> {
    const row = await live(this.env, user, key, "review");
    const draft = this.#draft(key.draftId);
    await this.#allowed(key, draft);
    const proof: Proof | null =
      draft.proof === null ? null : stored<Proof>(draft.proof, "object");
    const { checkCompanyEvidence } = await import("./company-evidence.ts");
    const { previews } = await import("./teammate-writing.ts");
    const covered = await this.#covered(proof, key, row);
    const checked = proof
      ? await checkCompanyEvidence(this.env, user, {
          pins: proof.pins,
          nowMs: Date.now(),
        })
      : null;
    if (checked?.state === "unavailable") {
      return refuse("unavailable");
    }
    if (checked?.state === "withdrawn") {
      await this.#serial(async () => {
        await live(this.env, user, key, "review");
        if (this.#draft(draft.id).revision !== draft.revision) {
          return;
        }
        const now = Date.now();
        this.ctx.storage.transactionSync(() => {
          this.#sql.exec(
            "update drafts set body=null,proof=null,revision=revision+1,sync_version=?,sync_due=?,updated_at=?,reasons=? where id=?",
            this.#version(),
            now,
            now,
            JSON.stringify([
              "changed",
              draft.audience === "outside" ? "outside" : "internal",
            ]),
            draft.id
          );
        });
        this.#wake();
      });
      return await this.draft(user, key);
    }
    await this.#allowed(key, draft);
    await live(this.env, user, key, "review");
    if (this.#draft(draft.id).revision !== draft.revision) {
      return refuse("conflict");
    }
    const current =
      covered &&
      checked?.state === "current" &&
      proof?.bookVersion === this.#book().version &&
      proof?.role === row.role;
    const visible = current ? proof : null;
    const reasons: Reason[] = stored<Reason[]>(draft.reasons, "array");
    if (proof && !current) {
      reasons.unshift("changed");
    }
    return Teammate.#card(
      row,
      draft,
      visible,
      reasons,
      visible
        ? previews(
            checked?.evidence ?? [],
            stored<Reference[]>(draft.files, "array"),
            visible.cited
          )
        : []
    );
  }
  static #actions(row: Row, draft: Draft, visible: Proof | null) {
    const actions: Card["actions"] = [];
    if (draft.state === "review") {
      actions.push("dismissDraft");
      if (
        row.state === "active" &&
        draft.author !== null &&
        draft.contact !== null &&
        (draft.audience !== "outside" || row.outside_mail === "review")
      ) {
        actions.push("redraft");
        if (visible && draft.body !== null && visible.noReplyReason === null) {
          actions.push("copyDraft");
        }
      }
    }
    return actions;
  }
  static #card(
    row: Row,
    draft: Draft,
    visible: Proof | null,
    reasons: Reason[],
    sources: Card["sources"]
  ): Card {
    const actions = Teammate.#actions(row, draft, visible);
    return {
      teammateId: row.id,
      generation: row.generation,
      draftId: draft.id,
      revision: draft.revision,
      threadId: draft.thread_id,
      state: draft.state,
      to: draft.contact,
      subject: draft.subject,
      task: draft.task,
      body: visible ? draft.body : null,
      block: visible?.block ?? "",
      missing: visible?.missing ?? null,
      noReplyReason: visible?.noReplyReason ?? null,
      reviewReason: reasons[0] ?? "missing",
      reasons,
      failure: draft.failure,
      sources,
      slots: visible?.slots ?? [],
      actions,
      updatedAt: iso(draft.updated_at),
    };
  }
  async decide(by: Identity, key: Decision, redraft: boolean): Promise<Card> {
    const row = await this.#serial(async () => {
      const previous = this.#draft(key.draftId);
      await this.#allowed(key, previous);
      const profile = await live(this.env, by.userId, key, "review", redraft);
      const draft = this.#draft(key.draftId);
      if (
        draft.revision !== key.revision ||
        draft.state !== "review" ||
        previous.revision !== key.revision
      ) {
        return refuse("conflict");
      }
      if (
        redraft &&
        (draft.author === null ||
          draft.contact === null ||
          (draft.audience === "outside" && profile.outside_mail === "off"))
      ) {
        return refuse("changed");
      }
      const now = Date.now();
      this.#commit(
        eventFor(
          actorOf(by),
          key,
          redraft ? "draft.redrafted" : "draft.dismissed",
          { draftId: draft.id, revision: draft.revision + 1 }
        ),
        () => {
          this.#sql.exec(
            "update drafts set state=?,revision=revision+1,settled_at=?,attempt=?,lease_until=?,decided_by=?,sync_version=?,sync_due=?,updated_at=?,failure=null where id=?",
            redraft ? "writing" : "dismissed",
            redraft ? null : now,
            redraft ? crypto.randomUUID() : null,
            redraft ? now + 120_000 : null,
            by.userId,
            this.#version(),
            now,
            now,
            draft.id
          );
        }
      );
      return profile;
    });
    await (redraft
      ? this.#write(row, key.draftId)
      : this.#project(key.draftId));
    return await this.draft(by.userId, key);
  }
  async #project(id: string) {
    const [d] = this.#sql
      .exec<{
        teammate_id: string;
        author: string | null;
        created_at: number;
        sync_version: number;
        state: string;
        failure: string | null;
        updated_at: number;
        sync_attempts: number;
      }>(
        "select teammate_id,sync_version,state,failure,updated_at,sync_attempts,d.created_at,m.person_id author from drafts d join messages m on m.id=d.message_id cross join meta where d.id=? and sync_due is not null",
        id
      )
      .toArray();
    if (!d) {
      return;
    }
    try {
      const projected = await this.env.DB.prepare(
        `insert into teammate_drafts(teammate_id,draft_id,sync_version,state,failure,updated_at,requester_key,requested_at) select ?,?,?,?,?,?,?,? where exists(select 1 from teammates where id=? and state!='erased' and erasure_floor<?) on conflict(teammate_id,draft_id) do update set sync_version=excluded.sync_version,state=excluded.state,failure=excluded.failure,requester_key=excluded.requester_key,updated_at=excluded.updated_at where excluded.sync_version>teammate_drafts.sync_version`
      )
        .bind(
          d.teammate_id,
          id,
          d.sync_version,
          d.state,
          d.failure,
          d.updated_at,
          d.author === null
            ? null
            : await digest(this.env, ["requests", d.author]),
          d.created_at,
          d.teammate_id,
          d.sync_version
        )
        .run();
      if (!projected.meta.changes) {
        const row = await this.env.DB.prepare(
          "select sync_version from teammate_drafts where teammate_id=? and draft_id=?"
        )
          .bind(d.teammate_id, id)
          .first<number>("sync_version");
        if (row !== d.sync_version) {
          // A floor advance may be awaiting local reconciliation. Keep this snapshot dirty.
          this.#sql.exec(
            "update drafts set sync_due=? where id=? and sync_version=?",
            Date.now() + 5000,
            id,
            d.sync_version
          );
          this.#wake();
          return;
        }
      }
      this.#sql.exec(
        "update drafts set sync_due=null,sync_attempts=0 where id=? and sync_version=?",
        id,
        d.sync_version
      );
    } catch {
      if (d.sync_attempts >= 4) {
        log.error("teammate.projection_failed", { draftId: id });
      }
      this.#sql.exec(
        "update drafts set sync_attempts=sync_attempts+1,sync_due=? where id=? and sync_version=?",
        Date.now() + ([5000, 15_000, 45_000][d.sync_attempts] ?? 60_000),
        id,
        d.sync_version
      );
    }
    this.#wake();
  }
  override async alarm() {
    const now = Date.now();
    const [meta] = this.#sql
      .exec<{ teammate_id: string; prepare_until: number }>(
        "select * from meta where prepare_until<=?",
        now
      )
      .toArray();
    if (meta) {
      const check = await this.env.DB.prepare(
        "select exists(select 1 from teammates where id=?) found,unixepoch()*1000 as now"
      )
        .bind(meta.teammate_id)
        .first<{ found: number; now: number }>();
      if (check?.found === 1) {
        this.#sql.exec("update meta set prepare_until=null");
      } else if (check && check.now >= meta.prepare_until) {
        this.#purge();
      }
    }
    this.ctx.storage.transactionSync(() => {
      for (const { id } of this.#sql
        .exec<{ id: string }>(
          "select id from drafts where state='writing' and lease_until<=? order by lease_until limit 20",
          now
        )
        .toArray()) {
        this.#sql.exec(
          "update drafts set state='review',revision=revision+1,attempt=null,lease_until=null,failure='writing',sync_due=?,sync_version=?,updated_at=? where id=?",
          now,
          this.#version(),
          now,
          id
        );
      }
    });
    const rows = this.#sql
      .exec<{ id: string }>(
        "select id from drafts where sync_due<=? order by sync_due,id limit 20",
        now
      )
      .toArray();
    await Promise.all([
      this.#outbox.drain(),
      ...rows.map(async ({ id }) => {
        await this.#project(id);
      }),
    ]);
    this.#wake();
  }
  #purge() {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("delete from threads");
      this.#sql.exec("delete from playbook_versions");
      this.#sql.exec("delete from erasure_cleanup");
      this.#sql.exec("update meta set terminal=1,prepare_until=null");
    });
    this.#wake();
  }

  async cleanup(job: Job): Promise<boolean> {
    return await this.#serial(async () => {
      const { kind, lookup, operation_id: operation, teammate_id: id } = job;
      if (kind === "teammate") {
        this.#purge();
        return true;
      }
      const meta = this.#sql
        .exec<{ terminal: number }>("select terminal from meta")
        .one();
      if (meta.terminal) {
        return true;
      }
      const now = Date.now();
      const person = kind === "person";
      const employee =
        person ||
        !!(await this.env.DB.prepare(
          "select 1 from person_erasures where email_hash=?"
        )
          .bind(lookup)
          .first());
      const [existing] = this.#sql
        .exec<{ floor: number }>(
          "select floor from erasure_cleanup where kind=? and lookup=? and operation_id=?",
          kind,
          lookup,
          operation
        )
        .toArray();
      const floor =
        existing?.floor ??
        this.ctx.storage.transactionSync(() => {
          const version = this.#version();
          this.#sql.exec(
            "insert or replace into erasure_cleanup(kind,lookup,operation_id,floor) values(?,?,?,?)",
            kind,
            lookup,
            operation,
            version
          );
          return version;
        });
      const pending = this.#sql
        .exec(
          "select 1 from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        )
        .toArray().length;
      let more = false;
      if (!pending) {
        this.ctx.storage.transactionSync(() => {
          const affected = this.#sql
            .exec<{ id: string; thread_id: string; request_key: string }>(
              `select d.id,d.thread_id,m.request_key from drafts d join messages m on m.id=d.message_id join threads t on d.thread_id=t.id where ${person ? "m.person_id=?1 or t.person_id=?1 or d.decided_by=?1" : "t.contact_hash=?1"} limit 50`,
              lookup
            )
            .toArray();
          more = affected.length === 50;
          for (const item of affected) {
            if (!employee) {
              this.#sql.exec(
                "insert or ignore into erasure_cleanup(kind,lookup,operation_id,floor) values('projection',?,?,?),('request',?,?,?)",
                item.id,
                operation,
                floor,
                item.request_key,
                operation,
                floor
              );
              this.#sql.exec("delete from threads where id=?", item.thread_id);
              continue;
            }
            if (person) {
              this.#sql.exec(
                "update messages set person_id=null,sender=null,body='',files='[]',subject='' where thread_id=? and person_id=?",
                item.thread_id,
                lookup
              );
              this.#sql.exec(
                "update threads set subject='' where id=? and exists(select 1 from messages where thread_id=? and person_id is null)",
                item.thread_id,
                item.thread_id
              );
            }
            this.#sql.exec(
              `update threads set audience='former',contact=null,contact_hash=null,person_id=null where id=? and ${person ? "person_id" : "contact_hash"}=?`,
              item.thread_id,
              lookup
            );
            this.#sql.exec(
              "update messages set recipient=null where thread_id=? and exists(select 1 from threads where id=? and audience='former')",
              item.thread_id,
              item.thread_id
            );
            this.#sql.exec(
              "update drafts set state=case when state='writing' then 'review' else state end,attempt=null,lease_until=null,body=null,proof=null,decided_by=case when decided_by=? then null else decided_by end,reasons='[\"changed\",\"internal\"]',revision=revision+1,sync_version=?,sync_due=?,updated_at=? where id=?",
              lookup,
              this.#version(),
              now,
              now,
              item.id
            );
          }
          if (person) {
            const n = this.#sql.exec(
              "update playbook_versions set updated_by=null where version in (select version from playbook_versions where updated_by=? limit 50)",
              lookup
            ).rowsWritten;
            more ||= n === 50;
          }
        });
      }
      const ids = this.#sql
        .exec<{ lookup: string }>(
          "select lookup from erasure_cleanup where kind='projection' and operation_id=? limit 50",
          operation
        )
        .toArray();
      const db = this.env.DB;
      await db.batch([
        db
          .prepare(
            "update teammates set erasure_floor=max(erasure_floor,?) where id=?"
          )
          .bind(floor, id),
        db
          .prepare(
            "delete from teammate_drafts where teammate_id=? and sync_version<=? and draft_id in (select value from json_each(?))"
          )
          .bind(id, floor, JSON.stringify(ids.map((item) => item.lookup))),
      ]);
      this.ctx.storage.transactionSync(() => {
        this.#sql.exec(
          "delete from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        );
        const dirty = this.#sql
          .exec<{ id: string }>(
            "select id from drafts where sync_version<=? and sync_due is not null limit 50",
            floor
          )
          .toArray();
        for (const draft of dirty) {
          this.#sql.exec(
            "update drafts set sync_version=?,sync_due=? where id=?",
            this.#version(),
            now,
            draft.id
          );
        }
        more ||= dirty.length === 50;
      });
      this.#wake();
      return !more && !pending;
    });
  }
}
