import { withinTime } from "@grasp-os/shared/deadline";
import { z } from "zod";

import { bucketCallMs } from "./bucket.ts";
import {
  embedReplySchema,
  embedTextsMax,
  sourceIdSchema,
  vectorDimensionsMax,
  vectorModelNameOf,
  versionSchema,
} from "./contract.ts";
import type { EmbedModel, EmbeddingOverview, SourceId } from "./contract.ts";
import { fileKeyOf } from "./files.ts";
import {
  statementsFor,
  putMemoryCodes,
  reusableCode,
} from "./memory-vectors.ts";
import type { Code } from "./memory-vectors.ts";
import { finishSkill } from "./skill-index.ts";
import {
  fineOf,
  currentChunkSql,
  dropVectorsStep,
  forgetModel,
  putVectors,
  replacedModels,
  reuseCodes,
} from "./vectors.ts";
import type { VectorsToPut } from "./vectors.ts";
import { defineWork, enqueueWork, WorkError } from "./work.ts";
import type { WorkContext } from "./work.ts";

// Embedding: every chunk of a current version gets vectors from the host's
// embedding model, as work on the queue, so a first load of many sources
// is spread over many short pieces and never holds the store.
//
// - Each version with chunks is put on the queue as it is written, in the
//   transaction that writes it (sources.ts), keyed by its source: a newer
//   version replaces the item still waiting.
// - One run embeds one batch, the version's first `embedBatch` chunks
//   with no codes of the host's model yet, each text once however often
//   the version holds it, then puts the item back while more are left
//   (`again`). A run that stopped in the middle runs again and finds what
//   the last one wrote: codes are written once per chunk and model.
// - A run names a passage by its place and the SHA-256 of its text, and
//   writes nothing for it after an await unless that place still holds a
//   current chunk of that text (`stillHeld`, and `putVectors` in the same
//   statement): a vector made of a text a chunk no longer holds is never
//   kept for it, whatever the place's version.
// - Reuse the codes of any current chunk with the same text and build.
//   Only the codes travel: the new chunk supplies its own readers. Once
//   the last copy goes, the next occurrence needs the model again.
// - Blame comes only from the embedder's own answer for one text: its
//   module failed on it twice (the second time on a fresh instance), or
//   it is too long, or not text. That passage is passed over for this
//   build (`unembeddable`) at once, its neighbours embedded all the same;
//   a re-embed and every other build try it again, and the overview
//   counts it.
// - A call that breaks whole (its object ended, ran out of memory,
//   couldn't load its model, or took the time left) blames nobody: the run
//   keeps what it wrote, and its attempt fails (`embedder_unavailable`),
//   retried after the queue's backoff and parked after its attempts, as
//   any work: so a text that ends its object every time parks its own
//   source's item and stops there, visible to staff, while other items go
//   on. The embedders are the host's own objects, not a provider, so the
//   queue pauses nothing; parked items come back the next day by
//   themselves, or at once when staff re-embed (`reembed`).
// - While the host runs no model, nothing is embedded: an item finds none
//   and is done, and the overview says so.
//
// A change of model: the host's model is its name and its build, a hash
// of the model's files and the code that runs it (@grasp-os/embed), and
// vectors of two builds are never compared. At the first tick with a new
// one, the store walks every current version, a bounded number a tick,
// and puts each with chunks lacking its codes on the queue (`walkStep`),
// marked as the rebuild's. Codes are kept per build, so a search names its
// build: recall searches by the host's model alone, and uses the vector
// way only once the rebuild is over (`EmbeddingOverview.rebuilt`), the
// other ways answering meanwhile. Once the walk is over, the codes of
// every other build are removed a few blocks a tick (`dropStep`). A
// re-embed is a rebuild of the same build.
//
// Nothing of a passage reaches a log, an error or the overview: errors
// are the queue's codes, and a host's error is never read.

/** Most passages one run embeds: one call of the embedder (@grasp-os/embed `maxTextsPerCall`). */
export const embedBatch = embedTextsMax;

/** Most current versions a tick's walk looks at. */
export const walkPerTick = 200;

