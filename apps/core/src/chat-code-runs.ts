import { auditProvenanceMaxItems } from "@grasp-os/shared/audit";
import { chatToolEventsKept } from "@grasp-os/shared/chat";
import type { ChatOutput, ChatToolEvent } from "@grasp-os/shared/chat";
import { identifierSchema } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { redact } from "@grasp-os/shared/redact";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import type { CodeRunAdmission, CodeRunCall } from "./agent-scope.ts";
import { toolCallSchema, toolEventOf } from "./chat-tool-events.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { codeLimits, cutMarker, cutToBytes, utf8Bytes } from "./code-mode.ts";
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
import { brainMemoryOf, brainMemoryPrefix } from "./history-access.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import { outsideReadOf } from "./ungranted-reads.ts";

// A chat's code runs, kept in the chat's own object (chat-session.ts):
// each run's lease, which its stubs answer to and its writes are admitted
// by, only while it is open and has calls left (in memory, so a restart
// ends every run, its record saying `interrupted`); its record, as
// evidence of what ran and how it ended; the calls it made, as the chat
// shows them; the step's output as it is logged, shown only once a read of
// revocations begun after it arrived finds none; and what the chat and
// each run read from, which the chat's provenance and its withheld runs
// rest on (chat-session.ts `#withheldRuns`).

/**
 * Most ended runs an object remembers, code runs and tool calls alike
 * (agent-tools.ts), to refuse and log a call from one: a few turns' worth.
 * A turn opens at most 430: 30 code runs, and 20 tool calls in each of
 * its 20 responses.
 */
export const endedRunsKept = 3000;

/**
 * Most code run records a chat keeps, newest first: a long chat's run
 * history, bounded.
 */
export const codeRunRecordsKept = 1000;

/**
 * A code run as the object keeps its lease: open, with the API calls it
 * has made and when it opened (a revocation after that ends it), or
 * closed, by its end or a revocation, and whether a call after that was
 * logged yet.
 */
export type CodeRunLease =
  | { calls: number; openedAt: number }
  | { closed: "ended" | "revoked"; reported: boolean };

/** What a code run's record keeps of its module, as it opens. */
export interface CodeRunOpening {
  toolCallId: string;
  sourceHash: string;
  sourceChars: number;
  /**
   * The run whose step this one carries on (the calls a step held, run
   * once decided): it rests on what that one read, whose sources it
   * starts with.
   */
  continues?: string;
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

/** A memory a recall as the person handed over, by its store and id. */
export interface MemoryUsed {
  store: "own" | "shared";
  memory: string;
}

/**
 * The memory `source` pins as one a recall as the person handed over
 * (history-access.ts `brainMemoryOf`, under `brainMemoryPrefix`): what
 * counts as their use of it (`memory_uses`). A recall as the company pins
 * under another prefix, and counts as nobody's use.
 */
export const memoryUseOf = (source: string): MemoryUsed | undefined =>
  brainMemoryOf(source, brainMemoryPrefix);

/**
 * Lines a chat's code step has logged, as core keeps them for its
 * watchers: every line received (counted, and bounded, by core itself),
 * how many of them are shown, and the text shown, redacted over all of it
 * and cut at the output budget. A line is shown only once a read of
 * revocations that began after it arrived found none, so nothing logged
 * after a revocation is ever shown. Kept until the step's result is stored.
 */
export interface RunOutput {
  runId: string;
  callId: string;
  agentId: string;
  lines: string[];
  rawBytes: number;
  shown: number;
  text: string;
  /** When the last read of revocations began; 0 before the first. */
  checkedAt: number;
  checking: boolean;
  /** The read of revocations under way, to join (`checkNow`). */
  check: Promise<void> | undefined;
  /** The run is closing: a read now only looks for revocations. */
  closing: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The run ended: no more lines, what is shown stays until its result. */
  ended: boolean;
  /**
   * How many lines there were once core cut what the run sent (a line cut
   * to the bytes left, or lines past the most it takes); `undefined` while
   * nothing was cut. What is shown up to there ends with the cut marker.
   */
  cutAt: number | undefined;
}

/** Most raw bytes of lines core takes from one run, whatever it sends. */
export const maxRawOutputBytes = 2 * codeLimits.outputBytes;

/** The least time between two reads of revocations for one run's output. */
export const outputCheckMs = 1000;

/**
 * Lines as a watcher sees them: redacted as a whole, and cut at the budget
 * or where core cut what the run sent (`cut`), with the marker saying so.
 */
export const shownText = (lines: readonly string[], cut: boolean): string => {
  const text = redact(lines.join("\n"));
  const room = codeLimits.outputBytes - codeLimits.diagnosticBytes;
  if (!cut && utf8Bytes(text) <= room) {
    return text;
  }
  return `${cutToBytes(text, room - utf8Bytes(cutMarker))}${cutMarker}`;
};

/**
 * Takes `line` into `output`, as a run logged it: counted and bounded
 * here, whatever the isolate claims. A line past the bytes left keeps
 * what fits, never half a character, and nothing after it is taken; past
 * the most lines a run may log, nothing more is. `false` once cut.
 */
export const takeLine = (output: RunOutput, line: string): boolean => {
  if (output.cutAt !== undefined) {
    return false;
  }
  if (output.lines.length >= codeLimits.logLines) {
    output.cutAt = output.lines.length;
    return true;
  }
  const left = maxRawOutputBytes - output.rawBytes;
  const bytes = utf8Bytes(line);
  const kept = bytes <= left ? line : cutToBytes(line, left);
  output.lines.push(kept);
  output.rawBytes += bytes <= left ? bytes : utf8Bytes(kept);
  if (bytes > left) {
    output.cutAt = output.lines.length;
  }
  return true;
};

/** A new output of run `runId` for code step `callId` of agent `agentId`. */
export const newOutput = (
  runId: string,
  callId: string,
  agentId: string
): RunOutput => ({
  runId,
  callId,
  agentId,
  lines: [],
  rawBytes: 0,
  shown: 0,
  text: "",
  checkedAt: 0,
  checking: false,
  check: undefined,
  closing: false,
  timer: undefined,
  ended: false,
  cutAt: undefined,
});

/**
 * The running step's output as watchers see it, without its bookkeeping:
 * none while nothing of it shows yet (a step that logged nothing, or a
 * line held for its revocation read), so a page draws no empty output.
 */
export const outputOf = (
  output: { callId: string; text: string } | undefined
): ChatOutput | null =>
  output === undefined || output.text === ""
    ? null
    : { callId: output.callId, text: output.text };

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
 * Where the chat keeps the calls its latest code run had held for its
 * person, by the run: kept as each is held (`keepHeld`), for the run's
 * step to wait on once its code ends (`held`). A chat runs one step at a
 * time, so its latest run's alone.
 */
const heldRunKey = "held-run";

const heldRunSchema = z.object({
  runId: z.string(),
  ids: z.array(z.uuid()),
});

/** The code runs of the chat whose object holds `db`. */
export class ChatCodeRuns {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #storage: DurableObjectStorage;

