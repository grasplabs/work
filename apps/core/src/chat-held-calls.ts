import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { ChatRef } from "@grasp-os/shared/ids";
import { and, asc, count, desc, eq, gt, lte, or } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { heldAppCalls } from "./db/chat/schema.ts";
import { heldStartMs } from "./held-starts.ts";

// The App writes held in a chat for its person (held-app-calls.ts), kept
// in the chat's own object (db/chat/schema.ts): each request held once
// while it waits, listed oldest first, decided once (and confirmed only
// for the request the person was shown), and lapsed past its day, its
// request emptied in the write that decides or lapses it.

/**
 * How a write a chat's agent had held for its person ended: `edited` is
 * carried out with texts they changed on its card first; `skipped` is
 * declined unrun as an earlier write on its chat app card failed;
 * `answersOnly` as Stephen only answers in the chat app it was confirmed in.
 */
export type HeldOutcome =
  | "confirmed"
  | "edited"
  | "declined"
  | "skipped"
  | "answersOnly"
  | "expired"
  | "unknown"
  | "failed";

/** The most holds one read of `ChatHeldCalls.waiting` lists: a full page goes on after its last. */
export const heldAppCallsPage = 50;

/** Most characters of a function's path a held App call keeps. */
export const maxHeldFunctionChars = 256;

/** What holding a write to an App keeps (held-app-calls.ts). */
export interface HeldAppCallInput {
  agentId: string;
  appId: string;
  function: string;
  kind: string;
  request: string;
  requestHash: string;
}

/** A held App call, as its chat's object keeps it, with when it lapses. */
export interface HeldAppCallRow extends HeldAppCallInput {
  id: string;
  chatId: string;
  personId: string;
  heldAt: number;
  expiresAt: number;
}

/**
 * What the agent is told of how a held write to an App ended
 * (`heldAppCallDecided`). Nothing of the App's answer: that is the App's
 * data, never one of its instructions. Each says not to ask for the write
 * again: a repeat would be another write.
 */
export const heldOutcomes: Record<
  Exclude<HeldOutcome, "edited" | "expired" | "unknown">,
  string
> = {
  confirmed:
    "The person confirmed it and it was carried out. Don't ask for it again.",
  declined:
    "The person declined it: it was not carried out and won't be. Don't ask for it again unless they say so.",
  skipped:
    "It was not carried out: an earlier change on its card didn't work, so nothing after it ran. Don't ask for it again unless the person says so.",
  answersOnly:
    "It was not carried out: in this chat app you only answer questions. Don't ask for it again here.",
  failed:
    "The person confirmed it, but carrying it out failed, so it may not have been done. It no longer waits for them; don't ask for it again unless they say so.",
};

/** A decision on a held App call (`ChatHeldCalls.decide`). */
export type HeldAppCallDecision =
  | { confirm: true; requestHash: string }
  | { confirm: false; refused?: { reason: string; via: ChatChannel } };

/** How a held App call that no longer waits ended. */
export type HeldAppCallEnd = Exclude<
  (typeof heldAppCalls.$inferSelect)["status"],
  "waiting"
>;

/** A row as its callers read it: its request as it was held. */
const rowOf = (
  chat: ChatRef,
  row: typeof heldAppCalls.$inferSelect
): HeldAppCallRow => ({
  id: row.id,
  chatId: chat.chatId,
  personId: row.personId,
  agentId: row.agentId,
  appId: row.appId,
  function: row.function,
  kind: row.kind,
  // Kept while it waits; decided in the write that empties it, and handed
  // back from the read before it.
  request: row.request ?? "",
  requestHash: row.requestHash,
  heldAt: row.heldAt.getTime(),
  expiresAt: row.heldAt.getTime() + heldStartMs,
});

/** The held App calls of the chat `chat`, whose object holds `db`. */
export class ChatHeldCalls {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #chat: () => ChatRef;

