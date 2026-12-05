import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import type { OutsideRead } from "./code-mode.ts";
import { pendingWrite } from "./db/chat/schema.ts";
import type { PendingWriteState } from "./db/chat/schema.ts";
import type { HeldAnswer, HeldDecisionValue } from "./held-steps.ts";

// The one write of a chat that waits for its person's OK (held-steps.ts):
// one record in the chat's own SQLite (`pending_write`), whose table holds
// one row at most, so a chat never has two. Every change of it is one
// conditional statement on that row, which takes effect or doesn't, and
// what it found is what its caller goes on from: never a read made before
// an await. The object's SQLite is synchronous, so each statement is
// atomic, and nothing else changes the row between it and the caller's
// next line.
//
// How a write goes:
//   waiting   held by a script (`hold`); its turn ends with it
//   approved  the person said yes, or connect decided it elsewhere (an
//             Inbox press, a Teams card: `settled`, read from connect)
//   declined  the person said no, wrote instead, or stopped; or its day
//             ended (`expired`)
//   carrying  being carried out (`take`): connect runs or declines it
//   done      carried out, its answer kept (`answer`)
//   noted     the agent was told (the `<decided>` note), where it is owed
//   dropped   its run lost its authority, or its turn's guard stopped it
// A confirmation refused as it ran goes from `carrying` back to `waiting`,
// with why (`reason`). `noted` and `dropped` are final: only then does a
// write held later take the row (`hold`). A stop, or the person's message,
// changes no state it can't, only whether the agent is told (`notes`) and
// a turn follows (`follows`).
//
// Crash safety, state by state:
// - waiting: nothing runs; the record waits through any restart.
// - approved, declined: owed; the object's alarm wakes it soon
//   (chat-harness.ts `wake`), and `take` starts the carrying out once its
//   turn is over.
// - carrying: taken up again as the object opens or its alarm wakes it
//   (chat-harness.ts `resume`: `take` hands it to a caller with nothing in
//   flight). Connect takes a held action at most once (connect's
//   pending.ts `take`), so a second run of it reads its stored answer by
//   its key (held-steps.ts `storedAnswer`): never sent twice, and one the
//   restart cut off before connect took it is sent then, never lost.
// - done: the note is written under a request ID of the write's own
//   (`decided:<id>`), which pi admits once however often it is asked
//   (pi-durable's `admitSubmission`), then `noted`, once, and only that
//   step starts the turn that follows.

/** A chat's pending write, as its record keeps it. */
export type PendingWriteRow = typeof pendingWrite.$inferSelect;

/** What a write's carrying out answered, as its note tells the agent. */
export interface PendingWriteAnswer {
  held: HeldAnswer[];
  readFrom: OutsideRead[];
}

/** The states a write still stands in for its person: not yet final. */
export const openWriteStates = [
  "waiting",
  "approved",
  "declined",
  "carrying",
  "done",
] as const satisfies readonly PendingWriteState[];

/** Whether `row` still stands (`openWriteStates`). */
export const isOpenWrite = (row: PendingWriteRow | undefined): boolean =>
  row !== undefined && openWriteStates.some((state) => state === row.state);

/** The row's fixed key: a chat has one pending write at most. */
const slot = 1;

/** The state a decision takes the write to. */
const stateOf = (decision: HeldDecisionValue): "approved" | "declined" =>
  decision.decision === "approve" || decision.decision === "settled"
    ? "approved"
    : "declined";

/** A stop's decision: declined, said by nobody's words. */
const stopped: HeldDecisionValue = { decision: "decline" };