/** Most blocks of a replaced build's codes a tick removes. */
export const dropBlocksPerTick = 16;

/** Most of a replaced build's skipped passages a tick lets go. */
const dropRowsPerTick = 1000;

/** The kind of work an item of embedding is. */
const embedKind = "embed";

/** A vector: of the model's dimensions, finite numbers, not all zero. */
const isVector = (vector: readonly number[]): boolean =>
  vector.length > 0 &&
  vector.length <= vectorDimensionsMax &&
  vector.every((value) => Number.isFinite(value)) &&
  vector.some((value) => value !== 0);

/**
 * `call` to the bucket, at most `bucketCallMs` and never past the item's
 * time: a `WorkError` once either is up (`timed_out`, or the reason the
 * item's signal gives: `erased`). A call left behind goes on, unheard.
 */
const bucketCall = async <T>(
  signal: AbortSignal,
  call: () => Promise<T>
): Promise<T> => {
  signal.throwIfAborted();
  try {
    return await withinTime(call, bucketCallMs, signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new WorkError("timed_out");
    }
    throw error;
  }
};

interface Passage extends Record<string, SqlStorageValue> {
  position: number;
  text: string;
  hash: string;
  chunk: number;
  reader_set: number;
}

/**
 * `?1` the source, `?2` the version, `?3` the model's name, `?4` how
 * many: the chunks of the version, if it is current, with no codes of the
 * model and not passed over by it, first first.
 */
const lackingSql = `
SELECT chunks.row AS chunk, source_versions.reader_set AS reader_set,
  chunks.position AS position, chunks.context || chunks.text AS text, chunks.hash AS hash
FROM source_versions
JOIN current_versions ON current_versions.version_row = source_versions.row
JOIN chunks ON chunks.version_row = source_versions.row
WHERE source_versions.source = ?1 AND source_versions.version = ?2
  AND chunks.hash IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM vector_codes
    JOIN vector_models ON vector_models.id = vector_codes.model
    WHERE vector_codes.chunk = chunks.row AND vector_models.name = ?3)
  AND NOT EXISTS (
    SELECT 1 FROM unembeddable
    WHERE unembeddable.model = ?3 AND unembeddable.hash = chunks.hash)
ORDER BY chunks.position
LIMIT ?4`;

const embedTexts = async (
  embedders: WorkContext["embedders"],
  name: string,
  texts: string[]
) => {
  const parsed = embedReplySchema.safeParse(await embedders.embed(texts));
  if (
    !parsed.success ||
    parsed.data.kind !== "vectors" ||
    parsed.data.results.length !== texts.length
  ) {
    throw new WorkError("embedder_unavailable");
  }
  const { model: answeredBy, results: answered } = parsed.data;
  // A vector or a verdict is the build's that answered: one of another
  // build than the host's is not this build's, and nothing of it is kept.
  if (
    answered.some((result) => result !== null) &&
    (answeredBy === null || vectorModelNameOf(answeredBy) !== name)
  ) {
    throw new WorkError("embedder_unavailable");
  }
  return answered;
};

/** A skill's vector lives with the card. Only the initial index build
 * needs its source file. An edit or erasure wins over either await. */
