import type { Message } from "@earendil-works/pi-ai";
import type { ChatWork } from "@grasp-os/shared/chat";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { entryOfMessage } from "./chat-transcript.ts";
import type { ChatTranscript } from "./chat-transcript.ts";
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
// - What a Build it made says whether Grasp answered after it
//   (`ChatWork.built`), the one fact a new App's or workflow's page needs
//   of the chat (web's frame/setting-up.tsx): a latch, and nothing else.
//   Set "unanswered" as Build it makes it (`made`), flipped to "answered"
//   once a turn ends with an answer after it (`answer`), never back; a
//   Build it of it again sets it anew. Kept in this table alone, carried
//   as its row moves. A flip that is missed (the read after a turn failed)
//   leaves it "unanswered", which the page reads as ready, or as not set
//   up only where the chat stopped or was cut off: a fault shows the page
//   as it is, never stuck. Nothing repairs it: the next turn's end flips it.

/** How many subjects a chat's work keeps: those it worked on last. */
export const chatWorkKept = 100;

/**
 * Whether `message` answers: the agent's, not a response that failed or
 * was stopped, whose words count for none (chat-transcript.ts
 * `answersAfter`).
 */
const answers = (message: Message): boolean =>
  message.role === "assistant" &&
  message.stopReason !== "error" &&
  message.stopReason !== "aborted";

/**
 * The last answer among `shown` (`answers`), oldest first: one of the
 * agent's own entries, never the recall a question's entry shows beside
 * it (chat-transcript.ts `messageIdOf`).
 */
const lastAnswerIn = (
  shown: Awaited<ReturnType<ChatTranscript["between"]>>
): number | undefined => {
  let asked: number | undefined;
  let last: number | undefined;
  for (const { id, shown: each } of shown) {
    if (each.message.role === "user") {
      asked = entryOfMessage(id);
    } else if (entryOfMessage(id) !== asked && answers(each.message)) {
      last = id;
    }
  }
  return last;
};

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
  keep(
    { kind, id }: ChatSubject,
    { turnId, callId }: WorkedIn,
    /** Build it made it now, after message `after` (`made`). */
    madeAfter?: number
  ): void {
    this.#storage.transactionSync(() => {
      const [last] = this.#db
        .select({ at: work.at })
        .from(work)
        .orderBy(desc(work.id))
        .limit(1)
        .all();
      const at = new Date(Math.max(Date.now(), (last?.at.getTime() ?? 0) + 1));
      const ofSubject = and(eq(work.subjectKind, kind), eq(work.subjectId, id));
      // Whether Grasp answered its Build it: carried as the row moves.
      const kept = this.#db
        .select({ built: work.built, builtAfter: work.builtAfter })
        .from(work)
        .where(ofSubject)
        .get();
      const built =
        madeAfter === undefined
          ? {
              built: kept?.built ?? null,
              builtAfter: kept?.builtAfter ?? null,
            }
          : { built: "unanswered" as const, builtAfter: madeAfter };
      // Again as the latest: a new row, ordered after every other.
      this.#db.delete(work).where(ofSubject).run();
      this.#db
        .insert(work)
        .values({
          subjectKind: kind,
          subjectId: id,
          turnId,
          callId,
          at,
          ...built,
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

  /**
   * Keeps `subject`, which Build it made from plan `callId` after message
   * `after` (the last the chat showed), as the latest the chat worked on,
   * its Build it not answered yet.
   */
  made(subject: ChatSubject, callId: string, after: number): void {
    this.keep(subject, { turnId: null, callId }, after);
  }

  /**
   * Flips what Build it made to answered where the chat (`transcript`)
   * shows an answer after it: read as a turn ended, however it ended.
   * Reads only while one waits on it, from the oldest such. Whether any
   * flipped.
   */
  async answer(transcript: ChatTranscript): Promise<boolean> {
    const [waiting] = this.#db
      .select({ after: work.builtAfter })
      .from(work)
      .where(eq(work.built, "unanswered"))
      .orderBy(work.builtAfter)
      .limit(1)
      .all();
    if (waiting?.after === null || waiting === undefined) {
      return false;
    }
    const last = lastAnswerIn(await transcript.between(waiting.after));
    if (last === undefined) {
      return false;
    }
    const flipped = this.#db
      .update(work)
      .set({ built: "answered" })
      .where(and(eq(work.built, "unanswered"), lt(work.builtAfter, last)))
      .returning({ id: work.id })
      .all();
    return flipped.length > 0;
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
        ...(row.built === null ? {} : { built: row.built }),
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
