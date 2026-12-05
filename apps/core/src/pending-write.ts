import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import type { OutsideRead } from "./code-mode.ts";
import { pendingWrite } from "./db/chat/schema.ts";
import type { PendingWriteState, PendingWriteTell } from "./db/chat/schema.ts";
import type {
  HeldAnswer,
  HeldDecisionValue,
  HeldDecline,
} from "./held-steps.ts";

// The one write of a chat that waits for its person's OK (held-steps.ts):
// one record in the chat's own SQLite (`pending_write`), whose table holds
// one row at most, so a chat never has two. Every change of it is one
// conditional statement on that row, which takes effect or returns the
// row it found (`Change`), and what it found is what its caller goes on
// from: never a read made before an await. The object's SQLite is
// synchronous, so each statement is atomic, and nothing else changes the
// row between it and the caller's next line.
//
// How a write goes:
//   waiting   held by a script (`hold`); its turn ends with it
//   approved  its person said yes (`decide`)
//   declined  its person said no, or connect decided it elsewhere
//             (`decide`); or it ended unapproved (`end`): they wrote
//             instead, stopped, its turn's guard stopped it, a permission
//             it rests on was revoked
//   carrying  connect sends it, or declines it, retried until connect
//             confirms (`take`)
//   done      connect confirmed: its answer kept (`done`)
//   closed    the agent was told as owed (`close`); only now does a write
//             held later take the row (`hold`)
// How it was decided or ended (`decision`) and what that tells the agent
// (`tell`) are set together, once, by whatever decided or ended it. An
// ending that comes while it is carried out rewrites both in the same
// statement, and nothing turns a decline back into an approval: an
// approval whose confirmation was refused waits again (`waitAgain`) only
// while no ending came, so a write stopped or written over never waits
// again, and is declined in connect instead.
//
// Crash safety, state by state:
// - waiting: nothing runs; the record waits through any restart.
// - approved, declined, carrying, done: owed, and the object's alarm is
//   set while it is (chat-harness.ts `nextWake`), so a restart takes it up
//   again (`take` hands one carrying or done to a caller with nothing in
//   flight). Connect takes a held action at most once (connect's
//   pending.ts `take`), so a second run of it reads its stored answer by
//   its key (held-steps.ts `storedAnswer`): never sent twice, and one the
//   restart cut off before connect took it is sent then, never lost.
// - done: the note is written under a request ID of the write's own
//   (`decided:<id>`), which pi admits once however often it is asked
//   (pi-durable's `admitSubmission`), and the turn that follows is keyed
//   by the write too, so a restart before `close` does each once.

/** A chat's pending write, as its record keeps it. */
export type PendingWriteRow = typeof pendingWrite.$inferSelect;

/** What a write's carrying out answered, as its note tells the agent. */
export interface PendingWriteAnswer {
  held: HeldAnswer;
  readFrom: OutsideRead[];
}

/**
 * What a change of the record came to: whether it took effect, and the
 * write as it stands after, or as the change found it when it didn't.
 */
export interface Change {
  took: boolean;
  row: PendingWriteRow | undefined;
}

/** An unapproved ending of a write: why, and what it tells the agent. */
export interface WriteEnding {
  decision: HeldDecline;
  tell: PendingWriteTell;
}

/** Which write an ending ends: that of a turn, a run, or by its ID. */
export interface WriteOf {
  turnId?: string;
  runId?: string;
  id?: string;
}

/** The states a write still stands in for its person: not yet closed. */
export const openWriteStates = [
  "waiting",
  "approved",
  "declined",
  "carrying",
  "done",
] as const satisfies readonly PendingWriteState[];

/** The states an ending still changes: those before connect confirmed. */
const endableStates = [
  "waiting",
  "approved",
  "declined",
  "carrying",
] as const satisfies readonly PendingWriteState[];

/** Whether `row` still stands (`openWriteStates`). */
export const isOpenWrite = (row: PendingWriteRow | undefined): boolean =>
  row !== undefined && openWriteStates.some((state) => state === row.state);

/** The row's fixed key: a chat has one pending write at most. */
const slot = 1;

/** The write as `of` names it. */
const writeOf = ({ turnId, runId, id }: WriteOf): SQL | undefined =>
  and(
    turnId === undefined ? undefined : eq(pendingWrite.turnId, turnId),
    runId === undefined ? undefined : eq(pendingWrite.runId, runId),
    id === undefined ? undefined : eq(pendingWrite.id, id)
  );