const embedSkill = async (
  context: WorkContext,
  source: string,
  version: number
) => {
  const { storage, bucket, signal, embedders } = context;
  const { sql } = storage;
  const current = () =>
    sql
      .exec<{
        row: number;
        source: string;
        file: string;
        title: string | null;
        summary: string;
        triggers: string;
        model: string | null;
      }>(
        `SELECT v.row, v.source, v.file, c.title, c.summary, c.triggers, c.model
      FROM current_versions live JOIN source_versions v ON v.row = live.version_row
      LEFT JOIN skill_cards c ON c.version_row = v.row
      WHERE live.source = ? AND v.version = ?`,
        source,
        version
      )
      .toArray()
      .at(0);
  let card = current();
  if (card?.title === null) {
    const { file } = card;
    const text = await bucketCall(signal, async () => {
      const object = await bucket.get(fileKeyOf(file));
      return await object?.text();
    });
    signal.throwIfAborted();
    if (text === undefined) {
      throw new WorkError("failed");
    }
    finishSkill(storage, card, text);
    card = current();
  }
  if (!card || card.title === null || !embedders.model) {
    return;
  }
  const model = vectorModelNameOf(embedders.model);
  if (card.model === model) {
    return;
  }
  const triggers = z.array(z.string()).parse(JSON.parse(card.triggers));
  const [result] = await embedTexts(embedders, model, [
    [card.title, card.summary, ...triggers].join("\n"),
  ]);
  signal.throwIfAborted();
  if (
    result === null ||
    result === undefined ||
    (Array.isArray(result) && !isVector(result))
  ) {
    throw new WorkError("embedder_unavailable");
  }
  const code = result === "unembeddable" ? null : fineOf(result);
  sql.exec(
    "UPDATE skill_cards SET model = ?, vector = ?, inverse_length = ? WHERE version_row = ? AND source = ?",
    model,
    code?.fine.buffer ?? null,
    code?.inverseLength ?? null,
    card.row,
    source
  );
};

/** What a run has for a text: as the host's embedders answer (contract.ts `embedReplySchema`). */
type Result = number[] | "unembeddable" | null;

/** Embed each remaining text once and check the whole reply before writing it. */
const resultsOf = async (
  texts: ReadonlyMap<string, string>,
  model: EmbedModel,
  { embedders }: WorkContext
): Promise<Map<string, Result>> => {
  const name = vectorModelNameOf(model);
  const missing = [...texts.keys()];
  const results = new Map<string, Result>();
  const answered = await embedTexts(embedders, name, [...texts.values()]);
  for (const [at, result] of answered.entries()) {
    const hash = missing[at] ?? "";
    if (Array.isArray(result) && !isVector(result)) {
      throw new WorkError("embedder_unavailable");
    }
    results.set(hash, result);
  }
  return results;
};

/**
 * Whether the place of `passage` in the version still holds a current
 * chunk of its text: what every write after an await asks first.
 */
const stillHeld = (
  sql: SqlStorage,
  source: string,
  version: number,
  passage: Passage
): boolean =>
  sql
    .exec(currentChunkSql, source, version, passage.position, passage.hash)
    .toArray().length > 0;

/**
 * Embeds the next batch of one version's chunks (above): done when none
 * is left, the version is no longer current, or the host runs no model.
 */
