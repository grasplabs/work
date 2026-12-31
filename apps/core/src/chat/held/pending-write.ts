import { and, eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { pendingWrite } from "../../db/chat/schema.ts";

// That a chat waits on one write held for its person (steps.ts): one
// row in the chat's own SQLite (`pending_write`), whose table holds one
// row at most, so a chat never waits on two. Only that it waits: what
// became of the write is connect's alone (connect's calls/pending.ts). The row
// goes only once the chat's agent read what became of it, or the chat
// declined it itself (chat/harness.ts `#react`), so nothing the Inbox
// lists is a write the chat forgot, and the chat's card and the Inbox
// always agree. That a run held it, which outlasts the row, is the run's
// own record (chat/assistant/chat-code-runs.ts `keepHeld`).

/** The write a chat waits on, as its record keeps it. */
export type PendingWriteRow = Omit<typeof pendingWrite.$inferSelect, "slot">;

/** The row's fixed key: a chat waits on one write at most. */
const slot = 1;

/** The write the chat whose object holds `db` waits on. */
export class PendingWrite {
  readonly #db: DrizzleSqliteDODatabase;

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
    return this.get()?.id === held.id;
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
