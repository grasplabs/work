import {
  brainRecordSchema,
  brainRecordsMaxPerCall,
} from "@grasp-os/shared/brain-records";
import type { BrainRecord } from "@grasp-os/shared/brain-records";
import { errorName, log } from "@grasp-os/shared/log";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";

import { recordSource } from "./brain-origins.ts";
import { addSource, eraseSource, sourceKeyOf } from "./brain.ts";
import type { SourceReaders } from "./brain.ts";
import { brainRecords } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";

// One immutable key per fact. Combining statements into a document would
// mix audiences and retain a forgotten sentence in the version history.
// D1 alone decides what stands. Only an acknowledged add publishes a key,
// and closing the record clears it in the same batch, before any RPC.
// A stale add cannot acknowledge over an erase, and the ledger refuses
// late adds even when the erase reached the store first.

type Source = Extract<BrainRecord, { type: "source" }>;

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

const pendingRecords = async (env: Env, ids?: readonly string[]) => {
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
    .leftJoin(
      parent,
      eq(parent.id, sql`json_extract(${brainRecords.body}, '$.sourceId')`)
    )
    .where(
      and(
        isNotNull(brainRecords.projection),
        ids === undefined ? undefined : inList(brainRecords.id, ids)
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
  const record = brainRecordSchema.parse(JSON.parse(row.body));
  const parent =
    row.parent === null
      ? record
      : brainRecordSchema.parse(JSON.parse(row.parent));
  if (parent.type !== "source") {
    return null;
  }
  const item = passage(record, parent);
  if (!item?.readers) {
    return null;
  }
  const key = sourceKeyOf(source);
  await addSource(env, {
    source,
    change: key,
    text: item.text.toWellFormed(),
    readers: item.readers,
  });
  return key;
};

/** One bounded page. Leave failed calls owed, including lost replies. */
export const settleRecordProjections = async (
  env: Env,
  ids?: readonly string[]
): Promise<boolean> => {
  const pending = await pendingRecords(env, ids);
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