const embedWork = defineWork({
  kind: embedKind,
  payload: z.strictObject({
    source: sourceIdSchema,
    version: versionSchema,
    /** Put on the queue by a rebuild's walk (`walkStep`). */
    rebuild: z.boolean().optional(),
  }),
  run: async ({ source, version }, context) => {
    // At this point an exact repeat can already be recognised. Revisit
    // the group once new codes land, to include semantic repeats too.
    const chat =
      context.owner !== undefined &&
      source.startsWith(`chat:${context.owner}/`);
    if (chat) {
      context.queueProcedures?.();
    }
    if (source.startsWith("skill:")) {
      await embedSkill(context, source, version);
      return;
    }
    const { model } = context.embedders;
    if (model === null) {
      return;
    }
    const { storage, signal } = context;
    const name = vectorModelNameOf(model);
    signal.throwIfAborted();
    // Read the current chunks and copy matching codes in the same transaction.
    const { count, passages } = storage.transactionSync(() => {
      const batch = storage.sql
        .exec<Passage>(lackingSql, source, version, name, embedBatch)
        .toArray();
      return {
        count: batch.length,
        passages: reuseCodes(storage.sql, name, batch),
      };
    });
    let wrote = count - passages.length;
    if (passages.length === 0) {
      if (count === embedBatch) {
        context.again(wrote);
      }
      return;
    }
    const texts = new Map(passages.map(({ hash, text }) => [hash, text]));
    const results = await resultsOf(texts, model, context);
    const vectors = [...results.values()].filter((result) =>
      Array.isArray(result)
    );
    const dimensions =
      context.embedders.centre?.length ?? vectors[0]?.length ?? 0;
    if (vectors.some((vector) => vector.length !== dimensions)) {
      throw new WorkError("embedder_unavailable");
    }
    const resultOf = (passage: Passage): Result =>
      results.get(passage.hash) ?? null;
    const put: VectorsToPut["vectors"] = passages.flatMap((passage) => {
      const result = resultOf(passage);
      return Array.isArray(result)
        ? [
            {
              chunk: { source, version, position: passage.position },
              vector: result,
              hash: passage.hash,
            },
          ]
        : [];
    });
    const unembeddable = passages.filter(
      (passage) => resultOf(passage) === "unembeddable"
    );
    // An erasure stops the run with `erased`: nothing of it is written.
    signal.throwIfAborted();
    storage.transactionSync(() => {
      if (put.length > 0) {
        if (chat) {
          context.queueProcedures?.();
        }
        wrote += putVectors(storage.sql, {
          model: {
            name,
            centre:
              context.embedders.centre ??
              Array.from({ length: dimensions }, () => 0),
          },
          vectors: put,
        });
      }
      for (const passage of unembeddable) {
        if (stillHeld(storage.sql, source, version, passage)) {
          wrote += storage.sql
            .exec(
              "INSERT OR IGNORE INTO unembeddable (model, hash) VALUES (?, ?) RETURNING hash",
              name,
              passage.hash
            )
            .toArray().length;
        }
      }
    });
    if (passages.some((passage) => resultOf(passage) === null)) {
      // A call broke whole, or the time was up: what came is kept, and
      // the attempt fails, blaming no passage.
      throw new WorkError("embedder_unavailable");
    }
    if (count === embedBatch) {
      // What it wrote, never what it meant to: a run whose every write was
      // refused fails its attempt (`no_progress`), never goes round.
      context.again(wrote);
    }
  },
});

/**
 * Puts the version `version` of `source` on the queue to embed, in place
 * of an item of the source still waiting: as the rebuild's when `rebuild`.
 * Run it in the transaction that writes the version.
 */
export const enqueueEmbedding = (
  storage: DurableObjectStorage,
  source: SourceId,
  version: number,
  { rebuild = false }: { rebuild?: boolean } = {}
): void => {
  // Every version takes the same class: whose class comes first is for the
  // producers to say once their classes differ.
  enqueueWork(storage, embedWork, {
    key: source,
    payload: rebuild ? { source, version, rebuild } : { source, version },
    priority: "recent",
  });
};

// Only immutable row ranges travel through the durable queue, never
// statements. The cursor advances in the transaction that queues a range.
// Restore, extraction and direct writes all allocate fresh memory rows.
const memoryWork = {
  kind: "memory.embed",
  payload: z.strictObject({
    after: z.int(),
    last: z.int(),
    rebuild: z.boolean(),
    retry: z.literal(true).optional(),
  }),
};

