import type { PermissionId } from "@grasp-os/shared/ids";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { activeMember } from "../auth/membership-sql.ts";
import {
  runBrainMemories,
  runBrainVersions,
  runChatSources,
  runStateWriters,
  triggerResources,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { value } from "../db/insert-where.ts";
import { unended } from "./runs.ts";

// What a workflow run recalled stays pinned to the run (GRA-299, kept on
// the new Brain by GRA-1731): every version its recalls handed it, and
// every skill version it selected or read (GRA-1830), is kept with the
// run, by its source and number, only ever added to, with the permission
// to read the Brain it came through. Before the run lets
// anything leave it (a model call, a connection call, an App function
// call, a decision opened for people, its output), the host checks the
// run may still read them all (resource-reads.ts): each permission still
// the run's, and each version still one the whole company may read, as
// its recalls read them (brain/code-recall.ts). A run that
// lost read of something it recalled is refused from then on: its
// journaled steps still hold that text, so no later recall can lift the
// refusal. Recovery is a new run.
//
// A version never changes, and an erased source's key is never added
// again, so a pin means the same text for as long as it is kept; an
// erased one is no longer readable, and refuses the run as a revoked one
// does.
//
// What its entity reads handed it rests on memories too, and a person's
// erasure takes memories (their card, their word: GRA-1985), while the
// documents they were drawn from stay. So every memory an entity read
// rests on (the Brain's `restsOnMemories`) is kept with the run as well,
// by id (`runBrainMemories`), and checked the same way: still one the
// company may read and its writer hasn't retired, as a chat's history
// checks it. No bound of its own: the check pages through them, 500 a
// Brain call.

/**
 * Most versions one run keeps (one per version and permission). A recall's
 * pack keeps one per passage it hands on; a page of entities up to about
 * 300, and a card about 200, when every memory has a source of its own. So a run that loops over
 * entities' cards reaches it in a handful of calls. Past it, a run is
 * refused what would add more (`brain.budget_exceeded`) rather than kept
 * growing, so each check before something leaves the run stays bounded.
 */
export const runEvidenceMaxRows = 1000;

/**
 * Erasure replaces a person's pins on each run and pending event with
 * one anonymous pin (organization/erasure/person-erasure.ts). Without it the run or event
 * would appear to have read nothing. An erased pin refuses the event,
 * the run that took it and runs that started from its kept state.
 * No real pin names an empty source. Retention releases this pin with
 * the evidence it replaced.
 */
export const erasedChatPin = {
  sourceId: "",
  workspaceId: "",
  chatId: "",
  agentId: "",
  personId: "",
} as const;

type PinScope = Omit<typeof runChatSources.$inferSelect, "runId" | "sourceId">;

export interface ChatPins {
  readonly scope: PinScope;
  readonly sources: readonly string[];
}

export interface EventEvidence {
  readonly pins: ChatPins | undefined;
  readonly allowed: SQL;
}

/** `pins` copied onto run `runId`, once it is `admitted`. */
export const pinsAdmitted = (
  db: DrizzleD1Database,
  runId: string,
  pins: {
    readonly scope: Record<keyof PinScope, string>;
    readonly sources: readonly string[];
  },
  admitted: SQL
) => {
  const { workspaceId, chatId, agentId, personId } = pins.scope;
  return db
    .insert(runChatSources)
    .select(
      db
        .select({
          runId: value(runId, "run_id"),
          sourceId: sql<string>`value`.as("source_id"),
          workspaceId: value(workspaceId, "workspace_id"),
          chatId: value(chatId, "chat_id"),
          agentId: value(agentId, "agent_id"),
          personId: value(personId, "person_id"),
        })
        .from(sql`json_each(${JSON.stringify(pins.sources)})`)
        .where(admitted)
    )
    .onConflictDoNothing();
};

/** A run can take the same source from two chats with different grants.
 * The primary key is (run, source), so scope event keys to their chat.
 * Start pins keep their source verbatim. */
export const eventPinPrefix = ({
  workspaceId,
  chatId,
  agentId,
  personId,
}: PinScope): string =>
  `event:${JSON.stringify([workspaceId, chatId, agentId, personId])}:`;

/**
 * A delivery can die on either side of the inbox write. Keep its snapshot
 * in the same erasable table under a separate key for the inbox's lifetime.
 * A refused or unmatched event then affects no run or stored state. Erasure
 * replaces just that snapshot with the same tombstone as a run's pins.
 */
export const eventEvidencePrefix = (runId: string): string => `inbox:${runId}:`;

const emptySnapshot = "no-reads";

/** Freeze even an empty chat on the first attempt. Concurrent dispatches
 * must never add a later read to the same event. */
export const stageEventPins = async (
  env: Env,
  runId: string,
  eventId: string,
  { pins, allowed }: EventEvidence
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const key = eventEvidencePrefix(runId) + eventId;
  const [, [kept]] = await db.batch([
    pinsAdmitted(
      db,
      key,
      pins ?? { scope: erasedChatPin, sources: [emptySnapshot] },
      sql`(${allowed}) AND NOT EXISTS (SELECT 1 FROM run_chat_sources WHERE run_id = ${key})`
    ),
    db
      .select({ source: runChatSources.sourceId })
      .from(runChatSources)
      .where(and(eq(runChatSources.runId, key), allowed))
      .limit(1),
  ]);
  return kept !== undefined && kept.source !== erasedChatPin.sourceId;
};

/** Before a wait hands an event to code, keep all its dependencies in
 * one statement. A replay uses the same keys. An erasure while the event
 * was waiting must never recreate that person's pins. */
export const recordEventPins = async (
  env: Env,
  runId: string,
  eventId: string
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const snapshot = await db
    .select()
    .from(runChatSources)
    .where(eq(runChatSources.runId, eventEvidencePrefix(runId) + eventId));
  const [first] = snapshot;
  if (
    first === undefined ||
    (first.personId === "" && first.sourceId === emptySnapshot)
  ) {
    return false;
  }
  if (first.sourceId === erasedChatPin.sourceId) {
    throw workflowResourceErrors.create("brain.revoked");
  }
  const reads = snapshot.map(({ sourceId }) => sourceId);
  // A start's unprefixed keys are immutable. Reuse them for the same
  // chat so a later event doesn't count the same read twice. The batch
  // below still checks every key, the run and the person together.
  const { workspaceId, chatId, agentId, personId } = first;
  const start = await db
    .select({ sourceId: runChatSources.sourceId })
    .from(runChatSources)
    .where(
      and(
        eq(runChatSources.runId, runId),
        eq(runChatSources.workspaceId, workspaceId),
        eq(runChatSources.chatId, chatId),
        eq(runChatSources.agentId, agentId),
        eq(runChatSources.personId, personId),
        inList(runChatSources.sourceId, reads)
      )
    );
  const keptAtStart = new Set(start.map(({ sourceId }) => sourceId));
  const prefix = eventPinPrefix(first);
  const sources = reads.map((source) =>
    keptAtStart.has(source) ? source : prefix + source
  );
  const handed = JSON.stringify(sources);
  const withinBudget = sql`(SELECT count(*) FROM (
    SELECT source_id FROM run_chat_sources WHERE run_id = ${runId}
    UNION SELECT value FROM json_each(${handed})
  )) <= ${runEvidenceMaxRows}`;
  const live = sql`EXISTS (SELECT 1 FROM workflow_resource_runs
    WHERE id = ${runId} AND ${inArray(workflowResourceRuns.status, unended)})
    AND ${activeMember(env, personId)}`;
  const insert = pinsAdmitted(
    db,
    runId,
    { scope: first, sources },
    sql`(${live}) AND ${withinBudget}`
  );
  const [, [kept]] = await db.batch([
    insert,
    db
      .select({ count: sql<number>`count(*)`, live: sql<number>`(${live})` })
      .from(runChatSources)
      .where(
        and(
          eq(runChatSources.runId, runId),
          inList(runChatSources.sourceId, sources)
        )
      ),
  ]);
  if (kept?.live !== 1) {
    throw workflowResourceErrors.create("brain.revoked");
  }
  if (kept.count !== sources.length) {
    throw workflowResourceErrors.create("brain.budget_exceeded");
  }
  return true;
};

/**
 * Adds `versions`, handed to run `runId` through the permission
 * `permissionId`, to the run's evidence: never replacing, never narrowing.
 * No versions add nothing. Refuses, as `brain.budget_exceeded` and adding
 * nothing, versions that would take the run past `runEvidenceMaxRows`:
 * counted and added in one statement, so recalls running side by side
 * can't each fit under it and together pass it.
 */
export const recordRunVersions = async (
  env: Env,
  runId: string,
  permissionId: PermissionId,
  versions: readonly {
    readonly source: { readonly producer: string; readonly id: string };
    readonly version: number;
  }[]
): Promise<void> => {
  const unique = [
    ...new Map(
      versions.map(({ source, version }) => [
        JSON.stringify([source.producer, source.id, version]),
        [source.producer, source.id, version] as const,
      ])
    ).values(),
  ];
  if (unique.length === 0) {
    return;
  }
  const refs = JSON.stringify(unique);
  const db = drizzle(env.DB);
  await db
    .insert(runBrainVersions)
    .select(
      db
        .select({
          runId: value(runId, "run_id"),
          producer: sql<string>`json_extract(handed.value, '$[0]')`.as(
            "producer"
          ),
          sourceId: sql<string>`json_extract(handed.value, '$[1]')`.as(
            "source_id"
          ),
          version: sql<number>`json_extract(handed.value, '$[2]')`.as(
            "version"
          ),
          permissionId: value(permissionId, "permission_id"),
          recordedAt: value(Date.now(), "recorded_at"),
        })
        .from(sql`json_each(${refs}) AS handed`)
        .where(
          sql`(SELECT count(*) FROM ${runBrainVersions} WHERE ${runBrainVersions.runId} = ${runId}) + (SELECT count(*) FROM json_each(${refs}) AS fresh WHERE NOT EXISTS (SELECT 1 FROM ${runBrainVersions} AS kept WHERE kept.run_id = ${runId} AND kept.producer = json_extract(fresh.value, '$[0]') AND kept.source_id = json_extract(fresh.value, '$[1]') AND kept.version = json_extract(fresh.value, '$[2]') AND kept.permission_id = ${permissionId})) <= ${runEvidenceMaxRows}`
        )
    )
    .onConflictDoNothing();
  // Every version kept, now or before: otherwise the cap held it back.
  const [kept] = await db
    .select({ count: sql<number>`count(*)` })
    .from(runBrainVersions)
    .where(
      and(
        eq(runBrainVersions.runId, runId),
        eq(runBrainVersions.permissionId, permissionId),
        sql`EXISTS (SELECT 1 FROM json_each(${refs}) AS handed WHERE json_extract(handed.value, '$[0]') = ${runBrainVersions.producer} AND json_extract(handed.value, '$[1]') = ${runBrainVersions.sourceId} AND json_extract(handed.value, '$[2]') = ${runBrainVersions.version})`
      )
    );
  if ((kept?.count ?? 0) < unique.length) {
    throw workflowResourceErrors.create("brain.budget_exceeded");
  }
};

/**
 * The query of what the runs `ofRuns` picks (a condition on the run's ID
 * column) were handed, as their evidence keeps it: for a caller that
 * reads it in one batch with what names them (workflow-state.ts).
 */
export const versionEvidenceQuery = (
  db: DrizzleD1Database,
  ofRuns: (runId: typeof runBrainVersions.runId) => SQL | undefined
) =>
  db
    .select({
      runId: runBrainVersions.runId,
      producer: runBrainVersions.producer,
      sourceId: runBrainVersions.sourceId,
      version: runBrainVersions.version,
      permissionId: runBrainVersions.permissionId,
    })
    .from(runBrainVersions)
    .where(ofRuns(runBrainVersions.runId));

/** What each of runs `runIds` was handed, as their evidence keeps it. */
export const evidenceOfRuns = async (env: Env, runIds: readonly string[]) =>
  await versionEvidenceQuery(drizzle(env.DB), (runId) => inList(runId, runIds));

/**
 * Adds `memories` (of the shared store), what an entity read handed run
 * `runId` through the permission `permissionId` rests on, to the run's
 * evidence: never replacing, never narrowing. One statement however many,
 * the list bound as one JSON value. No memories add nothing.
 */
export const recordRunMemories = async (
  env: Env,
  runId: string,
  permissionId: PermissionId,
  memories: readonly string[]
): Promise<void> => {
  const unique = [...new Set(memories)];
  if (unique.length === 0) {
    return;
  }
  const db = drizzle(env.DB);
  await db
    .insert(runBrainMemories)
    .select(
      db
        .select({
          runId: value(runId, "run_id"),
          memoryId: sql<string>`handed.value`.as("memory_id"),
          permissionId: value(permissionId, "permission_id"),
          recordedAt: value(Date.now(), "recorded_at"),
        })
        .from(sql`json_each(${JSON.stringify(unique)}) AS handed`)
        .where(sql`true`)
    )
    .onConflictDoNothing();
};

/** `versionEvidenceQuery` for what entity reads rested on. */
export const memoryEvidenceQuery = (
  db: DrizzleD1Database,
  ofRuns: (runId: typeof runBrainMemories.runId) => SQL | undefined
) =>
  db
    .select({
      runId: runBrainMemories.runId,
      memoryId: runBrainMemories.memoryId,
      permissionId: runBrainMemories.permissionId,
    })
    .from(runBrainMemories)
    .where(ofRuns(runBrainMemories.runId));

/**
 * What the entity reads of each of runs `runIds` rested on, as their
 * evidence keeps it.
 */
export const memoryEvidenceOfRuns = async (
  env: Env,
  runIds: readonly string[]
) =>
  await memoryEvidenceQuery(drizzle(env.DB), (runId) => inList(runId, runIds));

/**
 * Whether any of the runs `runs` (a query of their IDs) took in what came
 * from outside the company, as SQL: marked as it came in
 * (`markOutsideData`), or started by a trigger that isn't a schedule (a
 * mail to an email trigger's address, a webhook's body, a connector's
 * event: its receipt names the trigger, which keeps its kind once
 * deleted; one no longer found counts too). Who started it is unary-plussed
 * off `workflow_start_receipts_key`: SQLite would otherwise read every
 * receipt a trigger ever made to find these runs'.
 */
export const outsideTakenSql = (runs: SQL): SQL =>
  sql`(EXISTS (SELECT 1 FROM ${workflowResourceRuns} WHERE ${workflowResourceRuns.id} IN (${runs}) AND ${workflowResourceRuns.outsideDataAt} IS NOT NULL)
    OR EXISTS (SELECT 1 FROM ${workflowStartReceipts} WHERE ${workflowStartReceipts.id} IN (${runs}) AND +${workflowStartReceipts.invokerType} = 'trigger'
      AND NOT EXISTS (SELECT 1 FROM ${triggerResources} WHERE ${triggerResources.id} = ${workflowStartReceipts.invokerId} AND ${triggerResources.kind} = 'schedule')))`;

/**
 * Of runs `runIds`, those that keep any evidence of what they read: a version its
 * recalls were handed, a memory its entity reads rested on (GRA-1985),
 * what the chat that started it had read (`runChatSources`), or so does a
 * run whose kept state it started from (`runStateWriters`, one hop); or
 * that it kept a read through a connection in its person's own store
 * (`markCaptured`, GRA-1828). What it returned may then copy what can
 * later be erased or narrowed, so the Brain keeps only how it ended
 * (brain/source-producers.ts, GRA-1996). So too when it, or a run whose kept
 * state it started from, took in what came from outside the company
 * (`outsideTakenSql`). A run is admitted marked when a run whose kept
 * state it starts from took such in (resource-runs.ts `runAdmitted`), so
 * the mark follows kept state from run to run however long the chain.
 * Its result may then carry a third party's words, which the Brain would
 * hand on to its person's chats as the company's own. One statement
 * however many, the list bound as one value.
 */
export const readAnythingOf = async (
  env: Env,
  runIds: readonly string[]
): Promise<Set<string>> => {
  // Each run itself and the runs whose kept state it started from.
  const readBy = sql`SELECT runs.value
    UNION SELECT writer_run_id FROM run_state_writers WHERE run_id = runs.value`;
  const rows = await drizzle(env.DB).all<{ id: string }>(
    sql`SELECT runs.value AS id FROM json_each(${JSON.stringify(runIds)}) AS runs
      WHERE EXISTS (SELECT 1 FROM run_brain_versions WHERE run_id IN (${readBy}))
      OR EXISTS (SELECT 1 FROM run_brain_memories WHERE run_id IN (${readBy}))
      OR EXISTS (SELECT 1 FROM run_chat_sources WHERE run_id IN (${readBy}))
      OR EXISTS (SELECT 1 FROM ${workflowResourceRuns} WHERE ${workflowResourceRuns.id} = runs.value AND ${workflowResourceRuns.capturedAt} IS NOT NULL)
      OR ${outsideTakenSql(readBy)}`
  );
  return new Set(rows.map(({ id }) => id));
};

/**
 * The runs whose keys each of runs `runIds` started from
 * (`runStateWriters`, GRA-1996): one statement, the list bound as one
 * value.
 */
export const stateWritersOfRuns = async (env: Env, runIds: readonly string[]) =>
  await drizzle(env.DB)
    .select({
      runId: runStateWriters.runId,
      writerRunId: runStateWriters.writerRunId,
    })
    .from(runStateWriters)
    .where(inList(runStateWriters.runId, runIds));

/**
 * Marks run `runId` as one that kept a read through a connection in its
 * person's own Brain store (GRA-1828), before that read is written, so
 * `readAnythingOf` holds for it from then on. Not a pin: what it kept is
 * that person's alone, and the checks of what a run read (resource-reads.ts)
 * read as the company. Throws when the mark isn't kept (an ended run's row
 * takes no change): the read is then kept nowhere.
 */
export const markCaptured = async (env: Env, runId: string): Promise<void> => {
  await drizzle(env.DB)
    .update(workflowResourceRuns)
    .set({
      capturedAt: sql`coalesce(${workflowResourceRuns.capturedAt}, ${Date.now()})`,
    })
    .where(eq(workflowResourceRuns.id, runId));
};

/**
 * Whether run `runId` is marked as one that took in what came from
 * outside the company (`markOutsideData`): then nothing more it takes in
 * needs weighing.
 */
export const outsideMarked = async (
  env: Env,
  runId: string
): Promise<boolean> => {
  const row = await drizzle(env.DB)
    .select({ at: workflowResourceRuns.outsideDataAt })
    .from(workflowResourceRuns)
    .where(eq(workflowResourceRuns.id, runId))
    .get();
  return row !== undefined && row.at !== null;
};

/**
 * Marks run `runId` as one that took in what came from outside the
 * company (`readAnythingOf`): before a read through a connection is made,
 * and before an App's answer or an event from outside reaches it, so
 * the mark is kept before anything it brought can be. Set once, by this
 * act alone, on any run that hasn't ended (`unended`: a paused run too,
 * which still takes events and is resumed). A run that ended is left as
 * it is, in the same statement (an ended run's row takes no change): it
 * takes in nothing more either.
 */
export const markOutsideData = async (
  env: Env,
  runId: string
): Promise<void> => {
  await drizzle(env.DB)
    .update(workflowResourceRuns)
    .set({
      outsideDataAt: sql`coalesce(${workflowResourceRuns.outsideDataAt}, ${Date.now()})`,
    })
    .where(
      and(
        eq(workflowResourceRuns.id, runId),
        inArray(workflowResourceRuns.status, unended)
      )
    );
};