/** The pending write of the chat whose object holds `db`. */
export class PendingWrite {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** The write as it stands now, if the chat ever held one. */
  get(): PendingWriteRow | undefined {
    return this.#db.select().from(pendingWrite).get();
  }

  /**
   * Holds the write `id`, made by run `runId` in the code step `step` of
   * turn `turnId`: it waits. Only over a closed write of another run, so
   * a chat waits on one at most and a run holds one.
   */
  hold(held: {
    id: string;
    step: string;
    runId: string;
    turnId: string;
  }): Change {
    const fresh = {
      ...held,
      state: "waiting" as const,
      decision: null,
      tell: null,
      reason: null,
      answer: null,
    };
    const row = this.#db
      .insert(pendingWrite)
      .values({ slot, ...fresh })
      .onConflictDoUpdate({
        target: pendingWrite.slot,
        set: fresh,
        setWhere: sql`${pendingWrite.state} = 'closed' AND ${pendingWrite.runId} <> ${held.runId}`,
      })
      .returning()
      .get();
    return row === undefined
      ? { took: false, row: this.get() }
      : { took: true, row };
  }

  /**
   * Takes the `decision` on write `id` (of step `step`, when given): only
   * while it waits. A turn follows it that tells the agent how it went,
   * and why it waited again (`waitAgain`) no longer stands.
   */
  decide(
    id: string,
    step: string | undefined,
    decision: HeldDecisionValue
  ): Change {
    return this.#change(
      {
        state: decision.decision === "approve" ? "approved" : "declined",
        decision,
        tell: sql`coalesce(${pendingWrite.tell}, 'turn')`,
        // Why it waited again stands no more.
        reason: null,
      },
      and(
        eq(pendingWrite.id, id),
        step === undefined ? undefined : eq(pendingWrite.step, step),
        eq(pendingWrite.state, "waiting")
      )
    );
  }

  /**
   * Ends the write (`of` names it) unapproved, as `ending` says, while
   * connect hasn't confirmed it yet: one not yet carried out is declined;
   * one being carried out goes on, as a decline from now on, which an
   * approval already sent comes to all the same.
   */
  end(ending: WriteEnding, of: WriteOf = {}): Change {
    return this.#change(
      {
        state: sql`CASE WHEN ${pendingWrite.state} = 'carrying' THEN 'carrying' ELSE 'declined' END`,
        decision: ending.decision,
        tell: ending.tell,
      },
      and(inArray(pendingWrite.state, endableStates), writeOf(of))
    );
  }

  /**
   * Starts carrying out a decided write, unless it is turn `exceptTurn`'s,
   * which still runs: the one statement that starts it, so only one caller
   * ever does. Not taken, the write as it found it: one carrying or done
   * already is for a caller with nothing in flight to take up again.
   */
  take(exceptTurn?: string): Change {
    return this.#change(
      { state: "carrying" },
      and(
        inArray(pendingWrite.state, ["approved", "declined"]),
        exceptTurn === undefined
          ? undefined
          : ne(pendingWrite.turnId, exceptTurn)
      )
    );
  }

  /**
   * Write `id`, being carried out by run `runId`, waits again: its
   * confirmation was refused, with why (`reason`). Only while it is still
   * approved: once an ending came, it is declined instead.
   */
  waitAgain(id: string, runId: string, reason: string): Change {
    return this.#change(
      { state: "waiting", runId, reason, decision: null },
      and(
        eq(pendingWrite.id, id),
        eq(pendingWrite.state, "carrying"),
        sql`json_extract(${pendingWrite.decision}, '$.decision') = 'approve'`
      )
    );
  }

  /** Write `id` was carried out, as connect confirmed: its answer kept. */
  done(id: string, answer: PendingWriteAnswer): Change {
    return this.#change(
      { state: "done", answer },
      and(eq(pendingWrite.id, id), eq(pendingWrite.state, "carrying"))
    );
  }

  /** The agent was told of write `id` as owed: it no longer stands. */
  close(id: string): Change {
    return this.#change(
      { state: "closed" },
      and(eq(pendingWrite.id, id), eq(pendingWrite.state, "done"))
    );
  }

  /** Changes the write as `set` says where `where` holds (`Change`). */
  #change(
    set: SQLiteUpdateSetSource<typeof pendingWrite>,
    where: SQL | undefined
  ): Change {
    const row = this.#db
      .update(pendingWrite)
      .set(set)
      .where(where)
      .returning()
      .get();
    return row === undefined
      ? { took: false, row: this.get() }
      : { took: true, row };
  }
}