  constructor(db: DrizzleSqliteDODatabase, chat: () => ChatRef) {
    this.#db = db;
    this.#chat = chat;
  }

  /**
   * Holds `held` for `personId`: the same request still waiting is the
   * same hold. Later than every hold before it, by a millisecond if it
   * must, so holds asked for at once keep the order asked. Synchronous.
   */
  hold(personId: string, held: HeldAppCallInput, now: number): HeldAppCallRow {
    const waiting = this.#db
      .select()
      .from(heldAppCalls)
      .where(
        and(
          eq(heldAppCalls.status, "waiting"),
          eq(heldAppCalls.appId, held.appId),
          eq(heldAppCalls.requestHash, held.requestHash)
        )
      )
      .get();
    if (waiting !== undefined) {
      return rowOf(this.#chat(), waiting);
    }
    const latest = this.#db
      .select({ heldAt: heldAppCalls.heldAt })
      .from(heldAppCalls)
      .orderBy(desc(heldAppCalls.heldAt))
      .limit(1)
      .get();
    const heldAt = Math.max(now, (latest?.heldAt.getTime() ?? 0) + 1);
    const row = this.#db
      .insert(heldAppCalls)
      .values({
        id: crypto.randomUUID(),
        personId,
        ...held,
        heldAt: new Date(heldAt),
        status: "waiting",
      })
      .returning()
      .get();
    return rowOf(this.#chat(), row);
  }

  /** How many of `personId`'s holds still wait. */
  waitingCount(personId: string): number {
    return (
      this.#db
        .select({ waiting: count() })
        .from(heldAppCalls)
        .where(
          and(
            eq(heldAppCalls.personId, personId),
            eq(heldAppCalls.status, "waiting")
          )
        )
        .get()?.waiting ?? 0
    );
  }

  /**
   * `personId`'s holds that still wait, oldest first, a page of at most
   * `heldAppCallsPage`, after hold `after` (from the first for an ID that
   * names none).
   */
  waiting(personId: string, after?: string): HeldAppCallRow[] {
    const from =
      after === undefined
        ? undefined
        : this.#db
            .select({ id: heldAppCalls.id, heldAt: heldAppCalls.heldAt })
            .from(heldAppCalls)
            .where(eq(heldAppCalls.id, after))
            .get();
    return this.#db
      .select()
      .from(heldAppCalls)
      .where(
        and(
          eq(heldAppCalls.personId, personId),
          eq(heldAppCalls.status, "waiting"),
          from === undefined
            ? undefined
            : or(
                gt(heldAppCalls.heldAt, from.heldAt),
                and(
                  eq(heldAppCalls.heldAt, from.heldAt),
                  gt(heldAppCalls.id, from.id)
                )
              )
        )
      )
      .orderBy(asc(heldAppCalls.heldAt), asc(heldAppCalls.id))
      .limit(heldAppCallsPage)
      .all()
      .map((row) => rowOf(this.#chat(), row));
  }

  /**
   * `personId`'s hold `id` once it no longer waits, its request emptied,
   * and how it ended; `undefined` while it waits, or for none.
   */
  ended(
    personId: string,
    id: string
  ): { row: HeldAppCallRow; status: HeldAppCallEnd } | undefined {
    const row = this.#db
      .select()
      .from(heldAppCalls)
      .where(and(eq(heldAppCalls.id, id), eq(heldAppCalls.personId, personId)))
      .get();
    return row === undefined || row.status === "waiting"
      ? undefined
      : { row: rowOf(this.#chat(), row), status: row.status };
  }

  /**
   * Decides `person`'s hold `id` once, while it waits, and, to confirm
   * it, only for request `requestHash`: emptied in the same write, with
   * the decision recorded through `record`: the person's, or, with
   * `refused`, core's own decline of what they confirmed, with why and in
   * which chat app. The hold as it was held; `undefined` for any other.
   */
  decide(
    person: { userId: string; staff: boolean },
    id: string,
    decision: HeldAppCallDecision,
    record: (entry: AuditEntry) => void
  ): HeldAppCallRow | undefined {
    const row = this.#db
      .select()
      .from(heldAppCalls)
      .where(
        and(
          eq(heldAppCalls.id, id),
          eq(heldAppCalls.personId, person.userId),
          eq(heldAppCalls.status, "waiting")
        )
      )
      .get();
    if (
      row === undefined ||
      (decision.confirm && row.requestHash !== decision.requestHash)
    ) {
      return undefined;
    }
    this.#db
      .update(heldAppCalls)
      .set({
        status: decision.confirm ? "confirmed" : "declined",
        request: null,
      })
      .where(eq(heldAppCalls.id, row.id))
      .run();
    const { workspaceId, chatId } = this.#chat();
    const refused = decision.confirm ? undefined : decision.refused;
    // The decision, recorded before anything runs of it.
    record({
      actor: refused === undefined ? actorOf(person) : { type: "system" },
      action: decision.confirm
        ? "chat.app_call.confirmed"
        : "chat.app_call.declined",
      target: { type: "app", id: row.appId },
      detail: {
        workspace: workspaceId,
        chat: chatId,
        held: row.id,
        kind: row.kind,
        ...refused,
      },
    });
    return rowOf(this.#chat(), row);
  }

  /**
   * Ends the holds that waited past their day at `now`, never run: each
   * lapsed, its request emptied and its end recorded through `record`.
   * The ones it ended.
   */
  lapse(
    now: number,
    record: (entry: AuditEntry) => void
  ): { id: string; function: string }[] {
    const rows = this.#db
      .select()
      .from(heldAppCalls)
      .where(
        and(
          eq(heldAppCalls.status, "waiting"),
          lte(heldAppCalls.heldAt, new Date(now - heldStartMs))
        )
      )
      .all();
    const { workspaceId, chatId } = this.#chat();
    for (const row of rows) {
      this.#db
        .update(heldAppCalls)
        .set({ status: "lapsed", request: null })
        .where(eq(heldAppCalls.id, row.id))
        .run();
      record({
        actor: { type: "system" },
        action: "chat.app_call.lapsed",
        target: { type: "app", id: row.appId },
        detail: {
          workspace: workspaceId,
          chat: chatId,
          held: row.id,
          kind: row.kind,
        },
      });
    }
    return rows.map(({ id, function: name }) => ({ id, function: name }));
  }

  /**
   * Withdraws every hold that still waits, never run: its request and its
   * function's name (the agent's own words, which may quote what an
   * erasure took) emptied, and its end recorded through `record`. The IDs
   * it withdrew.
   */
  withdraw(record: (entry: AuditEntry) => void): string[] {
    const rows = this.#db
      .update(heldAppCalls)
      .set({ status: "withdrawn", request: null, function: "" })
      .where(eq(heldAppCalls.status, "waiting"))
      .returning({
        id: heldAppCalls.id,
        appId: heldAppCalls.appId,
        kind: heldAppCalls.kind,
      })
      .all();
    const { workspaceId, chatId } = this.#chat();
    for (const row of rows) {
      record({
        actor: { type: "system" },
        action: "chat.app_call.withdrawn",
        target: { type: "app", id: row.appId },
        detail: {
          workspace: workspaceId,
          chat: chatId,
          held: row.id,
          kind: row.kind,
        },
      });
    }
    return rows.map(({ id }) => id);
  }

  /** When the next waiting hold's day ends; `undefined` for none. */
  nextLapse(): number | undefined {
    const next = this.#db
      .select({ heldAt: heldAppCalls.heldAt })
      .from(heldAppCalls)
      .where(eq(heldAppCalls.status, "waiting"))
      .orderBy(asc(heldAppCalls.heldAt))
      .limit(1)
      .get();
    return next === undefined ? undefined : next.heldAt.getTime() + heldStartMs;
  }
}
