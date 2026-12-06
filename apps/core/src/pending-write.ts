import { and, eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { pendingWrite } from "./db/chat/schema.ts";

// That a chat waits on one write held for its person (held-steps.ts): one
// row in the chat's own SQLite (`pending_write`), whose table holds one
// row at most, so a chat never waits on two. Only that it waits: what
// became of the write is connect's alone (connect's pending.ts). The row
// goes only once connect says what became of it (chat-harness.ts
// `#react`), so nothing the Inbox lists is a write the chat forgot, and
// the chat's card and the Inbox always agree.

/** The write a chat waits on, as its record keeps it. */
export type PendingWriteRow = Omit<typeof pendingWrite.$inferSelect, "slot">;

/** The row's fixed key: a chat waits on one write at most. */
const slot = 1;

/** The write the chat whose object holds `db` waits on. */
export class PendingWrite {
  readonly #db: DrizzleSqliteDODatabase;

  /**
   * The turn that held a write here last (`heldIn`): its turn ends with
   * the round that held it however soon the write is decided. In memory,
   * and after a restart as the chat's record of the decision says
   * (`heldBefore`).
   */
  #heldIn: string | undefined;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** The write the chat waits on, if any. */
  get(): PendingWriteRow | undefined {
    const row = this.#db.select().from(pendingWrite).get();
    if (row === undefined) {
      return undefined;
    }
    const { slot: _slot, ...held } = row;
    return held;
  }

  /**
   * The chat waits on `held`, which the code step `held.step` of turn
   * `held.turnId` held: whether it does now, as none other stands (the
   * same write held again stands as it was).
   */
  hold(held: PendingWriteRow): boolean {
    this.#db
      .insert(pendingWrite)
      .values({ slot, ...held })
      .onConflictDoNothing()
      .run();
    const now = this.get();
    if (now?.id !== held.id) {
      return false;
    }
    this.#heldIn = held.turnId;
    return true;
  }

  /**
   * Whether turn `turnId` held a write: while the chat waits on it, and,
   * once it is decided, until the turn goes on past it (`goesOn`).
   */
  heldIn(turnId: string): boolean {
    return this.#heldIn === turnId || this.get()?.turnId === turnId;
  }

  /**
   * Turn `turnId` held a write decided before a restart, which its turn's
   * memory of it didn't outlive (`heldIn`): read again as the chat opens.
   */
  heldBefore(turnId: string): void {
    this.#heldIn = turnId;
  }

  /** Turn `turnId` goes on past the write it held, decided now (`heldIn`). */
  goesOn(turnId: string): void {
    if (this.#heldIn === turnId) {
      this.#heldIn = undefined;
    }
  }

  /** The chat no longer waits on write `id`: whether it did. */
  clear(id: string): boolean {
    return (
      this.#db
        .delete(pendingWrite)
        .where(and(eq(pendingWrite.slot, slot), eq(pendingWrite.id, id)))
        .returning({ id: pendingWrite.id })
        .get() !== undefined
    );
  }
}
