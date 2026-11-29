import { createAuditEvent } from "@grasp-os/shared/audit";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
} from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { ChatRef } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Subject, SubjectKind } from "@grasp-os/shared/subject";
import { and, desc, eq, isNotNull, lt, lte, max, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

import { drainObjectOutbox } from "./audit-outbox.ts";
import migrations from "./db/draft-store/migrations/migrations.js";
import {
  auditOutbox,
  base,
  baseFiles,
  blobs,
  checkpoints,
  draft,
} from "./db/draft-store/schema.ts";
import { migrateOnWake } from "./db/migrate.ts";

// The draft of one App or workflow, kept in that subject's own object (a
// workflow's: draft-watch.ts): its revision, its checkpoints and their
// contents, and the version it is over. One store, the same for every
// kind; what differs by kind (who may read or write it, what a version's
// files are) is core's, which checks the caller before it calls, and
// hands the store what is live (`Live`) with every call.
//
// Threat model, and how each is closed:
//
// - Two writers at once (two people's agents, a person and an agent).
//   Every change names the revision it read, and lands only in a
//   synchronous transaction that finds the draft still at it, so of two
//   made from the same read the second is refused (`draft.conflict`) and
//   the first stays, never merged.
// - A change sent again after its answer was lost. It carries a key:
//   found as the change that set the revision, it is answered as landed;
//   the same key with anything else is refused (`draft.invalid`).
// - A publish, roll back or deletion the store didn't hear of. The
//   central database decides, and moves the subject's generation on for
//   every such change (its triggers, whichever release made it). Every
//   call carries the generation its caller read; the store follows a
//   higher one before anything else (`#follow`): it empties the draft over
//   a version published at its own revision, carries a draft that moved
//   since onto the new version, and empties it over a version rolled back
//   to, keeping a checkpoint each time, so nothing is lost and the
//   draft's work stays restorable. A call carrying a lower generation
//   than the store saw is refused (`draft.conflict`).
// - A change landing after the subject was erased. Erasing marks the
//   store erased in the same transaction that deletes its rows; every
//   write of its storage goes through the one guard that checks the mark
//   (`#commit`), so a call that was under way as the erase ran, and lands
//   after it, writes nothing.
// - Growth. Each content is kept once by its SHA-256; a content a turn
//   wrote and then wrote over is dropped at the next discard, publish or
//   roll back. A row stays under the object's limit for one row
//   (`maxRowBytes`), and a page of checkpoints is bounded
//   (`checkpointsPerPage`).
// - Disclosure. Only core's code calls the store, having checked the
//   caller builds the subject; its audit events name no content.

/**
 * What core read live of the subject for this call, in the batch that
 * let the caller in: the version a draft with no changes is over (null
 * for none), the subject's generation, the draft revision the live
 * version was published from (null for one rolled back to, or made live
 * by a release before), and who made it live (null when a release
 * before did, which didn't say).
 */
export interface Live {
  version: number | null;
  generation: number;
  fromRevision: number | null;
  by: Who | null;
}

/** The chat whose agent writes a draft: in which turn and code step. */
export interface ChatWriter extends ChatRef {
  turnId: string | null;
  callId: string | null;
}

/** Who makes a call: the person, and the actor their audit events name. */
export interface Who {
  personId: string;
  actor: AuditActor;
}

/**
 * Who writes: a person themselves, or their chat's agent (`chat`), with
 * what their audit event says besides (`detail`).
 */
export interface Writer extends Who {
  chat: ChatWriter | null;
  detail: Record<string, AuditDetailValue>;
}

/** A change of files, over revision `over`, under key `key`. */
export interface DraftChange {
  over: number;
  key: string;
  /** New content by path, or null to delete a file. */
  changes: Record<string, string | null>;
  /** An App's own definition: null for its base's again; left out, kept. */
  definition?: string | null;
}

/** The draft as its builders see it: which paths it changes, not how. */
export interface DraftMeta {
  base: number | null;
  revision: number;
  /** The paths it changes, sorted. */
  changed: string[];
  /** Those of `changed` it deletes, sorted. */
  deleted: string[];
  definitionChanged: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** The draft whole: every file, and an App's own definition. */
export interface DraftFiles extends DraftMeta {
  files: Record<string, string>;
  definition: string | null;
}

/** The checkpoint a change landed as. */
export interface Kept {
  number: number;
  revision: number;
  base: number | null;
  contentHash: string;
  createdAt: string;
}

/** A write as it landed: the draft it left, and its checkpoint. */
export interface Written {
  draft: DraftMeta;
  kept: Kept;
}

/** A version's files and own definition, as the subject's kind reads them. */
export interface Versions {
  files: (version: number) => Promise<Map<string, string>>;
  definition: (version: number) => Promise<string | null>;
}

/** The audit log's target for each kind of subject. */
export const targetTypes: Readonly<Record<SubjectKind, string>> = {
  app: "app",
  workflow: "workflow_resource",
};

/** Most checkpoints one `checkpoints` call answers. */
const checkpointsPerPage = 50;

/** Most chats one `chats` call answers: those that wrote last. */
const chatsPerAnswer = 100;

/**
 * The most one stored content or one checkpoint's map takes, in UTF-8: a
 * SQLite-backed Durable Object takes a string or row of at most 8 MB
 * (Cloudflare's limits page), and a row holds a few small columns
 * besides.
 */
const maxRowBytes = 7_000_000;

/** Where the store keeps that it was erased: never cleared. */
const erasedKey = "draft.erased";

/** The pauses before an audit drain that left events is tried again. */
const auditRetryMs = { first: 5000, most: 15 * 60 * 1000 };

/** How often `#follow` reads the draft again after a change meanwhile. */
const followTries = 3;

type Checkpoint = typeof checkpoints.$inferSelect;
type Row = typeof draft.$inferSelect;

/** A version's files and own definition. */
interface Tree {
  files: ReadonlyMap<string, string>;
  definition: string | null;
}

/** A draft's changes as contents: by path (null deletes), and its definition. */
interface Held {
  changes: Map<string, string | null>;
  definition: string | null;
}

/** Changes ready to store: each path's hash, and each new content by hash. */
interface Staged {
  files: Map<string, string | null>;
  definition: string | null;
  contents: Map<string, string>;
}

const conflict = () => draftErrors.create("draft.conflict");

/** Paths in one stable order, whatever order they were read in. */
const byPath = (one: string, other: string): number => {
  if (one === other) {
    return 0;
  }
  return one < other ? -1 : 1;
};

const bytesOf = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

/** `text`, refused (`draft.invalid`) once it passes a row's limit. */
const withinRow = (text: string): string => {
  if (bytesOf(text) > maxRowBytes) {
    throw draftErrors.create("draft.invalid");
  }
  return text;
};

/**
 * The paths a checkpoint (`now`, over `nowBase`) touched against the one
 * before it: each holds the draft's changes over its base, so one over
 * the same base touched the paths whose content differs; one over
 * another base (the first, or the first after a publish) touched every
 * path it changes.
 */
export const touchedPaths = (
  before:
    | { base: number | null; files: ReadonlyMap<string, string | null> }
    | undefined,
  now: { base: number | null; files: ReadonlyMap<string, string | null> }
): string[] => {
  if (before === undefined || before.base !== now.base) {
    return [...now.files.keys()].toSorted(byPath);
  }
  const paths = new Set([...before.files.keys(), ...now.files.keys()]);
  return [...paths]
    .filter((path) => before.files.get(path) !== now.files.get(path))
    .toSorted(byPath);
};

/**
 * `files` as changes over `over`: each path whose content differs, and
 * null for each path `over` has that `files` hasn't.
 */
export const changesOver = (
  files: ReadonlyMap<string, string>,
  over: ReadonlyMap<string, string>
): Map<string, string | null> => {
  const changes = new Map<string, string | null>();
  for (const [path, content] of files) {
    if (over.get(path) !== content) {
      changes.set(path, content);
    }
  }
  for (const path of over.keys()) {
    if (!files.has(path)) {
      changes.set(path, null);
    }
  }
  return changes;
};

/** The SHA-256 of what a checkpoint holds: its base, files and definition. */
export const contentHashOf = async (
  baseVersion: number | null,
  files: Readonly<Record<string, string | null>>,
  /** The definition's SHA-256, or null. */
  definition: string | null
): Promise<string> =>
  await sha256Hex(canonicalJson({ base: baseVersion, files, definition }));

const mapOf = (files: Readonly<Record<string, string | null>>) =>
  new Map(Object.entries(files));

/** The audit entry of a change to `subject`'s draft. */
const entryOf = (
  actor: AuditActor,
  action: "draft.saved" | "draft.restored" | "draft.discarded",
  { kind, id }: Subject,
  detail: Record<string, AuditDetailValue>
): AuditEntry => ({
  actor,
  action,
  target: { type: targetTypes[kind], id },
  detail,
});

/** The SHA-256 of `request`, a change of `op`'s by `who`, as its key holds it. */
const askedHash = async (
  op: string,
  request: unknown,
  who: Who
): Promise<string> =>
  // As the caller sent it: the same call sent again is the same text.
  await sha256Hex(JSON.stringify({ op, request, who }));

/** Who a checkpoint names: a person, or none (the fence after a release before). */
interface Author {
  personId: string | null;
  chat: ChatWriter | null;
}

/** The system, as the audit log names it, for a change nobody asked for. */
const systemActor: AuditActor = { type: "system" };

/** `held`, hashed to store. */
const stagedOf = async (held: Held): Promise<Staged> => {
  const contents = new Map<string, string>();
  const hashed = async (content: string) => {
    const hash = await sha256Hex(withinRow(content));
    contents.set(hash, content);
    return hash;
  };
  const files = new Map<string, string | null>();
  for (const [path, content] of held.changes) {
    // oxlint-disable-next-line no-await-in-loop -- each a hash of one file, in order
    files.set(path, content === null ? null : await hashed(content));
  }
  return {
    files,
    definition: held.definition === null ? null : await hashed(held.definition),
    contents,
  };
};

/** Nothing staged: an empty draft. */
const emptyStaged = (): Staged => ({
  files: new Map(),
  definition: null,
  contents: new Map(),
});

/** Checkpoint `row` as its builders read it, with what it touched against `before`. */
const describedOf = async (
  row: Checkpoint,
  before: Checkpoint | undefined
): Promise<DraftCheckpoint> => ({
  number: row.number,
  revision: row.revision,
  base: row.base,
  contentHash: await contentHashOf(row.base, row.files, row.definition),
  personId: row.personId,
  chatId: row.chatId,
  callId: row.callId,
  restoredFrom: row.restoredFrom,
  createdAt: row.createdAt.toISOString(),
  touched: touchedPaths(
    before === undefined
      ? undefined
      : { base: before.base, files: mapOf(before.files) },
    { base: row.base, files: mapOf(row.files) }
  ),
  changes: Object.keys(row.files).length,
});

export class DraftStore {
  readonly #ctx: DurableObjectState;
  readonly #env: Env;
  readonly #subject: Subject;
  readonly #versions: Versions;
  /** Told the revision each change left the draft at, once it landed. */
  readonly #revised: (revision: number) => void;
  readonly #db;
  #auditRetryMs = auditRetryMs.first;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    subject: Subject,
    versions: Versions,
    revised: (revision: number) => void
  ) {
    migrateOnWake(ctx, migrations);
    this.#ctx = ctx;
    this.#env = env;
    this.#subject = subject;
    this.#versions = versions;
    this.#revised = revised;
    this.#db = drizzle(ctx.storage);
  }

  /** The draft as its builders see it (`DraftMeta`). */
  async draft(live: Live): Promise<DraftMeta> {
    await this.#follow(live);
    return this.#meta(live);
  }

  /**
   * The draft whole: its base's files with its changes over them, read
   * at one revision.
   */
  async files(live: Live): Promise<DraftFiles> {
    await this.#follow(live);
    for (let tried = 1; ; tried += 1) {
      const { base: over } = this.#meta(live);
      // oxlint-disable-next-line no-await-in-loop -- read again after a change meanwhile
      const tree = await this.#tree(over);
      const meta = this.#meta(live);
      if (meta.base === over) {
        const held = this.#held(this.#head(this.#row()));
        const files = new Map(tree.files);
        for (const [path, content] of held.changes) {
          if (content === null) {
            files.delete(path);
          } else {
            files.set(path, content);
          }
        }
        return {
          ...meta,
          files: Object.fromEntries(files),
          definition: held.definition,
        };
      }
      if (tried >= followTries) {
        throw conflict();
      }
    }
  }

  /**
   * Writes `change` over the revision it read, as the writer's
   * checkpoint: a chat's agent's amends its turn's while that is the
   * newest and nothing else moved the draft since. A path written as its
   * base has it is no change. `draft.conflict` once another change landed.
   */
  async write(
    live: Live,
    writer: Writer,
    change: DraftChange
  ): Promise<Written> {
    await this.#follow(live);
    const tree = await this.#tree(this.#meta(live).base);
    const asked = await askedHash("write", change, writer);
    const head = this.#head(this.#row());
    const files = new Map(head === undefined ? [] : mapOf(head.files));
    const contents = new Map<string, string>();
    for (const [path, content] of Object.entries(change.changes)) {
      if (
        content === null
          ? !tree.files.has(path)
          : tree.files.get(path) === content
      ) {
        files.delete(path);
      } else if (content === null) {
        files.set(path, null);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- each a hash of one file, in order
        const hash = await sha256Hex(withinRow(content));
        files.set(path, hash);
        contents.set(hash, content);
      }
    }
    let definition = head?.definition ?? null;
    if (change.definition !== undefined) {
      definition =
        change.definition === null || change.definition === tree.definition
          ? null
          : await sha256Hex(withinRow(change.definition));
      if (definition !== null && change.definition !== null) {
        contents.set(definition, change.definition);
      }
    }
    const kept = this.#commit(() => {
      const row = this.#rowAt(live);
      const landed = this.#landedOver(row, change, asked);
      if (landed !== undefined) {
        return landed;
      }
      const now = this.#head(row);
      const amends =
        now !== undefined &&
        writer.chat !== null &&
        writer.chat.turnId !== null &&
        now.turnId === writer.chat.turnId &&
        now.workspaceId === writer.chat.workspaceId &&
        now.chatId === writer.chat.chatId &&
        now.revision === change.over;
      const revision = change.over + 1;
      const number = amends ? now.number : (now?.number ?? 0) + 1;
      this.#keep({
        live,
        number,
        revision,
        base: this.#meta(live).base,
        staged: { files, definition, contents },
        by: writer,
        restoredFrom: null,
        asked: { key: change.key, hash: asked },
      });
      this.#audit(writer.actor, "draft.saved", {
        revision,
        ...writer.detail,
      });
      return number;
    });
    this.#landed();
    return { draft: this.#meta(live), kept: await this.#kept(kept) };
  }

  /**
   * Makes checkpoint `number` the draft again, over `over`, which the
   * person read, as its next checkpoint: one from over another version
   * comes back over the version the draft is over now, holding the files
   * it held. Answers the new checkpoint.
   */
  async restore(
    live: Live,
    by: Who,
    { number, over, key }: { number: number; over: number; key: string }
  ): Promise<DraftCheckpoint> {
    await this.#follow(live);
    const held = this.#checkpoint(number);
    if (held === undefined) {
      throw draftErrors.create("draft.checkpoint_not_found");
    }
    const onto = this.#meta(live).base;
    const staged = await stagedOf(await this.#over(held, onto));
    const asked = await askedHash("restore", { number, over, key }, by);
    const kept = this.#commit(() => {
      const row = this.#rowAt(live);
      const landed = this.#landedOver(row, { over, key }, asked);
      if (landed !== undefined) {
        return landed;
      }
      const next = (row?.head ?? 0) + 1;
      this.#keep({
        live,
        number: next,
        revision: over + 1,
        base: onto,
        staged,
        by: { ...by, chat: null },
        restoredFrom: number,
        asked: { key, hash: asked },
      });
      this.#audit(by.actor, "draft.restored", {
        checkpoint: next,
        restoredFrom: number,
      });
      return next;
    });
    this.#landed();
    return await this.#described(kept);
  }

  /**
   * Discards the draft's changes over `over`, which the person read: it is
   * over its version again, as an empty checkpoint of theirs, and every
   * checkpoint before stays to restore. Answers the revision it left.
   */
  async discard(
    live: Live,
    by: Who,
    { over, key }: { over: number; key: string }
  ): Promise<number> {
    await this.#follow(live);
    const asked = await askedHash("discard", { over, key }, by);
    this.#commit(() => {
      const row = this.#rowAt(live);
      if (this.#landedOver(row, { over, key }, asked) !== undefined) {
        return;
      }
      this.#keep({
        live,
        number: (row?.head ?? 0) + 1,
        revision: over + 1,
        base: this.#meta(live).base,
        staged: emptyStaged(),
        by: { ...by, chat: null },
        restoredFrom: null,
        asked: { key, hash: asked },
      });
      this.#audit(by.actor, "draft.discarded", { revision: over + 1 });
      this.#dropUnheld();
    });
    this.#landed();
    return over + 1;
  }

  /**
   * The draft's checkpoints, newest first, each with the paths it
   * touched: the newest page, or those before checkpoint `before`.
   */
  async checkpoints(live: Live, before?: number): Promise<DraftCheckpoint[]> {
    await this.#follow(live);
    const rows = this.#db
      .select()
      .from(checkpoints)
      .where(before === undefined ? undefined : lt(checkpoints.number, before))
      .orderBy(desc(checkpoints.number))
      // One more than the page: what its oldest touched is against it.
      .limit(checkpointsPerPage + 1)
      .all();
    return await Promise.all(
      rows
        .slice(0, checkpointsPerPage)
        .map(async (row, at) => await describedOf(row, rows[at + 1]))
    );
  }

  /**
   * Keeps the draft as it is as a checkpoint of `writer`'s chat before
   * anything is written to it, under `key`: a subject that chat just
   * made, which is then among those it worked on (`chats`) whether its
   * agent writes or not. The draft doesn't move: its revision stays,
   * nothing is audited.
   */
  async keepMade(live: Live, writer: Writer, key: string): Promise<Kept> {
    await this.#follow(live);
    const asked = await askedHash("keepMade", { key }, writer);
    const kept = this.#commit(() => {
      const row = this.#rowAt(live);
      const landed = this.#landedAs(key, asked);
      if (landed !== undefined) {
        return landed;
      }
      const head = this.#head(row);
      const number = (row?.head ?? 0) + 1;
      this.#keep({
        live,
        number,
        revision: row?.revision ?? 0,
        base: this.#meta(live).base,
        staged: {
          files: mapOf(head?.files ?? {}),
          definition: head?.definition ?? null,
          contents: new Map(),
        },
        by: writer,
        restoredFrom: null,
        asked: { key, hash: asked },
      });
      return number;
    });
    return await this.#kept(kept);
  }

  /**
   * The chats of workspace `workspaceId` whose agent wrote the draft, or
   * which made its subject (`keepMade`): those that wrote last first, at
   * most `chatsPerAnswer`.
   */
  async chats(live: Live, workspaceId: string): Promise<string[]> {
    await this.#follow(live);
    const rows = this.#db
      .select({ chatId: checkpoints.chatId })
      .from(checkpoints)
      .where(
        and(
          eq(checkpoints.workspaceId, workspaceId),
          isNotNull(checkpoints.chatId)
        )
      )
      .groupBy(checkpoints.chatId)
      .orderBy(desc(max(checkpoints.number)))
      .limit(chatsPerAnswer)
      .all();
    return rows.flatMap(({ chatId }) => (chatId === null ? [] : [chatId]));
  }

  /**
   * What is live changed (a publish or roll back that just landed): the
   * draft follows it now (`#follow`), rather than at its next call.
   */
  async activated(live: Live): Promise<void> {
    await this.#follow(live);
  }

  /**
   * Deletes the draft, its checkpoints and contents, for good: the
   * subject was deleted. Marked erased in the same transaction, so no
   * call after, nor one under way, writes anything again. What it audited
   * still reaches the log.
   */
  async erase(): Promise<void> {
    this.#ctx.storage.transactionSync(() => {
      for (const table of [draft, checkpoints, blobs, base, baseFiles]) {
        this.#db.delete(table).run();
      }
      this.#ctx.storage.kv.put(erasedKey, true);
    });
    await this.drainAudit();
  }

  /**
   * Hands what the store audited to the log: tried again later by the
   * object's alarm while any is left. `loneNotes`: as
   * `drainObjectOutbox` takes it.
   */
  async drainAudit(loneNotes = 0): Promise<void> {
    const left = await drainObjectOutbox(
      this.#env,
      this.#ctx.storage.sql,
      loneNotes
    );
    if (left === 0) {
      this.#auditRetryMs = auditRetryMs.first;
      return;
    }
    const retryMs = this.#auditRetryMs;
    this.#auditRetryMs = Math.min(retryMs * 2, auditRetryMs.most);
    const set = await this.#ctx.storage.getAlarm();
    if (set === null || set > Date.now() + retryMs) {
      await this.#ctx.storage.setAlarm(Date.now() + retryMs);
    }
  }

  /**
   * The one guard every write of the store's storage passes: `change`,
   * in one synchronous transaction, refused once the store was erased.
   */
  #commit<T>(change: () => T): T {
    return this.#ctx.storage.transactionSync(() => {
      if (this.#ctx.storage.kv.get(erasedKey) === true) {
        throw conflict();
      }
      return change();
    });
  }

  /** After a change landed: its followers told, its audit drained. */
  #landed(): void {
    this.#revised(this.#row()?.revision ?? 0);
    this.#ctx.waitUntil(this.drainAudit());
  }

  #row(): Row | undefined {
    return this.#db.select().from(draft).get();
  }

  /**
   * The draft's row as a change finds it: refused when it followed a
   * newer generation than the one `live` was read at, which `#follow`
   * leaves it at otherwise.
   */
  #rowAt(live: Live): Row | undefined {
    const row = this.#row();
    if (row !== undefined && row.generation !== live.generation) {
      throw conflict();
    }
    return row;
  }

  #checkpoint(number: number): Checkpoint | undefined {
    return this.#db
      .select()
      .from(checkpoints)
      .where(eq(checkpoints.number, number))
      .get();
  }

  #head(row: Row | undefined): Checkpoint | undefined {
    return row === undefined || row.head === 0
      ? undefined
      : this.#checkpoint(row.head);
  }

  /**
   * The checkpoint a change under `key` kept, when it landed already as
   * `asked`; refused (`draft.invalid`) when another change took the key.
   */
  #landedAs(key: string, asked: string): number | undefined {
    const kept = this.#db
      .select({ number: checkpoints.number, hash: checkpoints.changeHash })
      .from(checkpoints)
      .where(eq(checkpoints.changeKey, key))
      .get();
    if (kept !== undefined && kept.hash !== asked) {
      throw draftErrors.create("draft.invalid");
    }
    return kept?.number;
  }

  /**
   * Whether a change over revision `over` under `key` landed already as
   * `asked`: the checkpoint it kept, while nothing moved the draft past
   * the revision it set (a change that keeps the revision, `keepMade`,
   * doesn't); undefined to land it now; `draft.conflict` when another
   * change landed since `over`.
   */
  #landedOver(
    row: Row | undefined,
    { over, key }: { over: number; key: string },
    asked: string
  ): number | undefined {
    const revision = row?.revision ?? 0;
    const landed = this.#landedAs(key, asked);
    if (landed === undefined && revision === over) {
      return undefined;
    }
    if (landed !== undefined && revision === over + 1) {
      return landed;
    }
    throw conflict();
  }

  /** The draft's row and head as builders read it, over `live` while it has none. */
  #meta(live: Live): DraftMeta {
    const row = this.#row();
    const head = this.#head(row);
    const files = head === undefined ? [] : Object.entries(head.files);
    return {
      base: row === undefined ? live.version : row.base,
      revision: row?.revision ?? 0,
      changed: files.map(([path]) => path).toSorted(byPath),
      deleted: files
        .filter(([, hash]) => hash === null)
        .map(([path]) => path)
        .toSorted(byPath),
      definitionChanged: (head?.definition ?? null) !== null,
      updatedAt: row?.updatedAt?.toISOString() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  /**
   * Keeps checkpoint `number` (new, or the head amended) with `staged`
   * as the draft's head at `revision`, under the change's key (`asked`):
   * its new contents, the checkpoint, and the draft's row. Within
   * `#commit`.
   */
  #keep({
    live,
    number,
    revision,
    base: over,
    staged,
    by,
    restoredFrom,
    asked,
  }: {
    live: Live;
    number: number;
    revision: number;
    base: number | null;
    staged: Staged;
    by: Author;
    restoredFrom: number | null;
    asked: { key: string; hash: string } | null;
  }): void {
    const files = Object.fromEntries(staged.files);
    withinRow(JSON.stringify(files));
    for (const [sha256, content] of staged.contents) {
      this.#db
        .insert(blobs)
        .values({ sha256, content })
        .onConflictDoNothing()
        .run();
    }
    const now = new Date();
    const kept = {
      revision,
      base: over,
      definition: staged.definition,
      files,
      personId: by.personId,
      workspaceId: by.chat?.workspaceId ?? null,
      chatId: by.chat?.chatId ?? null,
      turnId: by.chat?.turnId ?? null,
      callId: by.chat?.callId ?? null,
      restoredFrom,
      createdAt: now,
      changeKey: asked?.key ?? null,
      changeHash: asked?.hash ?? null,
    };
    this.#db
      .insert(checkpoints)
      .values({ number, ...kept })
      .onConflictDoUpdate({ target: checkpoints.number, set: kept })
      .run();
    const row = {
      base: over,
      revision,
      head: number,
      generation: live.generation,
      updatedAt: now,
      updatedBy: by.personId,
    };
    this.#db
      .insert(draft)
      .values({ id: 1, ...row })
      .onConflictDoUpdate({ target: draft.id, set: row })
      .run();
  }

  /** Adds `entry`'s event to the outbox. Within `#commit`. */
  #audit(
    actor: AuditActor,
    action: "draft.saved" | "draft.restored" | "draft.discarded",
    detail: Record<string, AuditDetailValue>
  ): void {
    const event = createAuditEvent(
      entryOf(actor, action, this.#subject, detail),
      "core"
    );
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .run();
  }

  /** Drops every content no checkpoint holds any more. Within `#commit`. */
  #dropUnheld(): void {
    this.#db
      .delete(blobs)
      .where(
        sql`sha256 NOT IN (SELECT held.value FROM checkpoints, json_each(checkpoints.files) AS held WHERE held.value IS NOT NULL UNION SELECT definition FROM checkpoints WHERE definition IS NOT NULL)`
      )
      .run();
  }

  /** The contents checkpoint `held` holds, by path, and its definition. */
  #held(held: Checkpoint | undefined): Held {
    const contentOf = (hash: string): string => {
      const found = this.#db
        .select({ content: blobs.content })
        .from(blobs)
        .where(eq(blobs.sha256, hash))
        .get();
      if (found === undefined) {
        throw new Error("A checkpoint names a content the draft doesn't hold.");
      }
      return found.content;
    };
    return {
      changes: new Map(
        Object.entries(held?.files ?? {}).map(([path, hash]) => [
          path,
          hash === null ? null : contentOf(hash),
        ])
      ),
      definition:
        held === undefined || held.definition === null
          ? null
          : contentOf(held.definition),
    };
  }

  /**
   * What checkpoint `held` holds, as changes over version `onto` instead
   * of its own base: the same files and definition, never merged, so it
   * never conflicts and drops nothing; only what `onto` has already stops
   * counting as a change.
   */
  async #over(held: Checkpoint, onto: number | null): Promise<Held> {
    const own = this.#held(held);
    if (held.base === onto) {
      return own;
    }
    const [from, to] = [await this.#tree(held.base), await this.#tree(onto)];
    const files = new Map(from.files);
    for (const [path, content] of own.changes) {
      if (content === null) {
        files.delete(path);
      } else {
        files.set(path, content);
      }
    }
    const definition = own.definition ?? from.definition;
    return {
      changes: changesOver(files, to.files),
      definition: definition === to.definition ? null : definition,
    };
  }

  /**
   * Version `version`'s files and own definition: kept here once read, as
   * the draft reads its base at every change; another is read from the
   * subject's kind, and kept in its place.
   */
  async #tree(version: number | null): Promise<Tree> {
    if (version === null) {
      return { files: new Map(), definition: null };
    }
    const kept = this.#db.select().from(base).get();
    if (kept?.version === version) {
      const files = this.#db.select().from(baseFiles).all();
      return {
        files: new Map(files.map(({ path, content }) => [path, content])),
        definition: kept.definition,
      };
    }
    const [files, definition] = await Promise.all([
      this.#versions.files(version),
      this.#versions.definition(version),
    ]);
    this.#commit(() => {
      this.#db.delete(baseFiles).run();
      this.#db
        .insert(base)
        .values({ id: 1, version, definition })
        .onConflictDoUpdate({ target: base.id, set: { version, definition } })
        .run();
      for (const [path, content] of files) {
        this.#db
          .insert(baseFiles)
          .values({ path, content: withinRow(content) })
          .run();
      }
    });
    return { files, definition };
  }

  /**
   * Follows the subject's generation in `live` (the fence): refused when
   * it is older than the store saw; when newer and the version live is
   * another than the draft is over, the draft moves onto it before
   * anything else, as a checkpoint of whoever made it live (`live.by`;
   * the system when a release before did, which didn't say):
   *
   * - published from the draft's own revision: emptied, all of it live;
   * - published from an earlier one (a change landed as it went live):
   *   carried onto the new version as it reads, audited as saved;
   * - rolled back to, or made live by a release before: emptied, what it
   *   held audited as discarded and kept in the checkpoint before, to
   *   restore.
   *
   * Read again after a change meanwhile, a few times.
   */
  async #follow(live: Live): Promise<void> {
    for (let tried = 1; ; tried += 1) {
      // oxlint-disable-next-line no-await-in-loop -- read again after each try
      if (await this.#followed(live)) {
        return;
      }
      if (tried >= followTries) {
        throw conflict();
      }
    }
  }

  /** One try of `#follow`: false when a change landed meanwhile. */
  async #followed(live: Live): Promise<boolean> {
    if (this.#ctx.storage.kv.get(erasedKey) === true) {
      throw conflict();
    }
    const row = this.#row();
    if (row === undefined || row.generation === live.generation) {
      return true;
    }
    if (row.generation > live.generation) {
      throw conflict();
    }
    const head = this.#head(row);
    const changed = head !== undefined && Object.keys(head.files).length > 0;
    const carried =
      row.base !== live.version &&
      changed &&
      live.fromRevision !== null &&
      live.fromRevision !== row.revision;
    const staged = carried
      ? await stagedOf(await this.#over(head, live.version))
      : emptyStaged();
    const followed = this.#commit(() => {
      const now = this.#row();
      if (now?.revision !== row.revision || now.generation !== row.generation) {
        return false;
      }
      if (row.base === live.version) {
        this.#db.update(draft).set({ generation: live.generation }).run();
        return true;
      }
      const revision = row.revision + 1;
      this.#keep({
        live,
        number: row.head + 1,
        revision,
        base: live.version,
        staged,
        by: { personId: live.by?.personId ?? null, chat: null },
        restoredFrom: null,
        asked: null,
      });
      const actor = live.by?.actor ?? systemActor;
      if (carried) {
        this.#audit(actor, "draft.saved", { revision, base: live.version });
      } else if (changed && live.fromRevision === null) {
        this.#audit(actor, "draft.discarded", { version: live.version });
      }
      this.#dropUnheld();
      return true;
    });
    if (followed && row.base !== live.version) {
      this.#landed();
    }
    return followed;
  }

  /** What `#keep` kept as checkpoint `number`, for the change's answer. */
  async #kept(number: number): Promise<Kept> {
    const kept = this.#checkpoint(number);
    if (kept === undefined) {
      throw new Error("A checkpoint is gone as it was kept.");
    }
    return {
      number,
      revision: kept.revision,
      base: kept.base,
      contentHash: await contentHashOf(kept.base, kept.files, kept.definition),
      createdAt: kept.createdAt.toISOString(),
    };
  }

  /** Checkpoint `number` as its builders read it, with what it touched. */
  async #described(number: number): Promise<DraftCheckpoint> {
    const [row, before] = this.#db
      .select()
      .from(checkpoints)
      .where(lte(checkpoints.number, number))
      .orderBy(desc(checkpoints.number))
      .limit(2)
      .all();
    if (row?.number !== number) {
      throw new Error("A checkpoint is gone as it was kept.");
    }
    return await describedOf(row, before);
  }
}