  /** The chat whose object it is, as the object's name gives it. */
  readonly #chat: () => ChatRef;

  /**
   * Leases by run ID (`CodeRunLease`). Closed runs are kept, oldest first,
   * only up to {@link endedRunsKept}: a run forgotten answers as ended,
   * unlogged.
   */
  readonly #leases = new Map<string, CodeRunLease>();

  /** What the code step running now has logged, for one run; none once it closes. */
  output: RunOutput | undefined;

  /**
   * What each turn's runs gathered for it, by turn, while it runs: the
   * calls its code made, as the chat shows them. Taken by the turn as it
   * ends (`gathered`).
   */
  readonly #gathered = new Map<string, { calls: ToolCall[] }>();

  constructor(
    db: DrizzleSqliteDODatabase,
    storage: DurableObjectStorage,
    chat: () => ChatRef
  ) {
    this.#db = db;
    this.#storage = storage;
    this.#chat = chat;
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
    { continues, ...opening }: CodeRunOpening,
    runtime: ReturnType<typeof codeRuntime>
  ): string {
    const id = crypto.randomUUID();
    this.#storage.transactionSync(() => {
      // A run that carries on another's step rests on what that one read.
      const carried =
        continues === undefined
          ? undefined
          : this.#db
              .select({ outsideText: codeRuns.outsideText })
              .from(codeRuns)
              .where(eq(codeRuns.id, continues))
              .get();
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
          ...(carried?.outsideText === undefined
            ? {}
            : { outsideText: carried.outsideText }),
        })
        .run();
      if (continues !== undefined) {
        this.#db
          .insert(runSources)
          .select(
            sql`SELECT ${id}, ${runSources.sourceId}, ${runSources.withheldAt} FROM ${runSources} WHERE ${runSources.runId} = ${continues}`
          )
          .onConflictDoNothing()
          .run();
      }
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