const memoryEmbedding = defineWork({
  ...memoryWork,
  run: async ({ after, last, rebuild, retry }, context) => {
    const { storage, embedders, signal } = context;
    const { model } = embedders;
    if (!model) {
      return;
    }
    const name = vectorModelNameOf(model);
    const rows = statementsFor(storage.sql, after, last, name, embedBatch);
    const end = rows.at(-1);
    if (!end) {
      return;
    }
    const sources = rows.flatMap((row) =>
      row.source === null ? [] : [row.source]
    );
    context.watch(sources);
    const blocked = await context.withheldSources?.(sources, "retry");
    signal.throwIfAborted();
    const texts = new Map<string, string>();
    const codes = new Map<string, Code | number[]>();
    const withheld: number[] = [];
    const allowed = rows.filter((row) => {
      if (row.source !== null && blocked?.has(row.source) === true) {
        withheld.push(row.row);
        return false;
      }
      return true;
    });
    if (retry && withheld.length) {
      throw new WorkError("unreadable");
    }
    for (const row of allowed) {
      const reused = reusableCode(storage.sql, name, row);
      if (reused) {
        codes.set(row.key, reused);
      } else {
        texts.set(row.key, row.statement);
      }
    }
    let partial = false;
    let dimensions = embedders.centre?.length;
    if (texts.size) {
      for (const [key, result] of await resultsOf(texts, model, context)) {
        if (result === null) {
          partial = true;
          continue;
        }
        if (result === "unembeddable") {
          continue;
        }
        dimensions ??= result.length;
        if (dimensions !== result.length) {
          throw new WorkError("embedder_unavailable");
        }
        codes.set(key, result);
      }
    }
    signal.throwIfAborted();
    storage.transactionSync(() => {
      if (codes.size) {
        const first = codes.values().next().value;
        const size =
          dimensions ??
          (first && !Array.isArray(first) ? first.fine.byteLength : 0);
        putMemoryCodes(
          storage.sql,
          {
            name,
            centre: embedders.centre ?? Array.from({ length: size }, () => 0),
          },
          allowed,
          codes
        );
      }
      if (partial) {
        // Retry this range. statementsFor skips the codes just committed.
        return;
      }
      // A revoked source can stay unreadable indefinitely. Give each such
      // row its own backoff without holding up later batches or the rebuild.
      for (const row of withheld) {
        enqueueWork(storage, memoryWork, {
          key: `retry:${row}`,
          payload: { after: row - 1, last: row, rebuild: false, retry: true },
          priority: "recent",
        });
      }
      if (end.row < last && rows.length === embedBatch) {
        context.keep({ after: end.row, last, rebuild });
        context.again(rows.length);
      }
    });
    if (partial) {
      throw new WorkError("embedder_unavailable");
    }
  },
});

const walkMemories = (
  storage: DurableObjectStorage,
  after: number,
  rebuild: boolean
) => {
  const { sql } = storage;
  const { last, count } = sql
    .exec<{ last: number | null; count: number }>(
      "SELECT max(row) AS last, count(*) AS count FROM (SELECT row FROM memories WHERE row>? ORDER BY row LIMIT ?)",
      after,
      walkPerTick
    )
    .one();
  if (last === null) {
    return true;
  }
  enqueueWork(storage, memoryEmbedding, {
    key: `memory.embed:${last}`,
    payload: { after, last, rebuild },
    priority: "recent",
  });
  sql.exec("UPDATE embedding_state SET memory_cursor=?", last);
  return count < walkPerTick;
};

interface State extends Record<string, SqlStorageValue> {
  model: string | null;
  walked_to: number;
  memory_cursor: number;
  walked: number;
  rebuilt: number;
}

const stateOf = (sql: SqlStorage): State | undefined =>
  sql
    .exec<State>(
      "SELECT model, memory_cursor, walked_to, walked, rebuilt FROM embedding_state"
    )
    .toArray()
    .at(0);

/**
 * The model the store's tick last embedded for (`vectorModelNameOf`), or
 * null while it saw none: what a recall by meaning naming another tells
 * a person's own store to wake for (store.ts).
 */
export const embeddedFor = (sql: SqlStorage): string | null =>
  stateOf(sql)?.model ?? null;

/**
 * `?1` the last row walked, `?2` the model's name, `?3` how many: the
 * next current versions, by row, and whether any chunk of each lacks codes
 * of the model and isn't passed over by it.
 */
const walkSql = `
SELECT current_versions.version_row AS row, source_versions.source AS source,
  source_versions.version AS version,
  EXISTS (
    SELECT 1 FROM chunks WHERE chunks.version_row = current_versions.version_row
      AND chunks.hash IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM vector_codes
        WHERE vector_codes.chunk = chunks.row
          AND vector_codes.model = (SELECT id FROM vector_models WHERE name = ?2))
      AND NOT EXISTS (
        SELECT 1 FROM unembeddable
        WHERE unembeddable.model = ?2 AND unembeddable.hash = chunks.hash)
  ) OR (current_versions.source GLOB 'skill:*' AND NOT EXISTS (
    SELECT 1 FROM skill_cards WHERE version_row = current_versions.version_row
      AND model = ?2 AND vector IS NOT NULL
  )) AS lacking
FROM current_versions
JOIN source_versions ON source_versions.row = current_versions.version_row
WHERE current_versions.version_row > ?1
ORDER BY current_versions.version_row
LIMIT ?3`;

