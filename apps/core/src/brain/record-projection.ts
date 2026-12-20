import {
  brainRecordSchema,
  brainRecordsMaxPerCall,
  staffListSource,
} from "@grasp-os/shared/brain-records";
import type { BrainRecord } from "@grasp-os/shared/brain-records";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { errorName, log } from "@grasp-os/shared/log";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";

import { brainRecords } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { eraseSource } from "./erasure.ts";
import { recordSource } from "./origins.ts";
import type { SourceReaders } from "./readers.ts";
import { sourceKeyOf } from "./source-keys.ts";
import { addSource } from "./sources.ts";

// One immutable key per fact. Combining statements into a document would
// mix audiences and retain a forgotten sentence in the version history.
// D1 alone decides what stands. Only an acknowledged add publishes a key,
// and a withdrawal blocks it in the same batch, before any RPC.
// Keep the key until the ledger can answer for the erasure.
// A stale add cannot acknowledge over an erase, and the ledger refuses
// late adds even when the erase reached the store first.

type Source = Pick<
  Extract<BrainRecord, { type: "source" }>,
  "kind" | "title" | "teamIds"
>;

const sourceOf = (
  record: BrainRecord,
  parent: string | null
): Source | undefined => {
  if (parent !== null) {
    const source = brainRecordSchema.parse(JSON.parse(parent));
    return source.type === "source" ? source : undefined;
  }
  if (record.type === "source") {
    return record;
  }
  // Only the staff list is a non-conversation source held by onboarding.
  // Its existence was checked on intake. Never infer a missing source's audience.
  if ("sourceId" in record && record.sourceId === staffListSource.id) {
    return { ...staffListSource, teamIds: [] };
  }
  return undefined;
};

/** Both audiences must allow the read. An empty intersection is nobody. */
const readersOf = (
  source: Source,
  teamIds: string[]
): SourceReaders | undefined => {
  const scope = source.teamIds;
  if (!scope.length && !teamIds.length) {
    return { kind: "everyone" };
  }
  const teams = [...new Set(teamIds.length ? teamIds : scope)].filter(
    (id) => !scope.length || scope.includes(id)
  );
  const [teamId] = teams;
  if (teamId === undefined) {
    return undefined;
  }
  return teams.length === 1
    ? { kind: "team", teamId }
    : { kind: "teams", teamIds: teams };
};

const passage = (record: BrainRecord, source: Source) => {
  // Individual conversations are never searchable as organizational
  // records. Only their pooled presentation may speak for them. Do not
  // copy roles, dates, collection details, gaps or administrative fields.
  if (source.kind === "interview" || source.kind === "chat") {
    return null;
  }
  if (record.type === "source") {
    return { text: source.title, readers: readersOf(source, []) };
  }
  if (record.type === "team") {
    return {
      text: `${source.title}\nTeam: ${record.name}`,
      readers: readersOf(source, [record.id]),
    };
  }
  if (record.type !== "statement" && record.type !== "tool") {
    return null;
  }
  const fact = record.type === "tool" ? `Tool: ${record.name}` : record.text;
  return {
    text: `${source.title}\n${fact}`,
    readers: readersOf(source, record.teamIds),
  };
};

// Invalid stored JSON must not abort the whole page before we can
// settle the individual record, or prevent the clock reaching the page.
export const recordSourceId = sql`CASE WHEN json_valid(${brainRecords.body})
  THEN json_extract(${brainRecords.body}, '$.sourceId') END`;

type Selection = "erase" | readonly string[];

const pendingRecords = async (env: Env, selection?: Selection) => {
  const parent = alias(brainRecords, "parent");
  return await drizzle(env.DB)
    .select({
      id: brainRecords.id,
      projection: brainRecords.projection,
      body: brainRecords.body,
      forgottenAt: brainRecords.forgottenAt,
      parent: parent.body,
      removedAt: parent.forgottenAt,
    })
    .from(brainRecords)
    .leftJoin(parent, eq(parent.id, recordSourceId))
    .where(
      and(
        selection === "erase"
          ? eq(brainRecords.projection, "erase")
          : isNotNull(brainRecords.projection),
        typeof selection === "object"
          ? inList(brainRecords.id, selection)
          : undefined
      )
    )
    .orderBy(desc(brainRecords.projection), brainRecords.position)
    .limit(brainRecordsMaxPerCall);
};

type Pending = Awaited<ReturnType<typeof pendingRecords>>[number];

const project = async (env: Env, row: Pending): Promise<string | null> => {
  const source = await recordSource(row.id);
  if (row.projection === "erase") {
    await eraseSource(env, {
      source,
      readers: { kind: "none" },
      reason: "deleted",
    });
    return null;
  }
  if (row.forgottenAt !== null || row.removedAt !== null) {
    return null;
  }
  let record: BrainRecord;
  let parent: Source | undefined;
  try {
    record = brainRecordSchema.parse(JSON.parse(row.body));
    parent = sourceOf(record, row.parent);
  } catch (error) {
    log.error("brain.record_unreadable", { errorName: errorName(error) });
    return null;
  }
  if (!parent) {
    return null;
  }
  const item = passage(record, parent);
  if (!item?.readers) {
    return null;
  }
  const key = sourceKeyOf(source);
  try {
    await addSource(env, {
      source,
      change: key,
      text: item.text.toWellFormed(),
      readers: item.readers,
    });
  } catch (error) {
    // The record and its change key are immutable. Replaying a refused
    // request cannot fix it. Restores and transport failures can recover.
    const code = brainSourceErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    log.error("brain.record_projection_refused", { code });
    return null;
  }
  return key;
};

/** One bounded page. Leave interrupted calls owed, including lost replies. */
export const settleRecordProjections = async (
  env: Env,
  selection?: Selection
): Promise<boolean> => {
  const pending = await pendingRecords(env, selection);
  const db = drizzle(env.DB);
  const done = [];
  for (const row of pending) {
    if (row.projection === null) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time to the same shared object
      const projectedSource = await project(env, row);
      done.push(
        db
          .update(brainRecords)
          .set({ projection: null, projectedSource })
          .where(
            and(
              eq(brainRecords.id, row.id),
              eq(brainRecords.projection, row.projection)
            )
          )
      );
    } catch (error) {
      log.warn("brain.record_projection_failed", {
        errorName: errorName(error),
      });
    }
  }
  const [first, ...rest] = done;
  if (first) {
    await db.batch([first, ...rest]);
  }
  return (
    pending.length === brainRecordsMaxPerCall || done.length < pending.length
  );
};