  /** The calls run `runId` had held for its person, as held (`keepHeld`). */
  held(runId: string): string[] {
    const kept = heldRunSchema.safeParse(this.#storage.kv.get(heldRunKey));
    return kept.success && kept.data.runId === runId ? kept.data.ids : [];
  }

  /**
   * Keeps the call `id`, which connect held for the chat's person, with
   * run `runId` that made it, for the run's step to wait on: only while
   * that run is open, else why not, and the call must not hand its
   * pending reference on.
   */
  keepHeld(runId: string, id: string): CodeRunAdmission["call"] {
    const { call } = this.admit(runId);
    if (call !== "open") {
      return call;
    }
    const ids = this.held(runId);
    if (!ids.includes(id)) {
      this.#storage.kv.put(heldRunKey, {
        runId,
        ids: [...ids, z.uuid().parse(id)],
      });
    }
    this.heldNow(id);
    return call;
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
   * it, and returns how it ended. No more of its output is taken or
   * shown; what is shown stays until its result is stored.
   */
  close(runId: string, status: CodeRunStatus): CodeRunStatus {
    const lease = this.#leases.get(runId);
    const ended: CodeRunStatus =
      lease !== undefined && "closed" in lease && lease.closed === "revoked"
        ? "revoked"
        : status;
    if (lease === undefined || !("closed" in lease)) {
      this.#closeLease(runId, "ended");
    }
    const { output } = this;
    if (output?.runId === runId) {
      output.ended = true;
      clearTimeout(output.timer);
      output.timer = undefined;
    }
    this.#db
      .update(codeRuns)
      .set({ status: ended, endedAt: new Date() })
      .where(and(eq(codeRuns.id, runId), eq(codeRuns.status, "running")))
      .run();
    return ended;
  }

  /**
   * Closes open run `runId` because a permission of its agent was revoked
   * after it opened: none of its calls or writes is admitted from then
   * on, and what it logged goes unshown. `false` when it was closed
   * already.
   */
  revoke(runId: string): boolean {
    const lease = this.#leases.get(runId);
    if (lease === undefined || "closed" in lease) {
      return false;
    }
    this.#closeLease(runId, "revoked");
    // The call that found the revocation records it: later calls aren't.
    this.#leases.set(runId, { closed: "revoked", reported: true });
    this.dropOutput(runId);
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

  /** Drops run `runId`'s output, shown or not. `true` when there was one. */
  dropOutput(runId: string): boolean {
    const { output } = this;
    if (output?.runId !== runId) {
      return false;
    }
    clearTimeout(output.timer);
    this.output = undefined;
    return true;
  }

  /**
   * How many leases the object holds (open, and closed ones it remembers
   * to refuse and log a late call), and outputs. What the runtime holds
   * for them (isolates, RPC sessions) isn't here: workerd offers no signal
   * of it to read.
   */
  retention(): { open: number; closed: number; outputs: number } {
    let open = 0;
    for (const lease of this.#leases.values()) {
      if (!("closed" in lease)) {
        open += 1;
      }
    }
    return {
      open,
      closed: this.#leases.size - open,
      outputs: this.output === undefined ? 0 : 1,
    };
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
        if (run.turnId !== null) {
          this.#gathering(run.turnId).calls.push(parsed.data);
        }
        const row = {
          callId: run.callId,
          event: JSON.stringify(parsed.data),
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
        return toolEventOf({ id, ...row }) ?? null;
      }) ?? undefined
    );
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
  ): MemoryUsed[] {
    const kept = sourcesSchema.parse(ids);
    const reads =
      runReads === undefined ? kept : runReadsSchema.parse(runReads);
    return this.#storage.transactionSync(() => {
      this.#keepSources(kept);
      return this.recordRunReads(runId, reads);
    });
  }

  /**
   * Keeps `ids` with run `runId` alone, each once: what its result rests
   * on (an App's answer or files, the Knowledge catalog), never the
   * chat's provenance. The memories a recall as its person handed over
   * among them (`memoryUseOf`), for the caller to tell their Workspace.
   */
  recordRunReads(runId: string, ids: readonly string[]): MemoryUsed[] {
    const reads = runReadsSchema.parse(ids);
    if (reads.length === 0) {
      return [];
    }
    this.#db
      .insert(runSources)
      .select(
        sql`SELECT ${runId}, value, NULL FROM json_each(${JSON.stringify(reads)}) WHERE true`
      )
      .onConflictDoNothing()
      .run();
    return reads.flatMap((source) => memoryUseOf(source) ?? []);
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
        sql`SELECT value, ${Date.now()} FROM json_each(${JSON.stringify(kept)}) WHERE true`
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

  /** Each source any run of the chat read, once, withheld or not. */
  heldSources(): string[] {
    return this.#db
      .selectDistinct({ sourceId: runSources.sourceId })
      .from(runSources)
      .all()
      .map(({ sourceId }) => sourceId);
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
    const read = this.#db
      .select({ sourceId: runSources.sourceId })
      .from(runSources)
      .where(eq(runSources.runId, runId))
      .orderBy(runSources.sourceId)
      .all()
      .flatMap(({ sourceId }) => outsideReadOf(sourceId) ?? []);
    const told =
      this.#db
        .select({ outsideText: codeRuns.outsideText })
        .from(codeRuns)
        .where(eq(codeRuns.id, runId))
        .get()?.outsideText ?? [];
    return [...read, ...told];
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
