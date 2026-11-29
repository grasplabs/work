import { agentErrors } from "@grasp-os/shared/agent";
import { chatFilesMax, isChatPictureType } from "@grasp-os/shared/chat";
import type {
  ChatFile,
  ChatFileType,
  ChatPictureType,
} from "@grasp-os/shared/chat";
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  or,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { files } from "./db/chat/schema.ts";

// The records of a chat's files, in its own object (db/chat/schema.ts):
// their bytes are in the bucket (chat-file-store.ts). A record is kept
// `pending` before its bytes are stored, and `ready` once they are checked
// against it; only a ready one is shown, read or carried. A pending one
// older than a day was never finished, and a removed one lost its bytes'
// delete: either goes the next time a file is attached (`sweepable`), its
// bytes first.

/** How long a file may wait for its bytes before it is taken as never finished. */
export const pendingFileMs = 24 * 60 * 60 * 1000;

/** A file to attach, as its record keeps it. */
export interface FileCard {
  name: string;
  type: ChatFileType | ChatPictureType;
  /** The file's size as it was attached, which its person is shown. */
  bytes: number;
  /** The stored bytes' size: a picture's, or the length of a file's text. */
  storedBytes: number;
  sha256: string;
}

/** A record as the person and the agent see it. */
const cardOf = (row: typeof files.$inferSelect): ChatFile => ({
  id: row.id,
  name: row.name,
  type: row.type,
  bytes: row.bytes,
  createdAt: row.createdAt.toISOString(),
});

/** Ready ones, and pending ones still within their day. */
const liveFiles = (now: number) =>
  or(
    eq(files.state, "ready"),
    and(
      eq(files.state, "pending"),
      gte(files.createdAt, new Date(now - pendingFileMs))
    )
  );

/** The records of the files of the chat whose object holds `db`. */
export class ChatFileRecords {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /**
   * A pending record for `card`, by a new ID: refused once the chat keeps
   * {@link chatFilesMax}, counting those still pending. Synchronous, so
   * the caller keeps it with its request key.
   */
  begin(card: FileCard, now: number): string | undefined {
    const [kept] = this.#db
      .select({ files: count() })
      .from(files)
      .where(liveFiles(now))
      .all();
    if ((kept?.files ?? 0) >= chatFilesMax) {
      return undefined;
    }
    const id = crypto.randomUUID();
    this.#db
      .insert(files)
      .values({
        id,
        ...card,
        messageId: null,
        state: "pending",
        createdAt: new Date(now),
      })
      .run();
    return id;
  }

  /** The record `fileId`, whatever its state; `undefined` for none. */
  get(fileId: string): typeof files.$inferSelect | undefined {
    return this.#db.select().from(files).where(eq(files.id, fileId)).get();
  }

  /** Marks pending `fileId` ready: its bytes are stored and checked. Its card. */
  ready(fileId: string): ChatFile | undefined {
    const row = this.#db
      .update(files)
      .set({ state: "ready" })
      .where(and(eq(files.id, fileId), eq(files.state, "pending")))
      .returning()
      .get();
    return row === undefined ? undefined : cardOf(row);
  }

  /** The card of ready file `fileId`; `undefined` for none. */
  card(fileId: string): ChatFile | undefined {
    const row = this.get(fileId);
    return row?.state === "ready" ? cardOf(row) : undefined;
  }

  /** The ready files, in the order they were attached, with the question that carried each. */
  list(): (ChatFile & { question: number | null })[] {
    return this.#db
      .select()
      .from(files)
      .where(eq(files.state, "ready"))
      .orderBy(asc(files.createdAt), asc(files.id))
      .all()
      .map((row) => ({ ...cardOf(row), question: row.messageId }));
  }

  /**
   * The ready files `fileIds` names, in that order, each carried by no
   * question yet: what a question may carry. Refused with
   * `agent.file_not_found` for any other.
   */
  unsent(
    fileIds: readonly string[]
  ): { id: string; type: ChatFileType | ChatPictureType }[] {
    if (fileIds.length === 0) {
      return [];
    }
    const rows = this.#db
      .select({ id: files.id, type: files.type })
      .from(files)
      .where(
        and(
          inArray(files.id, [...fileIds]),
          eq(files.state, "ready"),
          isNull(files.messageId)
        )
      )
      .all();
    return fileIds.map((fileId) => {
      const row = rows.find(({ id }) => id === fileId);
      if (row === undefined) {
        throw agentErrors.create("agent.file_not_found");
      }
      return row;
    });
  }

  /**
   * Binds `fileIds` to question `messageId`, which carried them: each once,
   * so none is carried by two. Synchronous, so the copy binds them in the
   * transaction that keeps the question.
   */
  carry(messageId: number, fileIds: readonly string[]): void {
    if (fileIds.length > 0) {
      this.#db
        .update(files)
        .set({ messageId })
        .where(and(inArray(files.id, [...fileIds]), isNull(files.messageId)))
        .run();
    }
  }

  /**
   * The files each question after message `after` (and before `before`)
   * carried, by the question's ID, in the order they were attached.
   */
  carriedAfter(after: number, before?: number): Map<number, ChatFile[]> {
    const carried = new Map<number, ChatFile[]>();
    const rows = this.#db
      .select()
      .from(files)
      .where(
        and(
          gt(files.messageId, after),
          before === undefined ? undefined : lt(files.messageId, before)
        )
      )
      .orderBy(asc(files.createdAt), asc(files.id))
      .all();
    for (const row of rows) {
      if (row.messageId !== null) {
        carried.set(row.messageId, [
          ...(carried.get(row.messageId) ?? []),
          cardOf(row),
        ]);
      }
    }
    return carried;
  }

  /** Whether ready file `fileId` is a picture: its type, or `undefined`. */
  picture(fileId: string): ChatPictureType | undefined {
    const row = this.get(fileId);
    return row?.state === "ready" && isChatPictureType(row.type)
      ? row.type
      : undefined;
  }

  /**
   * Marks `fileId` removed when no question carried it, so nothing shows,
   * reads or carries it while its bytes go: whether it was marked now,
   * `false` when it was already (a removal tried again), `undefined` for
   * no such file. The caller deletes its bytes, then drops it (`drop`).
   */
  remove(fileId: string): boolean | undefined {
    const row = this.get(fileId);
    if (row === undefined || row.messageId !== null) {
      return undefined;
    }
    if (row.state === "removed") {
      return false;
    }
    this.#db
      .update(files)
      .set({ state: "removed" })
      .where(eq(files.id, fileId))
      .run();
    return true;
  }

  /**
   * Records to go with their bytes: pending ones past their day, never
   * finished, and removed ones whose bytes' delete didn't finish.
   */
  sweepable(now: number): string[] {
    return this.#db
      .select({ id: files.id })
      .from(files)
      .where(
        or(
          eq(files.state, "removed"),
          and(
            eq(files.state, "pending"),
            lt(files.createdAt, new Date(now - pendingFileMs))
          )
        )
      )
      .all()
      .map(({ id }) => id);
  }

  /** Drops records `ids`, as `sweepable` named them. */
  drop(ids: readonly string[]): void {
    if (ids.length > 0) {
      this.#db
        .delete(files)
        .where(inArray(files.id, [...ids]))
        .run();
    }
  }
}
