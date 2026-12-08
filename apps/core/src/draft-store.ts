import { createAuditEvent } from "@grasp-os/shared/audit";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
} from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { DraftBuild, DraftCheckpoint } from "@grasp-os/shared/drafts";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatRefSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Subject, SubjectKind } from "@grasp-os/shared/subject";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import migrations from "./db/draft-store/migrations/migrations.js";
import {
  base,
  baseFiles,
  blobs,
  chats,
  checkpoints,
  draft,
} from "./db/draft-store/schema.ts";
import { migrateOnWake } from "./db/migrate.ts";
import { callObject, conversation } from "./durable-objects.ts";
import { ObjectOutbox } from "./object-outbox.ts";

// The draft of one App, workflow or client connector, kept in that
// subject's own object (a workflow's and a connector's: subject-draft-object.ts):
// its revision, its checkpoints and their contents, and the version it is
// over. One store, the same for every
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
// - A change sent again after its answer was lost. It carries a key,
//   kept on the checkpoint it made: found, it is answered as landed; the
//   same key with anything else is refused (`draft.invalid`).
// - A publish or deletion the store didn't hear of. The central database
//   decides, and moves the subject's generation on for every such change
//   (its triggers, whichever release made it). Every call carries the
//   generation its caller read; the store follows a higher one before
//   anything else (`#follow`): it empties the draft over a version
//   published at its own revision, and carries one that moved since onto
//   the new version, keeping a checkpoint each time, so nothing is lost.
//   A call carrying a lower generation than the store saw is refused
//   (`draft.conflict`).
// - A change landing after the subject was erased. Erasing marks the
//   store erased in the same transaction that deletes its rows; every
//   write of its storage goes through the one guard that checks the mark
//   (`#commit`), so a call that was under way as the erase ran, and lands
//   after it, writes nothing.
// - Growth. Each content is kept once by its SHA-256; a content a turn
//   wrote and then wrote over is dropped at the next discard or publish.
//   A row stays under the object's limit for one row
//   (`maxRowBytes`), and a page of checkpoints is bounded
//   (`checkpointsPerPage`).
// - Disclosure. Only core's code calls the store, having checked the
//   caller builds the subject; its audit events name no content.
//
// It keeps, besides, the last build of the subject by a chat's agent
// (`build`): which chat's turn builds it, and whether that turn is over.
// Opened by the turn Build it started (`startBuild`) or by a turn whose
// agent writes the draft (`write`), once pi took that turn. Ended by that
// chat, which tells it once that turn is over or the chat is gone
// (`endBuild`), and by the object itself: while a build is open, its alarm
// asks the chat whether that turn still runs, and ends it when not
// (`checkBuild`), so an end the chat couldn't tell holds it open no
// longer than one check. The subject's page reads from it whether the
// subject is being set up, as its pages follow it (draft-followers.ts),
// never from the chat beside it. With it, whether the subject was ever
// ready (`ready`: a draft of it passed its check, a workflow's with a
// step at least), set once (`markReady`) and never unset: set up once,
// it never is again.

/**
 * What core read live of the subject for this call, in the batch that
 * let the caller in: the version a draft with no changes is over (null
 * for none), the version the subject was made with (an App made from a
 * blueprint: its first; null for none), the subject's generation, the
 * draft revision the live version was published from, and who published
 * it (both null when a release before made it live, which didn't say).
 *
 * A draft never written is over the version live, or, while none is,
 * the version its subject was made with: read so, never begun, so a
 * subject made before the store held its draft reads the same.
 */
export interface Live {
  version: number | null;
  madeWith: number | null;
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

/**
 * A draft as its kind builds and checks it: the version it is over (null
 * for none), its changes by path (null deletes a file), its own
 * definition (an App's; null for its base's) and its revision.
 */
export interface DraftState {
  base: number | null;
  changes: Record<string, string | null>;
  definition: string | null;
  revision: number;
}

/** What a restore brings back: a checkpoint's content, or a version's. */
export type Restored = { checkpoint: number } | { version: number };

/** A change of files, over revision `over`, under key `key`. */
export interface DraftChange {
  over: number;
  key: string;
  /** New content by path, or null to delete a file. */
  changes: Record<string, string | null>;
  /** An App's own definition: null for its base's again; left out, kept. */
  definition?: string | null;
}

/** Where the last build by a chat's agent is kept, in the object's key-value storage. */
const buildKey = "draft.build";

/** Where it is kept that the subject was ever ready (`markReady`): true once set. */
const readyKey = "draft.ready";

/**
 * The last build of the subject by a chat's agent: the chat, its turn
 * that builds it, and whether that turn is over (`ended`); while it is
 * open, when the object next asks the chat whether that turn is still
 * under way (`checkAt`, ms), and how many times in a row it was
 * (`under`).
 */
const buildSchema = z.strictObject({
  chat: z.strictObject({ workspaceId: z.string(), chatId: z.string() }),
  turn: z.string(),
  ended: z.boolean(),
  checkAt: z.number(),
  under: z.int(),
});
type Build = z.infer<typeof buildSchema>;

/**
 * How long after a build opened, or its chat last said its turn is under
 * way, the object asks again: 30 s at first, then every minute while the
 * answer stays yes. A build whose end the chat couldn't tell (its object
 * restarted, gave the turn up, or was deleted as it told) is ended by the
 * next answer, so its page says "Setting up" at most that long past it.
 */
export const buildCheckMs = (under: number): number =>
  under === 0 ? 30_000 : 60_000;

/** Where the last build of the subject whose draft `storage` holds stands, as its pages see it; none before the first. */
export const draftBuild = (
  storage: DurableObjectStorage
): DraftBuild | undefined => {
  const build = buildSchema.safeParse(storage.kv.get(buildKey)).data;
  return build === undefined
    ? undefined
    : { ended: build.ended, ready: storage.kv.get(readyKey) === true };
};

/** Whether `one` and `other` name the same chat. */
const sameChat = (one: Build["chat"], other: ChatRef): boolean =>
  one.workspaceId === other.workspaceId && one.chatId === other.chatId;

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
  /** The last build of it by a chat's agent; none before the first. */
  build?: DraftBuild;
}