/** The write while it still stands, of turn `turnId` when given. */
const openOf = (turnId: string | undefined): SQL | undefined =>
  and(
    inArray(pendingWrite.state, openWriteStates),
    turnId === undefined ? undefined : eq(pendingWrite.turnId, turnId)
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
   * turn `turnId`: it waits. Only over a final write of another run, so
   * a chat waits on one at most and a run holds one: false otherwise.
   */
  hold(held: {
    id: string;
    step: string;
    runId: string;
    turnId: string;
  }): boolean {
    const fresh = {
      ...held,
      state: "waiting" as const,
      decision: null,
      reason: null,
      answer: null,
      notes: true,
      follows: true,
    };
    return (
      this.#db
        .insert(pendingWrite)
        .values({ slot, ...fresh })
        .onConflictDoUpdate({
          target: pendingWrite.slot,
          set: fresh,
          setWhere: sql`${pendingWrite.state} IN ('noted', 'dropped') AND ${pendingWrite.runId} <> ${held.runId}`,
        })
        .returning({ id: pendingWrite.id })
        .get() !== undefined
    );
  }

  /**
   * Takes the person's `decision` on write `id` (of step `step`, when
   * given): only while it waits. The write as this decided it; none when
   * it didn't, for the caller to read why (`get`).
   */
  decide(
    id: string,
    step: string | undefined,
    decision: HeldDecisionValue
  ): PendingWriteRow | undefined {
    return this.#db
      .update(pendingWrite)
      .set({ state: stateOf(decision), decision })
      .where(
        and(
          eq(pendingWrite.id, id),
          step === undefined ? undefined : eq(pendingWrite.step, step),
          eq(pendingWrite.state, "waiting")
        )
      )
      .returning()
      .get();
  }

  /**
   * The person wrote instead of deciding: a write that waits is declined
   * with their words (`decision`); one decided already keeps its decision,
   * an approval included. Either way their message's run hears how it
   * went, so no turn follows it. The write as it stands after.
   */
  writtenInstead(decision: HeldDecisionValue): PendingWriteRow | undefined {
    return this.#db
      .update(pendingWrite)
      .set({
        state: sql`CASE WHEN ${pendingWrite.state} = 'waiting' THEN 'declined' ELSE ${pendingWrite.state} END`,
        decision: sql`CASE WHEN ${pendingWrite.state} = 'waiting' THEN ${JSON.stringify(decision)} ELSE ${pendingWrite.decision} END`,
        follows: false,
      })
      .where(inArray(pendingWrite.state, openWriteStates))
      .returning()
      .get();
  }

  /**
   * Stops the write (of turn `turnId`, when given): one not yet carrying
   * out is declined, and whatever it comes to, the agent is told nothing
   * and no turn follows. The write as it stands after.
   */
  stop(turnId?: string): PendingWriteRow | undefined {
    const before = sql`${pendingWrite.state} IN ('waiting', 'approved')`;
    return this.#db
      .update(pendingWrite)
      .set({
        state: sql`CASE WHEN ${before} THEN 'declined' ELSE ${pendingWrite.state} END`,
        decision: sql`CASE WHEN ${before} THEN ${JSON.stringify(stopped)} ELSE ${pendingWrite.decision} END`,
        notes: false,
        follows: false,
      })
      .where(openOf(turnId))
      .returning()
      .get();
  }

  /**
   * Drops the write of turn `turnId`, which its guard stopped: one not yet
   * carrying out waits on nothing, and whatever it comes to, the agent is
   * told nothing and no turn follows. The write as it stands after.
   */
  dropOfTurn(turnId: string): PendingWriteRow | undefined {
    return this.#db
      .update(pendingWrite)
      .set({
        state: sql`CASE WHEN ${pendingWrite.state} IN ('waiting', 'approved', 'declined') THEN 'dropped' ELSE ${pendingWrite.state} END`,
        notes: false,
        follows: false,
      })
      .where(openOf(turnId))
      .returning()
      .get();
  }

  /**
   * Drops the write run `runId` held, not yet carrying out, as that run
   * lost its authority: its ID, if this dropped it.
   */
  dropOfRun(runId: string): string | undefined {
    return this.#db
      .update(pendingWrite)
      .set({ state: "dropped" })
      .where(
        and(
          eq(pendingWrite.runId, runId),
          inArray(pendingWrite.state, ["waiting", "approved", "declined"])
        )
      )
      .returning({ id: pendingWrite.id })
      .get()?.id;
  }

  /**
   * Starts carrying out a decided write, unless it is turn `exceptTurn`'s,
   * which still runs: the one statement that starts it, so only one caller
   * ever does. With none to start, one carrying or done already, for a
   * caller with nothing in flight to take up again after a restart.
   */
  take(exceptTurn?: string): PendingWriteRow | undefined {
    const notOf =
      exceptTurn === undefined
        ? undefined
        : ne(pendingWrite.turnId, exceptTurn);
    return (
      this.#db
        .update(pendingWrite)
        .set({ state: "carrying" })
        .where(
          and(inArray(pendingWrite.state, ["approved", "declined"]), notOf)
        )
        .returning()
        .get() ??
      this.#db
        .select()
        .from(pendingWrite)
        .where(and(inArray(pendingWrite.state, ["carrying", "done"]), notOf))
        .get()
    );
  }

  /**
   * Write `id`, being carried out by run `runId`, waits again: its
   * confirmation was refused, with why (`reason`).
   */
  waitAgain(id: string, runId: string, reason: string | null): boolean {
    return this.#carrying(id, {
      state: "waiting",
      runId,
      reason,
      decision: null,
    });
  }

  /** Write `id` was carried out: its answer kept for the note. */
  done(id: string, answer: PendingWriteAnswer): boolean {
    return this.#carrying(id, { state: "done", answer });
  }

  /** Write `id`'s carrying out lost its authority: it hands nothing on. */
  dropCarrying(id: string): boolean {
    return this.#carrying(id, { state: "dropped" });
  }

  /**
   * The agent was told of write `id`, as owed: the write as this noted
   * it, whose `follows` says whether a turn follows; none when it wasn't
   * done, or was noted already.
   */
  noted(id: string): PendingWriteRow | undefined {
    return this.#db
      .update(pendingWrite)
      .set({ state: "noted" })
      .where(and(eq(pendingWrite.id, id), eq(pendingWrite.state, "done")))
      .returning()
      .get();
  }

  /** The write run `runId` held, whatever became of it. */
  ofRun(runId: string): PendingWriteRow | undefined {
    return this.#db
      .select()
      .from(pendingWrite)
      .where(eq(pendingWrite.runId, runId))
      .get();
  }

  /**
   * Whether turn `turnId` holds a write that still stands: its turn ends
   * with it, and the agent's calls after it in the turn are refused.
   */
  heldIn(turnId: string): boolean {
    const row = this.get();
    return row?.turnId === turnId && isOpenWrite(row);
  }

  /** Changes write `id` as `change` says, only while it is carried out. */
  #carrying(
    id: string,
    change: Partial<typeof pendingWrite.$inferInsert>
  ): boolean {
    return (
      this.#db
        .update(pendingWrite)
        .set(change)
        .where(and(eq(pendingWrite.id, id), eq(pendingWrite.state, "carrying")))
        .returning({ id: pendingWrite.id })
        .get() !== undefined
    );
  }
}