/** Pending passage and statement work from this rebuild, including parked
 * ranges. New writes and isolated access retries do not delay retirement. */
const rebuildPendingSql = `
SELECT 1 FROM work_items
WHERE kind IN ('${memoryWork.kind}', '${embedKind}') AND json_extract(payload, '$.rebuild') = 1
LIMIT 1`;

/**
 * Notes `model` as the host's (null: none), starting the rebuild again
 * when it changed, then walks the next `walkPerTick` current versions,
 * putting each with chunks lacking its codes on the queue; once the walk
 * is over and none of what it put there is left, marks the rebuild done.
 * One transaction. Whether the previous model can be dropped.
 */
const walkStep = (
  storage: DurableObjectStorage,
  model: string | null
): boolean =>
  storage.transactionSync(() => {
    const { sql } = storage;
    const state = stateOf(sql);
    const fresh = state === undefined || state.model !== model;
    if (fresh) {
      sql.exec("DELETE FROM work_items WHERE kind = ?", memoryWork.kind);
      sql.exec(
        `INSERT INTO embedding_state (id, model, walked_to, walked, rebuilt)
        VALUES (1, ?, 0, 0, 0)
        ON CONFLICT (id) DO UPDATE SET model = excluded.model, memory_cursor=0, walked_to = 0,
          walked = 0, rebuilt = 0`,
        model
      );
    }
    if (model === null) {
      return false;
    }
    const memoriesWalked = walkMemories(
      storage,
      fresh ? 0 : state.memory_cursor,
      fresh || state.walked === 0
    );
    if (!fresh && state.walked === 1) {
      if (state.rebuilt === 1) {
        return true;
      }
      if (!memoriesWalked || sql.exec(rebuildPendingSql).toArray().length > 0) {
        return false;
      }
      sql.exec("UPDATE embedding_state SET rebuilt = 1");
      return true;
    }
    const versions = sql
      .exec<{ row: number; source: string; version: number; lacking: number }>(
        walkSql,
        fresh ? 0 : state.walked_to,
        model,
        walkPerTick
      )
      .toArray();
    for (const { source, version, lacking } of versions) {
      if (lacking === 1) {
        enqueueEmbedding(storage, source, version, { rebuild: true });
      }
    }
    const walked = memoriesWalked && versions.length < walkPerTick;
    sql.exec(
      "UPDATE embedding_state SET walked_to = ?, walked = ?",
      versions.at(-1)?.row ?? (fresh ? 0 : state.walked_to),
      walked ? 1 : 0
    );
    return false;
  });

/**
 * What of a build other than `?1` (the host's) the drop (`dropStep`)
 * still has to take beyond its codes: passages it couldn't embed.
 * The primary key starts with model. Seek each side of the current
 * build separately: SQLite can scan all its passages for `model <> ?1`
 * or an OR of the two ranges, on every tick and alarm check.
 */
const replacedUnembeddable = `
  SELECT rowid FROM unembeddable WHERE model < ?1
  UNION ALL SELECT rowid FROM unembeddable WHERE model > ?1`;

/**
 * Removes a few blocks of a replaced build's codes and forgets the
 * passages it couldn't embed, then, once no code of it is left, its row.
 * One transaction.
 */
const dropStep = (storage: DurableObjectStorage, model: string): void => {
  storage.transactionSync(() => {
    const { sql } = storage;
    sql.exec(
      `DELETE FROM unembeddable WHERE rowid IN (${replacedUnembeddable} LIMIT ?2)`,
      model,
      dropRowsPerTick
    );
    const dropping = dropVectorsStep(sql, model, dropBlocksPerTick);
    if (dropping?.empty === true) {
      forgetModel(sql, dropping.id);
    }
  });
};

/**
 * Whether the tick's step of embedding (`embeddingStep`) has work for the
 * model it last saw, by the step's own conditions: its walk not over
 * (`walkStep`); over, every item it put on the queue settled, and the
 * rebuild not yet marked done; or, once the walk is over, something of a
 * build it replaced still to remove (`dropStep`). Not while an item of
 * the walk is still on the queue, parked for good included: the queue's
 * own rule says when that wakes it. None while it has seen no model: then
 * the step does nothing.
 */