/**
 * One file of the draft, read at one revision: its content (null for
 * none), whether the draft changes it over its base, and, for none, every
 * path the draft has, sorted.
 */
export interface DraftFile {
  revision: number;
  content: string | null;
  changed: boolean;
  paths: string[] | null;
}

/** The draft whole: every file, and an App's own definition. */
export interface DraftFiles extends DraftMeta {
  files: Record<string, string>;
  definition: string | null;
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
  connector: "client_connector",
};

/** Most checkpoints one `checkpoints` call answers. */
const checkpointsPerPage = 50;

/**
 * Most checkpoints kept since the last publish: past it, the oldest go
 * (but one kept aside, `kept`), with the contents only they held.
 */
export const checkpointsSincePublish = 100;

/**
 * Most chats of one workspace kept as having worked on the draft, and so
 * most one `chats` call answers: those that wrote last.
 */
const chatsPerWorkspace = 100;

/**
 * The most one stored content or one checkpoint's map takes, in UTF-8: a
 * SQLite-backed Durable Object takes a string or row of at most 8 MB
 * (Cloudflare's limits page), and a row holds a few small columns
 * besides.
 */
const maxRowBytes = 7_000_000;

/** Where the store keeps that it was erased: never cleared. */
const erasedKey = "draft.erased";

/** Whether `key` is where a store keeps that it was erased (`erase`). */
export const isDraftErasure = (key: string): boolean => key === erasedKey;

