import { auditProvenanceMaxItems } from "@grasp-os/shared/audit";
import { chatToolEventsKept } from "@grasp-os/shared/chat";
import type { ChatToolEvent } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { identifierSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import type { CodeRunAdmission, CodeRunCall } from "./agent-scope.ts";
import { toolCallSchema, toolEventOf } from "./chat-tool-events.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { codeLimits } from "./code-mode.ts";
import type { OutsideRead, codeRuntime } from "./code-mode.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
import {
  codeRuns,
  maxToolCallIdChars,
  runSources,
  sources as chatSources,
  toolEvents,
} from "./db/chat/schema.ts";
import { inList } from "./db/d1.ts";
import { outsideReadOf, untrustedBrainText } from "./history-access.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import type { PendingWrite, PendingWriteRow } from "./pending-write.ts";

// A chat's code runs, kept in the chat's own object (chat-session.ts):
// each run's lease, which its stubs answer to and its writes are admitted
// by, only while it is open and has calls left (in memory, so a restart
// ends every run, its record saying `interrupted`); its record, as
// evidence of what ran and how it ended; the calls it made, as the chat
// shows them; and what the chat and each run read from, which the chat's
// provenance and its withheld runs rest on (chat-session.ts
// `#withheldRuns`).

/**
 * The run of the answer of write `id` once decided (`keepHeldAnswer`):
 * the same however often it is kept, never a code run's (a UUID).
 */
const decidedRunOf = (id: string): string => `decided:${id}`;

/**
 * Most ended runs an object remembers, code runs and tool calls alike
 * (agent-tools.ts), to refuse and log a call from one: many turns' worth,
 * though a turn may open any number (chat-agent.ts). One forgotten is
 * refused all the same (`#leases`).
 */
export const endedRunsKept = 3000;

/**
 * Most code run records a chat keeps, newest first: a long chat's run
 * history, bounded.
 */
export const codeRunRecordsKept = 1000;

/**
 * A code run as the object keeps its lease: open, with the API calls it
 * has made and when it opened (a revocation after that ends it); or
 * closed, by its end or a revocation, with whether a call after that was
 * logged yet. One that held a write for its person stays open, but its
 * record refuses every call of it after (`#waits`).
 */
export type CodeRunLease =
  | { calls: number; openedAt: number }
  | { closed: "ended" | "revoked"; reported: boolean };

/** What a code run's record keeps of its module, as it opens. */
export interface CodeRunOpening {
  toolCallId: string;
  sourceHash: string;
  sourceChars: number;
}

/**
 * The sources one API call of a code run read from, as it records them:
 * a connection, by its identifier.
 */
export const sourcesSchema = z
  .array(identifierSchema)
  .max(auditProvenanceMaxItems);

/** What a chat read, as `keepRead` keeps it. */
export const traceSchema = z.array(z.string());

/** Most characters of what a chat read that its writes are traced to. */
export const traceCharsMax = 200_000;

/**
 * Longest source a run's result rests on: a connection call's names its
 * connection, action and resource, each up to an identifier
 * (`connectionRead` in agent-scope.ts).
 */
const runReadMaxLength = 1024;

/** What one API call of a code run read, as the run keeps it. */
export const runReadsSchema = z
  .array(z.string().min(1).max(runReadMaxLength))
  .max(auditProvenanceMaxItems);

/**
 * What a chat's words rest on, as it hands them to another chat of its
 * person's (chat-ask-soul.ts): what the chat read from (`sources`), what
 * its runs' results rest on (`reads`), the connections whose words they were
 * told (`told`), and whether it read anything from outside, an attachment
 * or something only its person may read.
 */
export const restsSchema = z.strictObject({
  sources: z.array(identifierSchema),
  reads: z.array(z.string().min(1).max(runReadMaxLength)),
  told: z.array(
    z.union([
      z.strictObject({
        connectionId: z.string(),
        told: z.enum(["tools", "account"]),
      }),
      z.strictObject({
        connectionId: z.string().nullable(),
        told: z.literal("app"),
      }),
    ])
  ),
  outside: z.boolean(),
  attachment: z.boolean(),
  private: z.boolean(),
});
export type Rests = z.infer<typeof restsSchema>;

/** Where the chat keeps what it read that its writes are traced to (`keepRead`). */
const traceKey = "trace";

/** The turn whose runs last read mail through a connection (`keepRead`). */
const mailReadKey = "mail-read";

/**
 * The writes held for the chat's person after their turn read mail
 * (`heldNow`), by their IDs, while they wait: what a card of them warns
 * of, whichever turn's card it is.
 */
const mailedKey = "mailed";

const mailedSchema = z.array(z.string());

/**
 * Where the chat keeps, for good, that one of its runs read from outside
 * (`readOutside`). Kept apart from the runs' own records, which are
 * pruned, while the model still carries what it read.
 */
const outsideReadKey = "outside-read";

/**
 * Runs whose results and subsequent copies have been committed as withheld
 * in pi's context (`WithheldDoc`). Updated only after `withhold()` commits,
 * never during a concurrent readability check (`markWithheld`).
 */
const contextWithheldKey = "context-withheld";

// An attachment's name, text or picture can carry someone else's
// instructions, but has no source of its own a run's `readFrom` names.
const attachmentReadKey = "attachment-read";

/** A held input depends on exactly the sources known when it was checked.
 * Run records age out and a single run may read more after asking. The
 * source rows only grow. Bind their distinct prefix by digest too, so a
 * restore or a change in SQLite row order can only refuse a release. */
export interface SourceBoundary {
  count: number;
  digest: string;
}

/** Stored hold evidence: explicit active sources, or a legacy prefix boundary. */
export type PinnedSources = { sources: string[] } | SourceBoundary;

export const boundaryOf = async (
  sources: readonly string[]
): Promise<SourceBoundary> => ({
  count: sources.length,
  digest: await sha256Hex(JSON.stringify(sources)),
});

/** The code runs of the chat whose object holds `db`. */
export class ChatCodeRuns {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #storage: DurableObjectStorage;
  readonly #outsideChanged: () => void;

  /** The chat whose object it is, as the object's name gives it. */
  readonly #chat: () => ChatRef;

  /** The write the chat waits on (pending-write.ts). */
  readonly #write: PendingWrite;

  /**
   * Leases by run ID (`CodeRunLease`). Closed runs are kept, oldest first,
   * only up to {@link endedRunsKept}: a run forgotten answers as ended,
   * unlogged.
   */
  readonly #leases = new Map<string, CodeRunLease>();

  /**
   * What each turn's runs gathered for it, by turn, while it runs: the
   * calls its code made, as the chat shows them. Taken by the turn as it
   * ends (`gathered`).
   */
  readonly #gathered = new Map<string, { calls: ToolCall[] }>();

  constructor(
    db: DrizzleSqliteDODatabase,
    storage: DurableObjectStorage,
    chat: () => ChatRef,
    write: PendingWrite,
    outsideChanged: () => void
  ) {
    this.#db = db;
    this.#storage = storage;
    this.#chat = chat;
    this.#write = write;
    this.#outsideChanged = outsideChanged;
  }

  /**
   * Marks every code run still `running` as `interrupted`: no run is open
   * when the object wakes, so each was ended by the restart, its lease
   * with it. Nothing is run again.
   */
  closeInterrupted(): void {
    this.#db
      .update(codeRuns)
      .set({ status: "interrupted", endedAt: new Date() })
      .where(eq(codeRuns.status, "running"))
      .run();
  }

  /**
   * Opens a code run of turn `turnId`: its lease, and its record, as
   * `running` on this runtime. Its ID is random, and the only way its
   * stubs reach it.
   */
  open(
    turnId: string,
    opening: CodeRunOpening,
    runtime: ReturnType<typeof codeRuntime>
  ): string {
    const again = this.#reopened(opening.toolCallId);
    if (again !== undefined) {
      return again;
    }
    const id = crypto.randomUUID();
    this.#storage.transactionSync(() => {
      this.#db
        .insert(codeRuns)
        .values({
          id,
          turnId,
          ...opening,
          toolCallId: opening.toolCallId.slice(0, maxToolCallIdChars),
          ...runtime,
          status: "running",
          startedAt: new Date(),
        })
        .run();
      // The chat keeps the records of its latest runs only.
      this.#db
        .delete(codeRuns)
        .where(
          sql`${codeRuns.id} NOT IN (SELECT ${codeRuns.id} FROM ${codeRuns} ORDER BY ${codeRuns.startedAt} DESC LIMIT ${codeRunRecordsKept})`
        )
        .run();
    });
    this.#leases.set(id, { calls: 0, openedAt: Date.now() });
    return id;
  }

  /**
   * The run of tool call `toolCallId` taken up again where a restart cut
   * it off, as pi resumes its script: as it was, from when it first opened
   * (so a revocation since then closes it, as it would have), open with
   * the calls it made counted; one that held a write still refuses every
   * call after it, as its record says (`#waits`). Undefined when the call
   * has no such run.
   */
  #reopened(toolCallId: string): string | undefined {
    const cut = this.#db
      .select({ id: codeRuns.id, startedAt: codeRuns.startedAt })
      .from(codeRuns)
      .where(
        and(
          eq(codeRuns.toolCallId, toolCallId.slice(0, maxToolCallIdChars)),
          eq(codeRuns.status, "interrupted")
        )
      )
      .orderBy(desc(codeRuns.startedAt))
      .get();
    if (cut === undefined) {
      return undefined;
    }
    this.#db
      .update(codeRuns)
      .set({ status: "running", endedAt: null })
      .where(eq(codeRuns.id, cut.id))
      .run();
    const calls = this.#db
      .select({ count: sql<number>`count(*)` })
      .from(toolEvents)
      .where(eq(toolEvents.callId, toolCallId))
      .get();
    this.#leases.set(cut.id, {
      calls: calls?.count ?? 0,
      openedAt: cut.startedAt.getTime(),
    });
    return cut.id;
  }

  /**
   * The run of tool call `toolCallId`, whatever its record says of it, if
   * it has one: the step's run, which its result is described from, and
   * whose lease its calls answer to (refused once it closed). One a restart
   * cut off is taken up again, as pi resumes its script (`#reopened`).
   */
  of(toolCallId: string): string | undefined {
    const run = this.#db
      .select({ id: codeRuns.id, status: codeRuns.status })
      .from(codeRuns)
      .where(eq(codeRuns.toolCallId, toolCallId.slice(0, maxToolCallIdChars)))
      .orderBy(desc(codeRuns.startedAt))
      .get();
    return run?.status === "interrupted" ? this.#reopened(toolCallId) : run?.id;
  }

  /** The write the chat waits on that run `runId`'s step held, if any. */
  held(runId: string): string | undefined {
    const held = this.#write.get();
    return held !== undefined && held.step === this.codeRunOf(runId).callId
      ? held.id
      : undefined;
  }

  /**
   * Whether run `runId` held a write for its person, as its record says
   * (`keepHeld`): nothing it does after that runs, as it acts on what
   * hasn't happened yet (agent.ts `codeSection`), whatever became of the
   * write since, and however often a restart took it up again.
   */
  #waits(runId: string): boolean {
    const run = this.#db
      .select({ heldWrite: codeRuns.heldWrite })
      .from(codeRuns)
      .where(eq(codeRuns.id, runId))
      .get();
    return run?.heldWrite === true;
  }

  /**
   * Has the chat wait on the call `id`, which connect held for the chat's
   * person, made by run `runId`: only while that run is open, and while
   * the chat waits on no other, else why not, and the call must not hand
   * its pending reference on. One write waits per chat, so per turn and
   * per run too: another, even one under way as the first came to wait,
   * is refused, so what waits never depends on which call came first;
   * so is one that comes back after the first was decided, as the run
   * held a write all the same (`#waits`). Only the same call again, as pi
   * takes it up after a restart, waits as it did. That the run held it is
   * kept with its record, for good, in the same transaction as the wait
   * (`#waits`).
   */
  keepHeld(
    runId: string,
    id: string,
    sources: readonly string[]
  ): CodeRunAdmission["call"] {
    const lease = this.#leases.get(runId);
    if (lease === undefined || "closed" in lease) {
      return lease?.closed ?? "ended";
    }
    const { turnId, callId } = this.codeRunOf(runId);
    if (turnId === null || callId === null) {
      return "ended";
    }
    const held = { id: z.uuid().parse(id), turnId, step: callId, runId };
    const waits = this.#storage.transactionSync(() => {
      const again = this.#write.get()?.id === held.id;
      if ((this.#waits(runId) && !again) || !this.#write.hold(held)) {
        return false;
      }
      if (!again) {
        this.pinSources(`connection:${id}`, sources);
        this.#db
          .update(codeRuns)
          .set({ heldWrite: true })
          .where(eq(codeRuns.id, runId))
          .run();
      }
      return true;
    });
    if (!waits) {
      return "waits";
    }
    this.heldNow(id);
    return "open";
  }

  /**
   * Whether a run of the chat is open: one whose call connect held may
   * still come to wait (`keepHeld`).
   */
  anyOpen(): boolean {
    return [...this.#leases.values()].some((lease) => !("closed" in lease));
  }

  /**
   * When run `runId` opened, while a revocation since then still ends it:
   * while it is open. Undefined once it closed.
   */
  openedAt(runId: string): number | undefined {
    const lease = this.#leases.get(runId);
    return lease === undefined || "closed" in lease
      ? undefined
      : lease.openedAt;
  }

  /**
   * Whether run `runId` may have a write admitted now, without counting a
   * call: `open` with when it opened, or why not. The check a write makes
   * as it commits, after its call was let in.
   */
  admit(runId: string): CodeRunAdmission {
    const lease = this.#leases.get(runId);
    if (lease === undefined) {
      return { call: "ended" };
    }
    if ("closed" in lease) {
      return { call: lease.closed };
    }
    if (this.#waits(runId)) {
      return { call: "waits" };
    }
    return { call: "open", openedAt: lease.openedAt };
  }

  /**
   * Counts an API call of run `runId` against its lease: `open` while it
   * has calls left, or why not. A call after a run closed is logged once
   * per run.
   */
  call(runId: string): CodeRunCall {
    const lease = this.#leases.get(runId);
    if (lease === undefined) {
      return { call: "ended", first: false };
    }
    if ("closed" in lease) {
      if (lease.reported) {
        return { call: lease.closed, first: false };
      }
      // Code still acting after its run closed: worth seeing in the logs.
      log.warn("agent.run_ended", {
        chatId: this.#chat().chatId,
        runId,
        closed: lease.closed,
      });
      this.#leases.set(runId, { ...lease, reported: true });
      return { call: lease.closed, first: true };
    }
    if (this.#waits(runId)) {
      return { call: "waits", first: false };
    }
    if (lease.calls >= codeLimits.subRequests) {
      // Counted once past the most, so only the first refusal says so.
      this.#leases.set(runId, { ...lease, calls: codeLimits.subRequests + 1 });
      return { call: "spent", first: lease.calls === codeLimits.subRequests };
    }
    this.#leases.set(runId, { ...lease, calls: lease.calls + 1 });
    return { call: "open", first: false, openedAt: lease.openedAt };
  }

  /**
   * Closes run `runId` as it ended (`status`), unless a revocation closed
   * it first: that is how it ended, whatever its code did after. Records
   * it, and returns how it ended. A run closed before keeps the end its
   * record holds, however often it is closed again (as its step is taken
   * up again after a restart): `status` only for a run with no record.
   */
  close(runId: string, status: CodeRunStatus): CodeRunStatus {
    const lease = this.#leases.get(runId);
    const ended: CodeRunStatus =
      lease !== undefined && "closed" in lease && lease.closed === "revoked"
        ? "revoked"
        : status;
    if (lease !== undefined && !("closed" in lease)) {
      this.#closeLease(runId, "ended");
    }
    const closed = this.#db
      .update(codeRuns)
      .set({ status: ended, endedAt: new Date() })
      .where(and(eq(codeRuns.id, runId), eq(codeRuns.status, "running")))
      .returning({ id: codeRuns.id })
      .get();
    const recorded =
      closed === undefined
        ? this.#db
            .select({ status: codeRuns.status })
            .from(codeRuns)
            .where(eq(codeRuns.id, runId))
            .get()?.status
        : undefined;
    return recorded === undefined || recorded === "running" ? ended : recorded;
  }

  /**
   * When run `runId` opened, as its record keeps it (ms): what a
   * revocation since then is read from as it ends, open or not, whatever
   * this object's life. Undefined for a run with no record.
   */
  startedAt(runId: string): number | undefined {
    return this.#db
      .select({ startedAt: codeRuns.startedAt })
      .from(codeRuns)
      .where(eq(codeRuns.id, runId))
      .get()
      ?.startedAt.getTime();
  }

  /**
   * Closes run `runId`, open, because a permission of its agent was
   * revoked after it opened: none of its calls or writes is admitted from
   * then on. `false` when it was closed already.
   */
  revoke(runId: string): boolean {
    if (this.openedAt(runId) === undefined) {
      return false;
    }
    this.#closeLease(runId, "revoked");
    // The call that found the revocation records it: later calls aren't.
    this.#leases.set(runId, { closed: "revoked", reported: true });
    return true;
  }

  /** Records run `runId`, which ended as `ended`, as revoked after all. */
  markRevoked(runId: string, ended: CodeRunStatus): void {
    this.#db
      .update(codeRuns)
      .set({ status: "revoked" })
      .where(and(eq(codeRuns.id, runId), eq(codeRuns.status, ended)))
      .run();
  }

  /**
   * Closes a run's lease, and forgets the oldest closed runs past the
   * cap. Moved to the end, so the map keeps closed runs oldest first.
   */
  #closeLease(runId: string, closed: "ended" | "revoked"): void {
    this.#leases.delete(runId);
    this.#leases.set(runId, { closed, reported: false });
    const ended = [...this.#leases.keys()].filter((run) => {
      const lease = this.#leases.get(run);
      return lease !== undefined && "closed" in lease;
    });
    const [oldest] = ended;
    if (ended.length > endedRunsKept && oldest !== undefined) {
      this.#leases.delete(oldest);
    }
  }

  /** What turn `turnId`'s runs gathered for it, taken: gone from here after. */
  gathered(turnId: string): { calls: ToolCall[] } {
    const gathered = this.#gathered.get(turnId) ?? { calls: [] };
    this.#gathered.delete(turnId);
    return gathered;
  }

  /** What turn `turnId` gathers, made on its first use. */
  #gathering(turnId: string): { calls: ToolCall[] } {
    const gathered = this.#gathered.get(turnId) ?? { calls: [] };
    this.#gathered.set(turnId, gathered);
    return gathered;
  }

  /**
   * Keeps one call of run `runId` as the chat shows it (`ChatToolEvent`),
   * under the code step that made it, from the run's own record, for its
   * turn too. Only for a run this object still knows (open, or closed
   * lately): a run from before a restart keeps nothing. Never refuses the
   * call it describes. The event kept; `undefined` for none.
   */
  recordToolCall(runId: string, call: unknown): ChatToolEvent | undefined {
    const parsed = toolCallSchema.safeParse(call);
    if (!(parsed.success && this.#leases.has(runId))) {
      return undefined;
    }
    return (
      this.#storage.transactionSync(() => {
        const run = this.#db
          .select({ callId: codeRuns.toolCallId, turnId: codeRuns.turnId })
          .from(codeRuns)
          .where(eq(codeRuns.id, runId))
          .get();
        if (run === undefined) {
          return null;
        }
        return this.#keepToolEvent(run.callId, run.turnId, parsed.data) ?? null;
      }) ?? undefined
    );
  }

  /**
   * Keeps `call` under the code step `callId` of turn `turnId`, for that
   * turn too, in the caller's transaction: the event kept.
   */
  #keepToolEvent(
    callId: string,
    turnId: string | null,
    call: ToolCall
  ): ChatToolEvent | undefined {
    if (turnId !== null) {
      this.#gathering(turnId).calls.push(call);
    }
    const row = {
      callId,
      event: JSON.stringify(call),
      createdAt: new Date(),
    };
    const { id } = this.#db
      .insert(toolEvents)
      .values(row)
      .returning({ id: toolEvents.id })
      .get();
    // The chat keeps its latest calls only.
    this.#db
      .delete(toolEvents)
      .where(
        sql`${toolEvents.id} NOT IN (SELECT ${toolEvents.id} FROM ${toolEvents} ORDER BY ${toolEvents.id} DESC LIMIT ${chatToolEventsKept})`
      )
      .run();
    return toolEventOf({ id, ...row });
  }

  /**
   * Keeps what the held call of write `held` answered once its holder
   * carried it out, as a direct call's answer is kept, under a run of its
   * own (`decidedRunOf`), as no run has more than one entry in the chat's
   * context: its source with the chat, for good; and as what that run
   * rests on, all the run that held it read (`held.runId`, closed by then,
   * its reads never pruned), the active sources pinned when the write was
   * held (`held-sources:connection:<id>`), and what the answer read
   * (`answered.read`), so the answer is withheld once anything that could
   * have influenced it is; while `readFrom` reports only what `held.runId`
   * and `answered.read` themselves read. And the call, as the chat shows it,
   * once under its step, however often it is kept. That run, which the
   * answer's note names (chat-agent.ts `runPart`), and what it hands on as
   * read from outside.
   */
  keepHeldAnswer(
    held: PendingWriteRow,
    answered: { connectionId: string; action: string; read: string }
  ): { runId: string; readFrom: OutsideRead[]; event?: ChatToolEvent } {
    const runId = decidedRunOf(held.id);
    return this.#storage.transactionSync(() => {
      this.#keepSources(sourcesSchema.parse([answered.connectionId]));
      this.#db
        .insert(runSources)
        .select(
          this.#db
            .select({
              runId: sql`${runId}`.as("run_id"),
              sourceId: runSources.sourceId,
              withheldAt: sql<null>`NULL`.as("withheld_at"),
            })
            .from(runSources)
            .where(sql`${runSources.runId} = ${held.runId}`)
        )
        .onConflictDoNothing()
        .run();
      const pinned = this.#storage.kv.get<PinnedSources>(
        `held-sources:connection:${held.id}`
      );
      let extra: string[] = [];
      if (pinned !== undefined) {
        if ("sources" in pinned) {
          extra = Array.isArray(pinned.sources) ? pinned.sources : [];
        } else {
          extra = this.heldSources().slice(0, pinned.count);
        }
      }
      if (extra.length > 0) {
        this.#sources = undefined;
        this.#db
          .insert(runSources)
          .select(
            this.#db
              .select({
                runId: sql`${runId}`.as("run_id"),
                sourceId: sql<string>`value`.as("source_id"),
                withheldAt: sql<null>`NULL`.as("withheld_at"),
              })
              .from(sql`json_each(${JSON.stringify(extra)})`)
              .where(sql`true`)
          )
          .onConflictDoNothing()
          .run();
      }
      this.recordRunReads(runId, [answered.read]);
      const shown = this.#db
        .select({ id: toolEvents.id })
        .from(toolEvents)
        .where(
          and(
            eq(toolEvents.callId, held.step),
            sql`json_extract(${toolEvents.event}, '$.summary.held') = ${held.id}`
          )
        )
        .get();
      // Its turn is over: nothing gathers it for that turn.
      const event =
        shown === undefined
          ? this.#keepToolEvent(held.step, null, {
              method: "connections.call",
              target: null,
              summary: {
                connectionId: answered.connectionId,
                action: answered.action,
                held: held.id,
              },
              outcome: "ok",
              reason: null,
            })
          : undefined;
      const answerOutside = outsideReadOf(answered.read);
      const stepReads = this.#readsOf(held.runId);
      const stepHasAnswer =
        answerOutside !== undefined &&
        stepReads.some(
          (each) => JSON.stringify(each) === JSON.stringify(answerOutside)
        );
      return {
        runId,
        readFrom: [
          ...stepReads,
          ...(answerOutside !== undefined && !stepHasAnswer
            ? [answerOutside]
            : []),
          ...this.#toldOf(held.runId),
        ],
        ...(event === undefined ? {} : { event }),
      };
    });
  }

  /** The calls of the chat's code it keeps, oldest first. */
  toolEvents(): ChatToolEvent[] {
    return this.#db
      .select()
      .from(toolEvents)
      .orderBy(asc(toolEvents.id))
      .all()
      .flatMap((row) => {
        const event = toolEventOf(row);
        return event === undefined ? [] : [event];
      });
  }

  /**
   * The turn and code step (its tool call's ID) of run `runId`, from the
   * run's own record: what a draft's checkpoint names, never what the
   * run's code says. Nulls for a run that isn't there.
   */
  codeRunOf(runId: string): { turnId: string | null; callId: string | null } {
    const run = this.#db
      .select({ callId: codeRuns.toolCallId, turnId: codeRuns.turnId })
      .from(codeRuns)
      .where(eq(codeRuns.id, runId))
      .get();
    return { turnId: run?.turnId ?? null, callId: run?.callId ?? null };
  }

  /**
   * Keeps what an API call of run `runId` read from (`ids`), before the
   * call hands it over: each source once with the chat, for good, which
   * every later model request carries, and with the run what its result
   * rests on (`runReads`, `ids` when not given). Synchronous: the caller
   * admits the run first, with no await between.
   */
  recordSources(
    runId: string,
    ids: readonly string[],
    runReads?: readonly string[]
  ): void {
    const kept = sourcesSchema.parse(ids);
    const reads =
      runReads === undefined ? kept : runReadsSchema.parse(runReads);
    this.#storage.transactionSync(() => {
      this.#keepSources(kept);
      this.recordRunReads(runId, reads);
    });
  }

  /**
   * Keeps `ids` with run `runId` alone, each once: what its result rests
   * on (an App's answer or files, what it read of the Brain), never the
   * chat's provenance. A read pins dependencies for access checks. It
   * says nothing about which memories the person used.
   */
  recordRunReads(runId: string, ids: readonly string[]): void {
    const reads = runReadsSchema.parse(ids);
    if (reads.length === 0) {
      return;
    }
    this.#sources = undefined;
    this.#db
      .insert(runSources)
      .select(
        this.#db
          .select({
            runId: sql`${runId}`.as("run_id"),
            sourceId: sql<string>`value`.as("source_id"),
            withheldAt: sql<null>`NULL`.as("withheld_at"),
          })
          .from(sql`json_each(${JSON.stringify(reads)})`)
          .where(sql`true`)
      )
      .onConflictDoNothing()
      .run();
    if (reads.some((source) => outsideReadOf(source) !== undefined)) {
      this.#markOutside();
    }
  }

  /**
   * Whether a run of the chat ever handed over what it read from outside:
   * anything a run's result names in its `readFrom` (a connection's
   * answer, or its words an App's answer or the Brain carried), as it was
   * recorded (`recordRunReads`, `noteOutsideText`). For good.
   */
  readOutside(): boolean {
    return this.#storage.kv.get(outsideReadKey) === true;
  }

  readAttachment(): boolean {
    return this.#storage.kv.get(attachmentReadKey) === true;
  }

  /**
   * Whether the chat ever read what someone other than its person may have
   * written: anything from outside (`readOutside`), a file attached to it,
   * or an upload the Brain keeps (`untrustedBrainText`). Such text can
   * carry instructions the person never gave, so what its agent then
   * searches the web for or writes for others waits for them
   * (agent-web.ts, private-reads.ts). For good.
   */
  readUntrusted(): boolean {
    return (
      this.readOutside() ||
      this.readAttachment() ||
      this.heldSources().some(untrustedBrainText)
    );
  }

  noteAttachmentRead(): void {
    if (!this.readAttachment()) {
      this.#storage.kv.put(attachmentReadKey, true);
    }
  }

  /**
   * What the chat's words rest on: what the model reads now (`activeSources`),
   * or `everything` it ever read, for words it may have written before some of
   * that was withheld.
   */
  restsOn(of?: "everything"): Omit<Rests, "private"> {
    const withheld =
      of === "everything" ? new Set<string>() : this.contextWithheld();
    const told = new Map<string, OutsideTextNote>();
    for (const { id, outsideText } of this.#db
      .select({ id: codeRuns.id, outsideText: codeRuns.outsideText })
      .from(codeRuns)
      .where(isNotNull(codeRuns.outsideText))
      .all()) {
      for (const note of withheld.has(id) ? [] : (outsideText ?? [])) {
        told.set(`${note.connectionId}/${note.told}`, note);
      }
    }
    return {
      sources: this.sources(),
      reads:
        of === "everything" ? [...this.heldSources()] : this.activeSources(),
      told: [...told.values()],
      outside: this.readOutside(),
      attachment: this.readAttachment(),
    };
  }

  /**
   * Keeps with run `runId`, which hands over another chat's words, what
   * those rest on (`rests`), as if this chat had read it all itself. The
   * caller admits the run first, with no await between.
   */
  takeOver(runId: string, rests: Omit<Rests, "private">): void {
    this.#storage.transactionSync(() => {
      this.#keepSources(rests.sources);
      for (let at = 0; at < rests.reads.length; at += auditProvenanceMaxItems) {
        this.recordRunReads(
          runId,
          rests.reads.slice(at, at + auditProvenanceMaxItems)
        );
      }
      this.noteOutsideText(runId, rests.told);
      if (rests.outside) {
        this.#markOutside();
      }
      if (rests.attachment) {
        this.noteAttachmentRead();
      }
    });
  }

  #markOutside(): void {
    if (!this.readOutside()) {
      this.#storage.kv.put(outsideReadKey, true);
      this.#outsideChanged();
    }
  }

  /**
   * Keeps `kept` with the chat, each once, for good: one statement
   * whatever their number, the list bound as one JSON value, as the
   * object's SQLite takes at most 100 bound values a statement.
   */
  #keepSources(kept: readonly string[]): void {
    if (kept.length === 0) {
      return;
    }
    // The WHERE keeps SQLite from reading ON CONFLICT as a join.
    this.#db
      .insert(chatSources)
      .select(
        this.#db
          .select({
            sourceId: sql<string>`value`.as("source_id"),
            createdAt: sql`${Date.now()}`.as("created_at"),
          })
          .from(sql`json_each(${JSON.stringify(kept)})`)
          .where(sql`true`)
      )
      .onConflictDoNothing()
      .run();
  }

  /** Everything the chat has read from, as `recordSources` kept it. */
  sources(): string[] {
    return this.#db
      .select({ sourceId: chatSources.sourceId })
      .from(chatSources)
      .orderBy(asc(chatSources.sourceId))
      .all()
      .map(({ sourceId }) => sourceId);
  }

  /** Only the immutable names, never their readability. Every insert
   * goes through recordRunReads, including the answer to a held call. */
  #sources: string[] | undefined;

  /** Each source in first-read order, including withheld runs. */
  heldSources(): string[] {
    this.#sources ??= this.#db
      .select({ sourceId: runSources.sourceId })
      .from(runSources)
      .groupBy(runSources.sourceId)
      .orderBy(sql`min(rowid)`)
      .all()
      .map(({ sourceId }) => sourceId);
    return this.#sources;
  }

  /**
   * Records runs whose results (and subsequent copies) have been committed as
   * withheld in pi's context (`WithheldDoc`). Permanent, matching `WithheldDoc`.
   */
  markContextWithheld(runs: readonly string[]): void {
    if (runs.length === 0) {
      return;
    }
    const existing = this.contextWithheld();
    const merged = new Set([...existing, ...runs]);
    if (merged.size !== existing.size) {
      this.#storage.kv.put(contextWithheldKey, [...merged]);
    }
  }

  /** Runs committed as withheld in pi's context (`markContextWithheld`). */
  contextWithheld(): Set<string> {
    const kept = this.#storage.kv.get<string[]>(contextWithheldKey);
    return new Set(Array.isArray(kept) ? kept : []);
  }

  /**
   * Sources from runs not committed as withheld in pi's context, in first-read
   * order. Used when creating new hold boundaries so already-withheld runs
   * never deadlock future writes, while concurrent readability checks
   * (`markWithheld`) cannot drop sources before `withhold()` commits.
   */
  activeSources(): string[] {
    const withheld = this.contextWithheld();
    const rows = this.#db
      .select({ runId: runSources.runId, sourceId: runSources.sourceId })
      .from(runSources)
      .orderBy(sql`rowid`)
      .all();
    const seen = new Set<string>();
    const active: string[] = [];
    for (const { runId, sourceId } of rows) {
      if (withheld.has(runId) || seen.has(sourceId)) {
        continue;
      }
      seen.add(sourceId);
      active.push(sourceId);
    }
    return active;
  }

  /** Repeating a request cannot replace its original evidence. */
  pinSources(hold: string, sources: readonly string[]): void {
    const key = `held-sources:${hold}`;
    if (this.#storage.kv.get(key) === undefined) {
      this.#storage.kv.put(key, { sources: [...sources] });
    }
  }

  async sourcesFor(hold: string): Promise<string[] | null> {
    const kept = this.#storage.kv.get<PinnedSources>(`held-sources:${hold}`);
    if (kept === undefined) {
      return null;
    }
    if ("sources" in kept) {
      return Array.isArray(kept.sources) ? kept.sources : null;
    }
    const prefix = this.heldSources().slice(0, kept.count);
    const current = await boundaryOf(prefix);
    if (current.count === kept.count && current.digest === kept.digest) {
      return prefix;
    }
    return null;
  }

  /** Every source of every run of the chat, as kept. */
  runSourceRows(): (typeof runSources.$inferSelect)[] {
    return this.#db.select().from(runSources).all();
  }

  /**
   * Keeps what a connection read of run `runId` returned (`values`, its
   * text values), that the chat's later writes are traced to, up to
   * {@link traceCharsMax}, newest first, and, when it read `mail`, that
   * its turn did (`heldNow`). The caller admits the run first.
   */
  keepRead(runId: string, values: readonly string[], mail: boolean): void {
    const turnId = mail
      ? this.#db
          .select({ turnId: codeRuns.turnId })
          .from(codeRuns)
          .where(eq(codeRuns.id, runId))
          .get()?.turnId
      : undefined;
    if (turnId !== undefined && turnId !== null) {
      this.#storage.kv.put(mailReadKey, turnId);
    }
    const trace: string[] = [];
    let chars = 0;
    for (const value of new Set([...values, ...this.trace()])) {
      if (chars + value.length > traceCharsMax) {
        continue;
      }
      chars += value.length;
      trace.push(value);
    }
    this.#storage.kv.put(traceKey, trace);
  }

  /**
   * The turn of the chat's latest code run, by its ID, and when its first
   * run kept began (ms): the turn whose held writes a card shows, as only
   * code holds a write.
   */
  latestTurn(): { turnId: string; since: number } | undefined {
    const latest = this.#db
      .select({ turnId: codeRuns.turnId })
      .from(codeRuns)
      .orderBy(desc(codeRuns.startedAt))
      .limit(1)
      .get()?.turnId;
    if (latest === undefined || latest === null) {
      return undefined;
    }
    const first = this.#db
      .select({ startedAt: codeRuns.startedAt })
      .from(codeRuns)
      .where(eq(codeRuns.turnId, latest))
      .orderBy(asc(codeRuns.startedAt))
      .limit(1)
      .get();
    return { turnId: latest, since: first?.startedAt.getTime() ?? 0 };
  }

  /**
   * Keeps that the write `id`, held now in the chat's latest turn, was
   * held after that turn read mail through a connection (`keepRead`), if
   * it was (`mailed`).
   */
  heldNow(id: string): void {
    const turn = this.latestTurn();
    const mailed = this.mailed();
    if (
      turn !== undefined &&
      this.#storage.kv.get(mailReadKey) === turn.turnId &&
      !mailed.includes(id)
    ) {
      this.#storage.kv.put(mailedKey, [...mailed, id]);
    }
  }

  /** The writes held after their turn read mail (`heldNow`), by their IDs. */
  mailed(): string[] {
    return mailedSchema.safeParse(this.#storage.kv.get(mailedKey)).data ?? [];
  }

  /** Forgets of `mailed` the writes `decided`. */
  forgetMailed(decided: readonly string[]): void {
    const mailed = this.mailed();
    const still = mailed.filter((id) => !decided.includes(id));
    if (still.length !== mailed.length) {
      this.#storage.kv.put(mailedKey, still);
    }
  }

  /** What the chat read that its writes are traced to (`keepRead`). */
  trace(): string[] {
    const kept = traceSchema.safeParse(this.#storage.kv.get(traceKey));
    return kept.success ? kept.data : [];
  }

  /**
   * Drops all the chat keeps of what it read (`keepRead`): an erasure took
   * something it may hold, and nothing in it names the run it came from.
   * Holding less only refuses more of its writes until it reads again.
   */
  dropTrace(): void {
    this.#storage.kv.delete(traceKey);
  }

  /**
   * Notes with run `runId` the connections whose own words an API call of
   * it hands over without calling them (`told`): what the run's result is
   * marked with as text from outside (`readFrom`). `false` for a run
   * whose record is gone (pruned), which can't be marked. The caller
   * admits the run first, with no await between.
   */
  noteOutsideText(runId: string, told: readonly OutsideTextNote[]): boolean {
    const row = this.#db
      .select({ outsideText: codeRuns.outsideText })
      .from(codeRuns)
      .where(eq(codeRuns.id, runId))
      .get();
    if (row === undefined) {
      return false;
    }
    if (told.length > 0) {
      this.#markOutside();
    }
    const noted = row.outsideText ?? [];
    const keys = new Set(
      noted.map(({ connectionId, told: what }) => `${connectionId}/${what}`)
    );
    const added = told.filter(
      ({ connectionId, told: what }) => !keys.has(`${connectionId}/${what}`)
    );
    if (added.length > 0) {
      this.#db
        .update(codeRuns)
        .set({ outsideText: [...noted, ...added] })
        .where(eq(codeRuns.id, runId))
        .run();
    }
    return true;
  }

  /**
   * What closed run `runId` hands on as read from outside: every read its
   * calls recorded before handing it to the run, and the connections
   * whose own words it was told.
   */
  readFrom(runId: string): OutsideRead[] {
    return [...this.#readsOf(runId), ...this.#toldOf(runId)];
  }

  /** What run `runId` recorded as read from outside (`recordRunReads`). */
  #readsOf(runId: string): OutsideRead[] {
    return this.#db
      .select({ sourceId: runSources.sourceId })
      .from(runSources)
      .where(eq(runSources.runId, runId))
      .orderBy(runSources.sourceId)
      .all()
      .flatMap(({ sourceId }) => outsideReadOf(sourceId) ?? []);
  }

  /** The connections whose own words run `runId` was told (`noteOutsideText`). */
  #toldOf(runId: string): OutsideTextNote[] {
    return (
      this.#db
        .select({ outsideText: codeRuns.outsideText })
        .from(codeRuns)
        .where(eq(codeRuns.id, runId))
        .get()?.outsideText ?? []
    );
  }

  /**
   * Marks the run sources as a check of them found them: those it read as
   * withheld (`back`) and readable now unmarked, as they were, so one a
   * check alongside withheld since stays so; those `unreadable` newly
   * withheld, recorded through `record` with how many runs that newly
   * withholds (one an earlier event withheld is counted by it) and which
   * sources. Synchronous, in one transaction. Whether any was newly
   * withheld.
   */
  markWithheld(
    back: readonly { runId: string; sourceId: string; withheldAt: Date }[],
    unreadable: readonly string[],
    record: (runs: number, sources: string[]) => void
  ): boolean {
    return this.#storage.transactionSync(() => {
      // Runs an earlier event withheld, as they were before this check
      // unmarks any: counted by it, not again.
      const counted = new Set(
        this.#db
          .selectDistinct({ runId: runSources.runId })
          .from(runSources)
          .where(isNotNull(runSources.withheldAt))
          .all()
          .map(({ runId }) => runId)
      );
      for (const { runId, sourceId, withheldAt } of back) {
        this.#db
          .update(runSources)
          .set({ withheldAt: null })
          .where(
            and(
              eq(runSources.runId, runId),
              eq(runSources.sourceId, sourceId),
              eq(runSources.withheldAt, withheldAt)
            )
          )
          .run();
      }
      const fresh = this.#db
        .update(runSources)
        .set({ withheldAt: new Date() })
        .where(
          and(
            isNull(runSources.withheldAt),
            inList(runSources.sourceId, unreadable)
          )
        )
        .returning({ runId: runSources.runId, sourceId: runSources.sourceId })
        .all();
      if (fresh.length === 0) {
        return false;
      }
      const runs = new Set(
        fresh.flatMap(({ runId }) => (counted.has(runId) ? [] : [runId]))
      );
      record(
        runs.size,
        fresh.map(({ sourceId }) => sourceId)
      );
      return true;
    });
  }
}