export const embeddingDue = (storage: DurableObjectStorage): boolean => {
  const { sql } = storage;
  const state = stateOf(sql);
  if (state === undefined || state.model === null) {
    return false;
  }
  if (
    state.walked === 0 ||
    sql
      .exec("SELECT 1 FROM memories WHERE row>? LIMIT 1", state.memory_cursor)
      .toArray().length
  ) {
    return true;
  }
  if (state.rebuilt === 0) {
    return sql.exec(rebuildPendingSql).toArray().length === 0;
  }
  return (
    sql
      .exec(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM vector_models WHERE ${replacedModels})
          OR EXISTS (${replacedUnembeddable})`,
        state.model
      )
      .toArray().length > 0
  );
};

/**
 * A tick's step of embedding, before the queue: notes the host's model,
 * walks a few current versions onto the queue for it, and once the walk is
 * over removes a little of the builds it replaced. Bounded, so it never
 * holds the tick; what is left is the next tick's.
 */
export const embeddingStep = (
  storage: DurableObjectStorage,
  model: EmbedModel | null
): void => {
  const name = model === null ? null : vectorModelNameOf(model);
  if (walkStep(storage, name) && name !== null) {
    dropStep(storage, name);
  }
};

/**
 * Starts the rebuild for the host's model as last seen again (staff's
 * re-embed): the walk from the first version, and the passages it
 * couldn't embed tried again. Answers whether it did: not while the store
 * has seen no model, as there is nothing to embed with. During a walk it
 * starts the walk over, so versions the walk already passed (their items
 * parked, say) are put back too; that is safe, as a version put on the
 * queue again replaces its item waiting or parked there.
 */
export const reembed = (storage: DurableObjectStorage): boolean =>
  storage.transactionSync(() => {
    const { sql } = storage;
    const state = stateOf(sql);
    if (state === undefined || state.model === null) {
      return false;
    }
    // A new walk covers every row, possibly under different range keys.
    sql.exec("DELETE FROM work_items WHERE kind = ?", memoryWork.kind);
    sql.exec(
      "UPDATE embedding_state SET memory_cursor=0, walked_to = 0, walked = 0, rebuilt = 0"
    );
    sql.exec(
      "DELETE FROM unembeddable WHERE model = (SELECT model FROM embedding_state)"
    );
    sql.exec("UPDATE skill_cards SET model = NULL WHERE vector IS NULL");
    return true;
  });

const countOf = (sql: SqlStorage, query: string, ...bindings: unknown[]) =>
  sql.exec<{ count: number }>(query, ...bindings).one().count;

/** How far embedding has come, as staff see it: counts only. */
export const embeddingOverview = (
  storage: DurableObjectStorage
): EmbeddingOverview => {
  const { sql } = storage;
  const state = stateOf(sql);
  const model = state?.model ?? null;
  const current = `FROM current_versions
    JOIN chunks ON chunks.version_row = current_versions.version_row`;
  return {
    model,
    chunks: countOf(sql, `SELECT count(*) AS count ${current}`),
    embedded:
      model === null
        ? 0
        : countOf(
            sql,
            `SELECT count(*) AS count ${current}
            JOIN vector_codes ON vector_codes.chunk = chunks.row
              AND vector_codes.model = (SELECT id FROM vector_models WHERE name = ?)`,
            model
          ),
    unembeddable:
      model === null
        ? 0
        : countOf(
            sql,
            `SELECT count(*) AS count ${current}
            WHERE EXISTS (SELECT 1 FROM unembeddable
              WHERE unembeddable.model = ? AND unembeddable.hash = chunks.hash)`,
            model
          ),
    parked: countOf(
      sql,
      `SELECT count(*) AS count FROM work_items
      WHERE kind = '${embedKind}' AND parked_at IS NOT NULL`
    ),
    rebuilt: model !== null && state?.rebuilt === 1,
  };
};
