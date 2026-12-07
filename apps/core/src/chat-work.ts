import type { ChatWork } from "@grasp-os/shared/chat";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { work } from "./db/chat/schema.ts";

// What a chat worked on, kept in the chat's own object (db/chat/schema.ts
// `work`): each App or workflow its agent set out to write, or its Build
// it made, as it last did. The chat's page lists it (`ChatUpdate.worked`),
// its turn's instruction file names the App it worked on last
// (chat-turn.ts `lastAppOf`), and its turn's check checks the Apps the
// turn wrote (agent-builds.ts `turnCheck`).
//
// - Never lost apart from the write it describes. A write of the chat's
//   agent takes its turn and code step from the chat's object
//   (`ChatSession.codeRunOf`), which keeps the subject in the same
//   synchronous step, before it answers: no draft is written as this
//   chat's that its work doesn't list. A write refused after that (a
//   conflict, a limit, its run ended) leaves the subject listed, as one
//   the agent set out to write: never one its person may not build,
//   which is refused before. Build it's keep is made again should a
//   restart break it (chats-rpc.ts `keptInChat`); one still lost is kept
//   at the agent's first write.
// - Bounded. One row per subject, the latest `chatWorkKept` only.
// - Erased with the chat (the object's `deleteAll`). It names a subject by
//   its ID alone: whoever reads it is told the name, if at all, by what
//   they may still see of it (the page, from the person's own lists;
//   `turnCheck` and instruction-files.ts, on their role read then).
// - Started empty: nothing is filled in from the checkpoints kept before.

/** How many subjects a chat's work keeps: those it worked on last. */
export const chatWorkKept = 100;

/** The turn and code step (or plan) a subject was worked on in. */
export interface WorkedIn {
  turnId: string | null;
  callId: string | null;
}

/** The chat's work, read and kept in its own object. */
export class ChatWorkRecord {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #storage: DurableObjectStorage;

  constructor(db: DrizzleSqliteDODatabase, storage: DurableObjectStorage) {
    this.#db = db;
    this.#storage = storage;
  }

  /**
   * Keeps `subject` as the latest the chat worked on, in `in`, at a time
   * past every other kept: two writes in the same millisecond still read
   * as two (`ChatWork.updatedAt`).
   */
  keep({ kind, id }: ChatSubject, { turnId, callId }: WorkedIn): void {
    this.#storage.transactionSync(() => {
      const [last] = this.#db
        .select({ at: work.at })
        .from(work)
        .orderBy(desc(work.id))
        .limit(1)
        .all();
      const at = new Date(Math.max(Date.now(), (last?.at.getTime() ?? 0) + 1));
      // Again as the latest: a new row, ordered after every other.
      this.#db
        .delete(work)
        .where(and(eq(work.subjectKind, kind), eq(work.subjectId, id)))
        .run();
      this.#db
        .insert(work)
        .values({
          subjectKind: kind,
          subjectId: id,
          turnId,
          callId,
          at,
        })
        .run();
      this.#db
        .delete(work)
        .where(
          sql`${work.id} NOT IN (SELECT ${work.id} FROM ${work} ORDER BY ${work.id} DESC LIMIT ${chatWorkKept})`
        )
        .run();
    });
  }

  /**
   * `subject` is about to be written in `in`: the turn's from now, so its
   * check checks it whether or not the chat is told the write landed;
   * kept, when the chat doesn't list it yet. One it lists already keeps
   * its place, time and step, which its pages see: it moves once the
   * write lands (`keep`). Whether it is new to the list.
   */
  settingOut(subject: ChatSubject, worked: WorkedIn): boolean {
    const ofSubject = and(
      eq(work.subjectKind, subject.kind),
      eq(work.subjectId, subject.id)
    );
    const kept = this.#db
      .select({ id: work.id })
      .from(work)
      .where(ofSubject)
      .get();
    if (kept === undefined) {
      this.keep(subject, worked);
      return true;
    }
    this.#db.update(work).set({ turnId: worked.turnId }).where(ofSubject).run();
    return false;
  }

  /** What the chat worked on, the latest first. */
  list(): ChatWork[] {
    return this.#db
      .select()
      .from(work)
      .orderBy(desc(work.id))
      .all()
      .map((row) => ({
        kind: row.subjectKind,
        id: row.subjectId,
        updatedAt: row.at.toISOString(),
        callId: row.callId,
      }));
  }

  /**
   * What turn `turnId` worked on: the chat's turns run one at a time, so
   * for the turn under way those it worked on last.
   */
  ofTurn(turnId: string): ChatSubject[] {
    return this.#db
      .select({ kind: work.subjectKind, id: work.subjectId })
      .from(work)
      .where(eq(work.turnId, turnId))
      .orderBy(desc(work.id))
      .all();
  }
}