/** Whether the store in `storage` was erased (`erase`): nothing is written for it again. */
export const draftErased = (storage: DurableObjectStorage): boolean =>
  storage.kv.get(erasedKey) === true;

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
  discarded: row.discard,
  published: row.published,
  kept: row.kept,
  setAside: row.setAside ?? [],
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
  readonly #subject: Subject;
  readonly #versions: Versions;
  /** Told the revision each change left the draft at, once it landed. */
  readonly #revised: (revision: number) => void;
  readonly #db;
  readonly #outbox: ObjectOutbox;
  readonly #env: Env;
  /** Sets its object's one alarm for the soonest of its duties (alarms.ts). */
  readonly #wake: () => void;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    subject: Subject,
    versions: Versions,
    revised: (revision: number) => void,
    /** Sets its object's one alarm for the soonest of its duties (alarms.ts). */
    wake: () => void
  ) {
    migrateOnWake(ctx, migrations);
    this.#ctx = ctx;
    this.#subject = subject;
    this.#versions = versions;
    this.#revised = revised;
    this.#db = drizzle(ctx.storage);
    this.#outbox = new ObjectOutbox(ctx, env, wake);
    this.#env = env;
    this.#wake = wake;
  }

  /**
   * When the store next needs its object woken: its audit outbox's, or
   * the check of its open build (`checkBuild`); null for not at all.
   */
  nextWake(): number | null {
    const audit = this.#outbox.nextWake();
    const build = buildSchema.safeParse(
      this.#ctx.storage.kv.get(buildKey)
    ).data;
    const check = build === undefined || build.ended ? null : build.checkAt;
    if (audit === null || check === null) {
      return audit ?? check;
    }
    return Math.min(audit, check);
  }

  /**
   * Asks the chat of the open build, once it is due, whether its turn is
   * still under way (conversation `turnStillRuns`): no (over, a turn it
   * doesn't know, the chat deleted) ends it; yes, or no answer, asks again
   * later (`buildCheckMs`). Whether that changed the build its pages see.
   */
  async checkBuild(): Promise<boolean> {
    const { kv } = this.#ctx.storage;
    const due = buildSchema.safeParse(kv.get(buildKey)).data;
    if (due === undefined || due.ended || due.checkAt > Date.now()) {
      // Woken for another duty, or early: its alarm set for the next.
      this.#wake();
      return false;
    }
    let under: boolean;
    try {
      under = await callObject(
        async () =>
          await conversation(
            this.#env,
            chatRefSchema.parse(due.chat)
          ).turnStillRuns(due.turn)
      );
    } catch (error) {
      log.warn("draft.build_unchecked", {
        subject: this.#subject.id,
        ...errorFields(error),
      });
      under = true;
    }
    const ended = this.#ctx.storage.transactionSync(() => {
      const now = buildSchema.safeParse(kv.get(buildKey)).data;
      // Opened again, or ended, while the chat was asked: that stands.
      if (
        kv.get(erasedKey) === true ||
        now === undefined ||
        canonicalJson(now) !== canonicalJson(due)
      ) {
        return false;
      }
      kv.put(
        buildKey,
        under
          ? {
              ...now,
              checkAt: Date.now() + buildCheckMs(now.under + 1),
              under: now.under + 1,
            }
          : { ...now, ended: true }
      );
      return !under;
    });
    this.#wake();
    return ended;
  }

  /** The draft as its builders see it (`DraftMeta`). */
  async draft(live: Live): Promise<DraftMeta> {
    await this.#follow(live);
    return this.#meta();
  }

  /**
   * The draft whole: its base's files with its changes over them, read
   * at one revision.
   */
  async files(live: Live): Promise<DraftFiles> {
    await this.#follow(live);
    for (let tried = 1; ; tried += 1) {
      const { base: over } = this.#meta();
      // oxlint-disable-next-line no-await-in-loop -- read again after a change meanwhile
      const tree = await this.#tree(over);
      const meta = this.#meta();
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
   * The draft's file at `path` (`DraftFile`), read at one revision: the
   * draft's own content when it changes it, else its base's, with no
   * other content read.
   */
  async file(live: Live, path: string): Promise<DraftFile> {
    await this.#follow(live);
    for (let tried = 1; ; tried += 1) {
      const { base: over } = this.#meta();
      // The base kept here, read once if it isn't: then only its one row.
      // oxlint-disable-next-line no-await-in-loop -- read again after a change meanwhile
      await this.#baseKept(over);
      // Read with nothing awaited from here: the draft as it is now, over
      // the base just kept (as `files` reads it).
      const row = this.#row();
      if (row?.base === over && this.#keptBase() === over) {
        const { revision } = row;
        const changes = this.#head(row)?.files ?? {};
        const changed = Object.hasOwn(changes, path);
        const hash = changes[path] ?? null;
        let content = this.#baseFile(over, path);
        if (changed) {
          content = hash === null ? null : this.#blob(hash);
        }
        return {
          revision,
          content,
          changed,
          paths: content === null ? this.#paths(over, changes) : null,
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
  ): Promise<DraftMeta> {
    await this.#follow(live);
    this.#outbox.refuseWhenFull();
    const tree = await this.#tree(this.#meta().base);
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
    this.#commit(() => {
      const row = this.#rowAt(live);
      if (this.#landedOver(row, change, asked) !== undefined) {
        return;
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
      const number = amends ? now.number : row.head + 1;
      this.#keep({
        live,
        number,
        revision,
        base: this.#meta().base,
        staged: { files, definition, contents },
        by: writer,
        restoredFrom: null,
        asked: { key: change.key, hash: asked },
      });
      this.#audit(writer.actor, "draft.saved", {
        revision,
        ...writer.detail,
      });
    });
    this.#landed();
    return this.#meta();
  }

  /**
   * Makes what `from` holds the draft again, over `over`, which the person
   * read, as its next checkpoint (a forward restore: what is live doesn't
   * move): a checkpoint's content (`draft.checkpoint_not_found` for none),
   * or a version's files and definition. Either comes back as changes
   * over the version the draft is over now. Answers the new checkpoint.
   */
  async restore(
    live: Live,
    by: Who,
    { from, over, key }: { from: Restored; over: number; key: string }
  ): Promise<DraftCheckpoint> {
    await this.#follow(live);
    this.#outbox.refuseWhenFull();
    const onto = this.#meta().base;
    const held =
      "checkpoint" in from ? this.#checkpoint(from.checkpoint) : undefined;
    if ("checkpoint" in from && held === undefined) {
      throw draftErrors.create("draft.checkpoint_not_found");
    }
    const staged = await stagedOf(
      held === undefined
        ? await this.#versionOver("version" in from ? from.version : null, onto)
        : await this.#over(held, onto)
    );
    const asked = await askedHash("restore", { from, over, key }, by);
    const kept = this.#commit(() => {
      const row = this.#rowAt(live);
      const landed = this.#landedOver(row, { over, key }, asked);
      if (landed !== undefined) {
        return landed;
      }
      const next = row.head + 1;
      this.#keep({
        live,
        number: next,
        revision: over + 1,
        base: onto,
        staged,
        by: { ...by, chat: null },
        restoredFrom: held?.number ?? null,
        asked: { key, hash: asked },
      });
      this.#audit(by.actor, "draft.restored", {
        checkpoint: next,
        ...("checkpoint" in from
          ? { restoredFrom: from.checkpoint }
          : { version: from.version }),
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
    this.#outbox.refuseWhenFull();
    const asked = await askedHash("discard", { over, key }, by);
    this.#commit(() => {
      const row = this.#rowAt(live);
      if (this.#landedOver(row, { over, key }, asked) !== undefined) {
        return;
      }
      this.#keep({
        live,
        number: row.head + 1,
        revision: over + 1,
        base: this.#meta().base,
        staged: emptyStaged(),
        by: { ...by, chat: null },
        restoredFrom: null,
        asked: { key, hash: asked },
        discard: true,
      });
      this.#audit(by.actor, "draft.discarded", { revision: over + 1 });
      this.#dropUnheld();
    });
    this.#landed();
    return over + 1;
  }

  /**
   * The draft's checkpoints, newest first, each with the paths it
   * touched against the one before it: the newest page, or those before
   * checkpoint `before`. The page that reaches the last publish brings
   * every checkpoint kept aside from before it (`kept`, which no publish
   * lets go of) along, after it, so whoever pages through finds them
   * where the publish ends the list.
   */
  async checkpoints(live: Live, before?: number): Promise<DraftCheckpoint[]> {
    await this.#follow(live);
    const rows = this.#db
      .select()
      .from(checkpoints)
      .where(before === undefined ? undefined : lt(checkpoints.number, before))
      .orderBy(desc(checkpoints.number))
      .limit(checkpointsPerPage)
      .all();
    const oldest = rows.at(-1)?.number;
    const kept =
      oldest !== undefined && rows.some(({ published }) => published)
        ? this.#db
            .select()
            .from(checkpoints)
            .where(
              and(lt(checkpoints.number, oldest), eq(checkpoints.kept, true))
            )
            .orderBy(desc(checkpoints.number))
            .all()
        : [];
    return await Promise.all(
      [...rows, ...kept].map(
        async (row) => await describedOf(row, this.#before(row.number))
      )
    );
  }

  /**
   * Keeps the draft as it is as a checkpoint of `writer`'s chat before
   * anything is written to it, under `key`: a subject that chat just
   * made, which is then among those it worked on (`chats`) whether its
   * agent writes or not. The draft doesn't move: its revision stays,
   * nothing is audited.
   */
  async keepMade(live: Live, writer: Writer, key: string): Promise<void> {
    await this.#follow(live);
    const asked = await askedHash("keepMade", { key }, writer);
    this.#commit(() => {
      const row = this.#rowAt(live);
      if (this.#landedAs(key, asked) !== undefined) {
        return;
      }
      const head = this.#head(row);
      this.#keep({
        live,
        number: row.head + 1,
        revision: row.revision,
        base: this.#meta().base,
        staged: {
          files: mapOf(head?.files ?? {}),
          definition: head?.definition ?? null,
          contents: new Map(),
        },
        by: writer,
        restoredFrom: null,
        asked: { key, hash: asked },
      });
    });
  }

  /**
   * The chats of workspace `workspaceId` whose agent wrote the draft, or
   * which made its subject (`keepMade`): those that wrote last first, at
   * most `chatsPerWorkspace` (kept apart from the checkpoints, which a
   * publish lets go of).
   */
  async chats(live: Live, workspaceId: string): Promise<string[]> {
    await this.#follow(live);
    return this.#db
      .select({ chatId: chats.chatId })
      .from(chats)
      .where(eq(chats.workspaceId, workspaceId))
      .orderBy(desc(chats.last))
      .limit(chatsPerWorkspace)
      .all()
      .map(({ chatId }) => chatId);
  }

  /**
   * Turn `turn` of chat `chat` builds the subject from now: Build it made
   * it, and asked that turn to build it; or, `again`, the chat that built
   * it was asked about it again (its Try again), which opens a build only
   * while the subject was never ready and its last build is over. Whether
   * that changed the build its pages see; nothing once the subject was
   * erased.
   */
  startBuild(chat: ChatRef, turn: string, again = false): boolean {
    const started = this.#ctx.storage.transactionSync(() => {
      const { kv } = this.#ctx.storage;
      if (kv.get(erasedKey) === true) {
        return false;
      }
      const last = buildSchema.safeParse(kv.get(buildKey)).data;
      if (
        again &&
        (kv.get(readyKey) === true || last === undefined || !last.ended)
      ) {
        return false;
      }
      const before = JSON.stringify(draftBuild(this.#ctx.storage));
      this.#opened(chat, turn);
      return JSON.stringify(draftBuild(this.#ctx.storage)) !== before;
    });
    this.#wake();
    return started;
  }

  /**
   * Chat `chat`'s turn `turn` is over, or the chat is gone (`turn` null):
   * the build it opened ends. A build another chat or a later turn opened
   * since stays as it is. Whether that changed the build its pages see.
   */
  endBuild(chat: ChatRef, turn: string | null): boolean {
    const ended = this.#ctx.storage.transactionSync(() => {
      const build = buildSchema.safeParse(
        this.#ctx.storage.kv.get(buildKey)
      ).data;
      if (
        this.#ctx.storage.kv.get(erasedKey) === true ||
        build === undefined ||
        build.ended ||
        !sameChat(build.chat, chat) ||
        (turn !== null && build.turn !== turn)
      ) {
        return false;
      }
      this.#ctx.storage.kv.put(buildKey, { ...build, ended: true });
      return true;
    });
    this.#wake();
    return ended;
  }

  /**
   * A draft of the subject passed its check: it was ready once, for good.
   * Whether that changed the build its pages see (only while it has one);
   * nothing once the subject was erased.
   */
  markReady(): boolean {
    return this.#ctx.storage.transactionSync(() => {
      const { kv } = this.#ctx.storage;
      if (kv.get(erasedKey) === true || kv.get(readyKey) === true) {
        return false;
      }
      kv.put(readyKey, true);
      return draftBuild(this.#ctx.storage) !== undefined;
    });
  }

  /** Turn `turn` of `chat` builds the subject from now. Within a transaction. */
  #opened(chat: ChatRef, turn: string): void {
    const build: Build = {
      chat: { workspaceId: chat.workspaceId, chatId: chat.chatId },
      turn,
      ended: false,
      checkAt: Date.now() + buildCheckMs(0),
      under: 0,
    };
    this.#ctx.storage.kv.put(buildKey, build);
  }

  /**
   * What is live changed (a publish that just landed): the
   * draft follows it now (`#follow`), rather than at its next call.
   */
  async activated(live: Live): Promise<void> {
    await this.#follow(live);
  }

  /**
   * Claims the draft for a publish of it as it is, over `over`, which the
   * publisher read: it moves on a revision, an empty checkpoint of theirs,
   * nothing audited (the publish is). True when this call claimed it (or
   * did before, under `key`); false when another change moved it since,
   * a publish of the same draft at once among them.
   */
  async claim(
    live: Live,
    by: Who,
    { over, key }: { over: number; key: string }
  ): Promise<boolean> {
    await this.#follow(live);
    const asked = await askedHash("claim", { over, key }, by);
    const claimed = this.#commit(() => {
      const row = this.#rowAt(live);
      const landed = this.#landedAs(key, asked);
      if (landed !== undefined) {
        return true;
      }
      if (row.revision !== over) {
        return false;
      }
      this.#keep({
        live,
        number: row.head + 1,
        revision: over + 1,
        base: row.base,
        staged: emptyStaged(),
        by: { ...by, chat: null },
        restoredFrom: null,
        asked: { key, hash: asked },
      });
      return true;
    });
    if (claimed) {
      this.#landed();
    }
    return claimed;
  }

  /**
   * The draft as its kind builds and checks it: its base, revision, own
   * definition and changes by path (null deletes), read at one revision.
   */
  async state(live: Live): Promise<DraftState> {
    await this.#follow(live);
    return this.#state();
  }

  /**
   * The draft as stored now, with no fence (`state`): what its own object
   * previews between calls of core. At revision 0, never written, its
   * base is what its caller reads live (`Live`): it may have moved since
   * the store last followed it.
   */
  stored(): DraftState {
    return this.#state();
  }

  /** The draft as its builders see it, as stored now, with no fence (`stored`). */
  storedMeta(): DraftMeta {
    return this.#meta();
  }

  /**
   * What checkpoint `number` held, as its kind builds it: its base,
   * revision, own definition and changes (`draft.checkpoint_not_found`
   * for none).
   */
  async checkpointState(live: Live, number: number): Promise<DraftState> {
    await this.#follow(live);
    const held = this.#checkpoint(number);
    if (held === undefined) {
      throw draftErrors.create("draft.checkpoint_not_found");
    }
    const { changes, definition } = this.#held(held);
    return {
      base: held.base,
      revision: held.revision,
      definition,
      changes: Object.fromEntries(changes),
    };
  }

  /** The draft as stored now: its row and head checkpoint's contents. */
  #state(): DraftState {
    const row = this.#row();
    const { changes, definition } = this.#held(this.#head(row));
    return {
      base: row?.base ?? null,
      revision: row?.revision ?? 0,
      definition,
      changes: Object.fromEntries(changes),
    };
  }

  /**
   * Deletes the draft, its checkpoints and contents, for good: the
   * subject was deleted. Marked erased in the same transaction, so no
   * call after, nor one under way, writes anything again. What it audited
   * still reaches the log.
   */
  async erase(): Promise<void> {
    this.#ctx.storage.transactionSync(() => {
      for (const table of [draft, checkpoints, chats, blobs, base, baseFiles]) {
        this.#db.delete(table).run();
      }
      this.#ctx.storage.kv.delete(buildKey);
      this.#ctx.storage.kv.delete(readyKey);
      this.#ctx.storage.kv.put(erasedKey, true);
    });
    // Its audit outbox stays until the log has it.
    await this.#outbox.drain();
  }

  /** Hands what the store audited to the log (object-outbox.ts): its object's alarm. */
  async drainAudit(loneNotes: number): Promise<void> {
    await this.#outbox.drain(loneNotes);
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
    // A write by a chat's agent may have opened a build, checked by alarm.
    this.#wake();
    this.#outbox.deliverSoon();
  }

  #row(): Row | undefined {
    return this.#db.select().from(draft).get();
  }

  /**
   * The draft's row as a change finds it: refused when it followed a
   * newer generation than the one `live` was read at, which `#follow`
   * leaves it at otherwise.
   */
  #rowAt(live: Live): Row {
    const row = this.#row();
    if (row?.generation !== live.generation) {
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
    row: Row,
    { over, key }: { over: number; key: string },
    asked: string
  ): number | undefined {
    const { revision } = row;
    const landed = this.#landedAs(key, asked);
    if (landed === undefined && revision === over) {
      return undefined;
    }
    if (landed !== undefined && revision === over + 1) {
      return landed;
    }
    throw conflict();
  }

  /**
   * The draft's row and head as builders read it, once `#follow` made the
   * row: refused should an erase have taken it since.
   */
  #meta(): DraftMeta {
    const row = this.#row();
    if (row === undefined) {
      throw conflict();
    }
    const head = this.#head(row);
    const files = head === undefined ? [] : Object.entries(head.files);
    return {
      base: row.base,
      revision: row.revision,
      changed: files.map(([path]) => path).toSorted(byPath),
      deleted: files
        .filter(([, hash]) => hash === null)
        .map(([path]) => path)
        .toSorted(byPath),
      definitionChanged: (head?.definition ?? null) !== null,
      updatedAt: row.updatedAt?.toISOString() ?? null,
      updatedBy: row.updatedBy,
      ...this.#build(),
    };
  }

  /** The last build by a chat's agent, as `DraftMeta` has it. */
  #build(): Pick<DraftMeta, "build"> {
    const build = draftBuild(this.#ctx.storage);
    return build === undefined ? {} : { build };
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
    discard = false,
    published = false,
    setAside = [],
  }: {
    live: Live;
    number: number;
    revision: number;
    base: number | null;
    staged: Staged;
    by: Author;
    restoredFrom: number | null;
    asked: { key: string; hash: string } | null;
    discard?: boolean;
    published?: boolean;
    setAside?: string[];
  }): void {
    const files = Object.fromEntries(staged.files);
    withinRow(JSON.stringify(files));
    const amends = this.#stored(staged, number);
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
      discard,
      published,
      kept: false,
      setAside: setAside.length === 0 ? null : setAside,
      createdAt: now,
      changeKey: asked?.key ?? null,
      changeHash: asked?.hash ?? null,
    };
    this.#db
      .insert(checkpoints)
      .values({ number, ...kept })
      .onConflictDoUpdate({ target: checkpoints.number, set: kept })
      .run();
    this.#counted(amends);
    if (by.chat !== null) {
      this.#workedOn(by.chat.workspaceId, by.chat.chatId, number);
      // A turn's agent wrote it: that turn builds it from now.
      if (by.chat.turnId !== null) {
        this.#opened(by.chat, by.chat.turnId);
      }
    }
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

  /**
   * Stores `staged`'s new contents for checkpoint `number`: whether it
   * amends that checkpoint, a turn's. Within `#commit`.
   */
  #stored(staged: Staged, number: number): boolean {
    for (const [sha256, content] of staged.contents) {
      this.#db
        .insert(blobs)
        .values({ sha256, content })
        .onConflictDoNothing()
        .run();
    }
    return this.#checkpoint(number) !== undefined;
  }

  /**
   * After a checkpoint was kept: drops what an amended one wrote over
   * that nothing else holds, or, for a new one, the oldest past the cap.
   * Within `#commit`.
   */
  #counted(amended: boolean): void {
    if (amended) {
      this.#dropUnheld();
    } else {
      this.#capSincePublish();
    }
  }

  /** Adds the event of a change of the draft to the outbox. Within `#commit`. */
  #audit(
    actor: AuditActor,
    action: "draft.saved" | "draft.restored" | "draft.discarded",
    detail: Record<string, AuditDetailValue>
  ): void {
    this.#outbox.add(
      createAuditEvent(entryOf(actor, action, this.#subject, detail), "core")
    );
  }

  /**
   * Drops every content no checkpoint holds any more: a scan of the
   * checkpoints kept, at most `checkpointsSincePublish` since the last
   * publish, that publish's, and any kept aside. Within `#commit`.
   */
  #dropUnheld(): void {
    this.#db
      .delete(blobs)
      .where(
        sql`sha256 NOT IN (SELECT held.value FROM checkpoints, json_each(checkpoints.files) AS held WHERE held.value IS NOT NULL UNION SELECT definition FROM checkpoints WHERE definition IS NOT NULL)`
      )
      .run();
  }

  /**
   * Lets go of checkpoints `numbers`, and of the contents only they held.
   * Within `#commit`.
   */
  #release(numbers: readonly number[]): void {
    if (numbers.length === 0) {
      return;
    }
    this.#db
      .delete(checkpoints)
      .where(
        sql`${checkpoints.number} IN (SELECT value FROM json_each(${JSON.stringify(numbers)}))`
      )
      .run();
    this.#dropUnheld();
  }

  /** The newest checkpoint a publish left, 0 for none. */
  #lastPublished(): number {
    return (
      this.#db
        .select({ number: sql<number | null>`max(${checkpoints.number})` })
        .from(checkpoints)
        .where(eq(checkpoints.published, true))
        .get()?.number ?? 0
    );
  }

  /**
   * Keeps at most `checkpointsSincePublish` checkpoints since the last
   * publish: the oldest past it go, but one kept aside. Within `#commit`.
   */
  #capSincePublish(): void {
    const since = this.#lastPublished();
    const choosing = and(
      sql`${checkpoints.number} > ${since}`,
      eq(checkpoints.published, false),
      eq(checkpoints.kept, false)
    );
    const counted =
      this.#db
        .select({ count: sql<number>`count(*)` })
        .from(checkpoints)
        .where(choosing)
        .get()?.count ?? 0;
    const over = counted - checkpointsSincePublish;
    if (over <= 0) {
      return;
    }
    this.#release(
      this.#db
        .select({ number: checkpoints.number })
        .from(checkpoints)
        .where(choosing)
        .orderBy(checkpoints.number)
        .limit(over)
        .all()
        .map(({ number }) => number)
    );
  }

  /** The content stored as `hash`, which a checkpoint names. */
  #blob(hash: string): string {
    const found = this.#db
      .select({ content: blobs.content })
      .from(blobs)
      .where(eq(blobs.sha256, hash))
      .get();
    if (found === undefined) {
      throw new Error("A checkpoint names a content the draft doesn't hold.");
    }
    return found.content;
  }

  /**
   * Keeps that chat `chatId` of workspace `workspaceId` worked on the
   * draft, at checkpoint `number`, and only the newest
   * `chatsPerWorkspace` of that workspace's. Within `#commit`.
   */
  #workedOn(workspaceId: string, chatId: string, number: number): void {
    this.#db
      .insert(chats)
      .values({ workspaceId, chatId, last: number })
      .onConflictDoUpdate({
        target: [chats.workspaceId, chats.chatId],
        set: { last: number },
      })
      .run();
    this.#db
      .delete(chats)
      .where(
        and(
          eq(chats.workspaceId, workspaceId),
          sql`${chats.chatId} NOT IN (SELECT ${chats.chatId} FROM ${chats} WHERE ${chats.workspaceId} = ${workspaceId} ORDER BY ${chats.last} DESC LIMIT ${chatsPerWorkspace})`
        )
      )
      .run();
  }

  /**
   * Lets go of every checkpoint older than the newest a publish left
   * (`published`), which History never lists, but one kept aside
   * (`kept`), and of the contents only they held. Within `#commit`.
   */
  #letGoBeforePublished(): void {
    this.#release(
      this.#db
        .select({ number: checkpoints.number })
        .from(checkpoints)
        .where(
          and(
            sql`${checkpoints.number} < ${this.#lastPublished()}`,
            eq(checkpoints.kept, false)
          )
        )
        .all()
        .map(({ number }) => number)
    );
  }

  /** The contents checkpoint `held` holds, by path, and its definition. */
  #held(held: Checkpoint | undefined): Held {
    const contentOf = (hash: string): string => this.#blob(hash);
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
   * What checkpoint `held` changes over its own base, carried onto version
   * `onto`, which a publish made elsewhere made live, saying nothing of
   * what of the draft it took: only the paths (and data model) the draft
   * itself changed. What is live is never silently changed back: a path
   * that publish changed too, otherwise than the draft, keeps the live
   * content, and is named in `setAside` (`definition` for the data model).
   */
  async #carriedOver(
    held: Checkpoint,
    onto: number | null
  ): Promise<Held & { setAside: string[] }> {
    const own = this.#held(held);
    const [from, to] = [await this.#tree(held.base), await this.#tree(onto)];
    const changes = new Map<string, string | null>();
    const setAside: string[] = [];
    for (const [path, content] of own.changes) {
      const live = to.files.get(path) ?? null;
      if (live !== (from.files.get(path) ?? null) && live !== content) {
        setAside.push(path);
      } else if (live !== content) {
        changes.set(path, content);
      }
    }
    let definition: string | null = null;
    if (own.definition !== null && own.definition !== to.definition) {
      if (to.definition === from.definition) {
        ({ definition } = own);
      } else {
        setAside.push("definition");
      }
    }
    return { changes, definition, setAside: setAside.toSorted(byPath) };
  }

  /** Version `version`'s files and definition, as changes over version `onto`. */
  async #versionOver(
    version: number | null,
    onto: number | null
  ): Promise<Held> {
    // The version restored read as it is, never kept in place of the base.
    const [files, definition] =
      version === null
        ? [new Map<string, string>(), null]
        : await Promise.all([
            this.#versions.files(version),
            this.#versions.definition(version),
          ]);
    const to = await this.#tree(onto);
    return {
      changes: changesOver(files, to.files),
      definition: definition === to.definition ? null : definition,
    };
  }

  /** The version whose files are kept here (`base`), if any. */
  #keptBase(): number | null {
    return (
      this.#db.select({ version: base.version }).from(base).get()?.version ??
      null
    );
  }

  /** Version `version`'s files kept here, read once if they aren't. */
  async #baseKept(version: number | null): Promise<void> {
    if (version !== null && this.#keptBase() !== version) {
      await this.#tree(version);
    }
  }

  /** The kept base `version`'s file at `path`, read alone; null for none. */
  #baseFile(version: number | null, path: string): string | null {
    if (version === null) {
      return null;
    }
    return (
      this.#db
        .select({ content: baseFiles.content })
        .from(baseFiles)
        .where(eq(baseFiles.path, path))
        .get()?.content ?? null
    );
  }

  /**
   * Every path of the draft over the kept base `version` with `changes`
   * (by path, its content's hash, null deleting it), sorted.
   */
  #paths(
    version: number | null,
    changes: Readonly<Record<string, string | null>>
  ): string[] {
    const based =
      version === null
        ? []
        : this.#db
            .select({ path: baseFiles.path })
            .from(baseFiles)
            .all()
            .map(({ path }) => path);
    return [...new Set([...based, ...Object.keys(changes)])]
      .filter((each) => changes[each] !== null)
      .toSorted(byPath);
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
   * Follows the subject's generation in `live` (the fence), before
   * anything else; a call read at an older one than the store saw is
   * refused (`draft.conflict`). The rule:
   *
   * 1. A newer generation over the same live version changes nothing else.
   * 2. A newer live version published from the draft's own revision
   *    empties the draft over it: all of it is live.
   * 3. Any other newer live version (a write landed as it went live, or a
   *    release before made it live) moves the draft onto it: one with no
   *    changes as an empty draft, one with changes carried as it reads,
   *    audited as saved.
   *
   * Either move is a checkpoint of whoever made the version live (the
   * system, when a release before did, which didn't say). A draft never
   * written is over the version live, or, while none is, the one its
   * subject was made with (`Live`), whatever call reads it first; at the
   * generation it follows, it moves to another with nothing kept. Read
   * again after a change
   * meanwhile, a few times.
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

  /** The draft's row kept at its first call, over `over`, at `live`. */
  #started(live: Live, over: number | null): boolean {
    this.#commit(() => {
      this.#db
        .insert(draft)
        .values({
          id: 1,
          base: over,
          revision: 0,
          head: 0,
          generation: live.generation,
        })
        .onConflictDoNothing()
        .run();
    });
    return this.#row()?.generation === live.generation;
  }

  /**
   * A draft never written, at the generation it follows, over `over`, the
   * version it reads as, which the version it was made with may have
   * changed (committed after the store kept its row): nothing to keep.
   */
  #unwrittenOver(row: Row, over: number | null): boolean {
    if (row.base === over) {
      return true;
    }
    return this.#commit(() => {
      const now = this.#row();
      if (
        now?.head !== 0 ||
        now.revision !== 0 ||
        now.generation !== row.generation
      ) {
        return false;
      }
      this.#db.update(draft).set({ base: over }).run();
      return true;
    });
  }

  /**
   * Checkpoint `head`'s changes staged over version `onto`: as they read
   * after a publish of this draft's (`#over`), or, after one made
   * elsewhere (`elsewhere`), only its own, never over what went live
   * (`#carriedOver`), with what that set aside.
   */
  async #carried(
    head: Checkpoint,
    onto: number | null,
    elsewhere: boolean
  ): Promise<{ staged: Staged; setAside: string[] }> {
    if (!elsewhere) {
      return {
        staged: await stagedOf(await this.#over(head, onto)),
        setAside: [],
      };
    }
    const over = await this.#carriedOver(head, onto);
    return { staged: await stagedOf(over), setAside: over.setAside };
  }

  /** One try of `#follow`: false when a change landed meanwhile. */
  async #followed(live: Live): Promise<boolean> {
    if (this.#ctx.storage.kv.get(erasedKey) === true) {
      throw conflict();
    }
    const row = this.#row();
    // A draft never written is over what `live` says it reads as.
    const unwritten = live.version ?? live.madeWith;
    if (row === undefined) {
      return this.#started(live, unwritten);
    }
    if (row.generation > live.generation) {
      throw conflict();
    }
    const never = row.head === 0 && row.revision === 0;
    if (never && row.generation === live.generation) {
      return this.#unwrittenOver(row, unwritten);
    }
    if (row.generation === live.generation) {
      return true;
    }
    // What the draft is over now: the version live, or, while none is,
    // the base it keeps, which only a change of the draft moves (never
    // written, the version it was made with).
    const onto = live.version ?? (never ? unwritten : row.base);
    const head = this.#head(row);
    const changed =
      head !== undefined &&
      (Object.keys(head.files).length > 0 || head.definition !== null);
    const carried =
      row.base !== onto && changed && live.fromRevision !== row.revision;
    // A publish made elsewhere (a release before, or one rolled back to)
    // said nothing of what of the draft it took: only what the draft
    // itself changed is carried, never over what that publish changed.
    const { staged, setAside } = carried
      ? await this.#carried(head, onto, live.fromRevision === null)
      : { staged: emptyStaged(), setAside: [] };
    const followed = this.#commit(() => {
      const now = this.#row();
      if (now?.revision !== row.revision || now.generation !== row.generation) {
        return false;
      }
      if (row.base === onto) {
        this.#db.update(draft).set({ generation: live.generation }).run();
        // The draft as it was went live as the version it is over (the
        // claim of a publish of it, `claim`): that checkpoint is what the
        // publish left.
        if (head !== undefined && live.fromRevision === row.revision) {
          this.#db
            .update(checkpoints)
            .set({ published: true })
            .where(eq(checkpoints.number, head.number))
            .run();
          this.#letGoBeforePublished();
        }
        return true;
      }
      const revision = row.revision + 1;
      // The draft as it was, some of it set aside for what went live:
      // kept past every publish, to restore, so the person loses nothing.
      if (head !== undefined && setAside.length > 0) {
        this.#db
          .update(checkpoints)
          .set({ kept: true })
          .where(eq(checkpoints.number, head.number))
          .run();
      }
      this.#keep({
        live,
        number: row.head + 1,
        revision,
        base: onto,
        staged,
        by: { personId: live.by?.personId ?? null, chat: null },
        restoredFrom: null,
        asked: null,
        published: true,
        setAside,
      });
      if (carried) {
        this.#audit(live.by?.actor ?? systemActor, "draft.saved", {
          revision,
          base: onto,
          ...(setAside.length === 0 ? {} : { setAside: setAside.join(", ") }),
        });
      }
      this.#letGoBeforePublished();
      return true;
    });
    if (followed && row.base !== onto) {
      this.#landed();
    }
    return followed;
  }

  /** Checkpoint `number` as its builders read it, with what it touched. */
  async #described(number: number): Promise<DraftCheckpoint> {
    const row = this.#checkpoint(number);
    if (row === undefined) {
      throw new Error("A checkpoint is gone as it was kept.");
    }
    return await describedOf(row, this.#before(number));
  }

  /** The checkpoint right before checkpoint `number` still kept, a discard's too. */
  #before(number: number): Checkpoint | undefined {
    return this.#db
      .select()
      .from(checkpoints)
      .where(lt(checkpoints.number, number))
      .orderBy(desc(checkpoints.number))
      .limit(1)
      .get();
  }
}
