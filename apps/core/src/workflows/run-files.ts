import { fileErrors } from "@grasp-os/shared/app-files";
import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import type {
  AttachmentBytes,
  AttachmentEntry,
} from "@grasp-os/shared/connector-attachments";
import { deadline } from "@grasp-os/shared/deadline";
import { sha256Hex, sha256HexOfBytes, toHex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { sha256Schema } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import {
  runFileErrors,
  runFileIdSchema,
  runFileLimits,
  runFileNameFits,
  runFileNamed,
  runFileNameSchema,
  runFileTextTypes,
  runFileTypeOfBytes,
  runFileTypeSchema,
} from "@grasp-os/shared/run-files";
import type { RunFileRef, RunFileType } from "@grasp-os/shared/run-files";
import {
  uploadErrors,
  uploadMaxBytes,
  uploadTypes,
} from "@grasp-os/shared/uploads";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { FilesAction } from "@grasp-os/workflow-schema/format";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  like,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { workflowRunFileChunks, workflowRunFiles } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import {
  extractionsAtOnce,
  extractionTurnWaitMs,
  ExtractorUnavailableError,
  localExtractor,
} from "../files/extract.ts";
import { hasText } from "../files/upload-checks.ts";
import { LoadSlots } from "../load-slots.ts";
import type { Slot } from "../load-slots.ts";

// A workflow run's own files (GRA-724): what a workflow's steps write
// through a files permission (`ctx.files.<alias>`) and read back in later
// steps of the same run, and what a connector read keeps as a file
// (`keepFile`, GRA-886). Each step's call is one of the run's named calls
// (resource-calls.ts, `makeCall`), with its authority decided again and
// its receipts kept. Threat model, written before code on GRA-724 and
// narrowed to what a step sends (GRA-1669), and how each is closed:
//
// - What a run may ask of its files: only a step's four calls
//   (`FilesCallOperation`, the workflow format's `filesActions`). A step
//   reads a file whole, as its step records it within a step's payload
//   (`read`): text of `runFileTextTypes` of at most `callBytes`, exactly as
//   it is, or the text of a PDF the extractor takes (`pdfText`);
//   writes one whole, of text of those types (`write`); lists the run's
//   finished files (`list`); and deletes only a finished one (`delete`),
//   never one a task is still writing. A run never opens, adds to or
//   finishes a file itself, never reads part of one, and never names a
//   binary type: only `keepFile` does those, under the call's own key.
// - A file read, listed or deleted by another run, workflow, App or
//   person: every lookup is by the file's ID *and* the calling run's,
//   and anything else answers `file.not_found`, as a file that isn't
//   there does. A file's ID is a random UUID; holding one grants nothing
//   outside its run. What a file is (its name, type and size) is listed
//   only to whom its run's results are shown: the person it acted for,
//   and admins (workflow-own.ts). A run's files permissions all reach
//   all of its files: the permission says that the workflow works on its
//   runs' files, and the run, never the alias, is what scopes them.
// - Data leaving through a file: it has no way out but the run's own
//   bindings, each approved and decided again on every call. A file is
//   its run's alone.
// - Two writers of one file, or a write mixed into another task's: a file
//   is opened, written and finished by one `keepFile` alone, each piece
//   under a key of its call's; the file records the step that opened it
//   (`openedBy`), and a piece or finish under any other step's key is
//   refused (`file.not_writable`), a defence kept although no caller
//   names another's file to write.
// - A replay or retry writing twice: `keepFile` opens, adds and finishes
//   under keys of the call's effect key (its step's key and the call's
//   ordinal in it), so the same call again answers the same file, and its
//   bytes must be the same, all of them: never a prefix of them. A chunk reserved but not
//   stored (its put failed, or the attempt died) is stored by the same
//   call again, or swept with its file.
// - A file outliving its run's retention: its run's details going marks
//   it deleted in the same batch (retention.ts), and `sweepRunFiles`
//   deletes its chunks, then its row, retrying what R2 refused on the
//   next clock run. A file never finished is swept a day after it opened.
//   A deleted file's chunks are swept only after `sweepGraceMs`, longer
//   than any attempt, so a write under way finishes its put first; a put
//   that still lands after its chunk went deletes its object again
//   (`store`), so no object outlives every record.
// - A stale attempt writing: a call checks that its attempt still holds
//   its lease (`requireHolds`) as it starts, and a write again before it
//   reserves a piece's bytes, before each put, and before it seals or
//   deletes a file; a delete again before it marks the file deleted.
// - Bytes that aren't what their type says: finishing checks the type
//   against the bytes (a binary type by its signature, a text type as
//   UTF-8 with no NUL and no signature) and the whole file's SHA-256; a
//   file that fails is deleted. Core itself parses nothing else of a file.
// - A PDF built to take over, exhaust or stall its parser: it is parsed
//   only by core's extractor (files/extract.ts), in a sandbox with no
//   network and no bindings, its CPU time and its answer bounded. What
//   comes back is data, as a text file's text is. A scan has no text and
//   is refused (`upload.no_text`), never answered as an empty read; no
//   model reads it.
// - PDFs read at once filling core's memory: at most `extractionsAtOnce`
//   are held in an isolate, one a run's, each taken into memory only in its
//   turn (`pdfSlots`). One whose turn doesn't come is `file.read_busy`,
//   which the step tries again. A retry extracts again; a replay answers
//   the text the step recorded.
// - Size and cost: each limit (`runFileLimits`) is checked in the same
//   statement that reserves a chunk, before its bytes reach R2, so two
//   writes at once can't both take the last of a limit. One step's call
//   moves at most `callBytes`, within the step payload and the attempt's
//   32 calls.
// - The audit log, kept longer than a run's details, holding a file's
//   name: receipts carry the file's ID, type, size and SHA-256, never its
//   name or content. A tiny file's SHA-256 can be guessed from a short
//   list of likely contents, so a receipt's digest says as much of such a
//   file as its content would; the audit log is read by admins only.
// - Typing by signature only: a binary type's bytes are checked by their
//   first bytes alone, so a polyglot file passes; a download serves one
//   only as an attachment, under `nosniff` (run-file-downloads.ts).

/**
 * What a workflow's step asks of its run's files
 * (`ctx.files.<alias>.<action>`): a file's text read whole, a text file
 * written whole, the run's files listed, a finished one deleted.
 */
export type FilesCallOperation = FilesAction;

const utf8 = new TextEncoder();
const decodedText = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);

// A Word or Excel document is named with its extension, never another's.
const keptFileSchema = z
  .strictObject({ name: runFileNameSchema, type: runFileTypeSchema })
  .refine(({ name, type }) => runFileNameFits(name, type));

const textTypeSchema = runFileTypeSchema
  .refine((type) => runFileTextTypes.has(type))
  // The types it takes, for its JSON Schema, which holds no refinement.
  .meta({ enum: [...runFileTextTypes] });

/**
 * The largest file of `type` a step reads: text as one call moves it, a
 * PDF as the extractor takes it, and none of any other type.
 */
const readableBytes = (type: RunFileType): number => {
  if (runFileTextTypes.has(type)) {
    return runFileLimits.callBytes;
  }
  return type === uploadTypes.pdf ? uploadMaxBytes : 0;
};

const argumentSchemas = {
  read: z.strictObject({ file: runFileIdSchema }),
  list: z.strictObject({}),
  delete: z.strictObject({ file: runFileIdSchema }),
  // Text of a text type, named as that type's file is.
  write: z
    .strictObject({
      name: runFileNameSchema,
      type: textTypeSchema,
      text: z
        .string()
        .min(1)
        .refine((text) => utf8.encode(text).length <= runFileLimits.callBytes),
    })
    .refine(({ name, type }) => runFileNameFits(name, type)),
} as const satisfies Readonly<Record<FilesCallOperation, z.ZodType>>;

// A list may include binary files kept by a connector. A step itself
// writes only text, and reads only what has text (`readableBytes`).
const fileMetadataSchema = keptFileSchema.safeExtend({
  size: z.int().min(0).max(runFileLimits.fileBytes),
  sha256: sha256Schema,
});

const fileRefSchema = fileMetadataSchema.safeExtend({
  file: runFileIdSchema,
}) satisfies z.ZodType<RunFileRef>;

// A read uses the requested ID, even when given a complete reference.
const readRefSchema = fileMetadataSchema
  .safeExtend({ file: runFileIdSchema.optional() })
  .refine(
    ({ type, size }) =>
      size <= readableBytes(type) && (runFileTextTypes.has(type) || size > 0)
  );

/** What a step's file actions answer, as `callFiles` makes each. */
const answerSchemas = {
  read: z.strictObject({ file: fileRefSchema, text: z.string() }),
  write: fileRefSchema,
  list: z.array(fileRefSchema),
  delete: z.null(),
} as const satisfies Readonly<Record<FilesCallOperation, z.ZodType>>;

/** What a file action takes and answers, as JSON Schema, for a step's builder. */
export const filesActionSchemas = (operation: FilesCallOperation) => {
  const { $schema: _input, ...input } = z.toJSONSchema(
    argumentSchemas[operation]
  );
  const { $schema: _output, ...output } = z.toJSONSchema(
    answerSchemas[operation]
  );
  return { input, output, readOnly: ["read", "list"].includes(operation) };
};

const filesFixtureSchema = z
  .strictObject({
    read: z.strictObject({ file: readRefSchema, text: z.string() }),
    write: z.null(),
    list: z.array(fileRefSchema).max(runFileLimits.runFiles),
    delete: z.null(),
  } satisfies Record<FilesCallOperation, z.ZodType>)
  .partial();

/** The run a files call is made for, and the effect it is. */
export interface FilesCaller {
  readonly runId: string;
  readonly workflowId: string;
  /** The call's effect key: its step's key and the call's ordinal in it. */
  readonly effectKey: string;
  /** Throws unless the call's attempt still holds its lease. */
  readonly requireHolds: () => void;
}

/** What a files call answers, and what its receipt says of the file. */
export interface FilesAnswer {
  readonly output: Json;
  readonly detail: Readonly<Record<string, string | number>>;
}

/** The step an effect key is of: its key without the call's ordinal. */
const stepOf = (effectKey: string): string =>
  effectKey.slice(0, Math.max(0, effectKey.lastIndexOf(":")));

const notFound = () => fileErrors.create("file.not_found");

/**
 * A subquery for the bytes of a run's live files (not deleted), the run
 * named by the statement's parameter `parameter` (`?7`, say): what its
 * 100 MB holds. A deleted file's bytes are back at once, though its
 * chunks stay in R2 until the sweep takes them.
 */
export const runLiveBytes = (parameter: `?${number}`): string =>
  `(SELECT coalesce(sum(size), 0) FROM workflow_run_files WHERE run_id = ${parameter} AND state <> 'deleted')`;

/**
 * A subquery for the bytes of a workflow's live run files (not deleted),
 * the workflow named by parameter `parameter`: what its 5 GB holds
 * (`runFileLimits.workflowBytes`, GRA-950). Counted as the run's are.
 */
export const workflowLiveBytes = (parameter: `?${number}`): string =>
  `(SELECT coalesce(sum(size), 0) FROM workflow_run_files WHERE workflow_resource_id = ${parameter} AND state <> 'deleted')`;

type FileRow = typeof workflowRunFiles.$inferSelect;

/** A finished file, as its run's actions hand it on. */
const refOf = (row: FileRow): RunFileRef => ({
  file: row.id,
  name: row.name,
  type: runFileTypeSchema.parse(row.type),
  size: row.size,
  sha256: row.sha256 ?? "",
});

const refJson = (row: FileRow): Json => ({ ...refOf(row) });

/** What a receipt says of `row`: never its name. */
const detailOf = (row: FileRow): Record<string, string | number> => ({
  file: row.id,
  type: row.type,
  size: row.size,
  ...(row.sha256 === null ? {} : { sha256: row.sha256 }),
});

/**
 * File `id` of `caller`'s run, unless deleted (`withDeleted` includes
 * those not yet swept); nothing for any other.
 */
const fileOf = async (
  env: Env,
  caller: FilesCaller,
  id: string,
  withDeleted = false
): Promise<FileRow | undefined> => {
  const row = await drizzle(env.DB)
    .select()
    .from(workflowRunFiles)
    .where(
      and(
        eq(workflowRunFiles.id, id),
        eq(workflowRunFiles.runId, caller.runId),
        withDeleted ? undefined : ne(workflowRunFiles.state, "deleted")
      )
    )
    .get();
  return row ?? undefined;
};

/**
 * Refuses `row` unless `caller`'s step opened it and still writes it: only
 * `keepFile` writes, under its own call's keys, so this never refuses it;
 * kept as a defence, should anything name another's file to write.
 */
const requireWriter = (row: FileRow, caller: FilesCaller): void => {
  if (row.state !== "writing" || row.openedBy !== stepOf(caller.effectKey)) {
    throw runFileErrors.create("file.not_writable");
  }
};

/** Opens a file of the run for the calling task to write. */
const open = async (
  env: Env,
  caller: FilesCaller,
  args: z.infer<typeof keptFileSchema>
): Promise<FilesAnswer> => {
  const db = drizzle(env.DB);
  const opened = async () =>
    await db
      .select()
      .from(workflowRunFiles)
      .where(eq(workflowRunFiles.openKey, caller.effectKey))
      .get();
  const id = crypto.randomUUID();
  // The run's limits checked as the row goes in, so two opens at once
  // can't both take the last place; opening again with the same effect
  // key inserts nothing and answers the file it opened.
  const inserted = await env.DB.prepare(
    `INSERT INTO workflow_run_files
      (id, run_id, workflow_resource_id, opened_by, open_key, name, type, size, state, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 'writing', ?8
    WHERE (SELECT count(*) FROM workflow_run_files
        WHERE run_id = ?2 AND state <> 'deleted') < ?9
      AND (SELECT count(*) FROM workflow_run_files
        WHERE run_id = ?2 AND state = 'writing') < ?10
    ON CONFLICT(open_key) DO NOTHING`
  )
    .bind(
      id,
      caller.runId,
      caller.workflowId,
      stepOf(caller.effectKey),
      caller.effectKey,
      args.name,
      args.type,
      Date.now(),
      runFileLimits.runFiles,
      runFileLimits.openWrites
    )
    .run();
  const row = await opened();
  if (row !== undefined && row.runId === caller.runId) {
    // The same open again must ask for the same file.
    if (row.name !== args.name || row.type !== args.type) {
      throw workflowResourceErrors.create("workflow.call_invalid");
    }
    return { output: { file: row.id }, detail: detailOf(row) };
  }
  if (inserted.meta.changes > 0 || row !== undefined) {
    throw notFound();
  }
  const writing = await env.DB.prepare(
    "SELECT count(*) AS count FROM workflow_run_files WHERE run_id = ? AND state = 'writing'"
  )
    .bind(caller.runId)
    .first<{ count: number }>();
  throw (writing?.count ?? 0) >= runFileLimits.openWrites
    ? runFileErrors.create("file.writes_open")
    : runFileErrors.create("file.run_full");
};

/** Why reserving `bytes` more for `row` was refused: the limit it passes. */
const limitPassed = async (
  env: Env,
  caller: FilesCaller,
  row: FileRow,
  bytes: number
): Promise<Error> => {
  if (row.size + bytes > runFileLimits.fileBytes) {
    return runFileErrors.create("file.run_too_large");
  }
  const run = await env.DB.prepare(`SELECT ${runLiveBytes("?1")} AS bytes`)
    .bind(caller.runId)
    .first<{ bytes: number }>();
  if ((run?.bytes ?? 0) + bytes > runFileLimits.runBytes) {
    return runFileErrors.create("file.run_full");
  }
  return runFileErrors.create("file.workflow_quota");
};

/**
 * Stores a reserved chunk's bytes, once its reservation is kept, while
 * the attempt still holds. A chunk is marked stored only while its file
 * isn't deleted: one deleted while its put was under way (and maybe
 * swept, its object deleted before the put landed) has its object
 * deleted again, so no object outlives its record.
 */
const store = async (
  env: Env,
  caller: FilesCaller,
  key: string,
  bytes: Uint8Array,
  sha256: string
): Promise<void> => {
  caller.requireHolds();
  await env.FILES.put(key, bytes, { sha256 });
  const kept = await drizzle(env.DB)
    .update(workflowRunFileChunks)
    .set({ stored: true })
    .where(
      and(
        eq(workflowRunFileChunks.key, key),
        sql`(SELECT ${workflowRunFiles.state} FROM ${workflowRunFiles}
          WHERE ${workflowRunFiles.id} = ${workflowRunFileChunks.fileId}) <> 'deleted'`
      )
    )
    .run();
  if (kept.meta.changes === 0) {
    await env.FILES.delete(key);
    throw notFound();
  }
};

/**
 * The same append again (its effect key's): stored once, under the chunk
 * it reserved, whatever came of the first; its bytes must be the same.
 */
const appendedAgain = async (
  env: Env,
  caller: FilesCaller,
  row: FileRow,
  chunk: typeof workflowRunFileChunks.$inferSelect,
  bytes: Uint8Array,
  sha256: string
): Promise<FilesAnswer> => {
  if (chunk.fileId !== row.id || chunk.sha256 !== sha256) {
    throw workflowResourceErrors.create("workflow.call_invalid");
  }
  // Deleted since, as the same attempt's later call may have: what the
  // append answered stands, and none of its bytes are stored again.
  if (row.state === "deleted") {
    return {
      output: { size: row.size },
      detail: { ...detailOf(row), size: row.size },
    };
  }
  if (!chunk.stored) {
    await store(env, caller, chunk.key, bytes, sha256);
  }
  const now = await drizzle(env.DB)
    .select({ size: workflowRunFiles.size })
    .from(workflowRunFiles)
    .where(eq(workflowRunFiles.id, row.id))
    .get();
  return {
    output: { size: now?.size ?? row.size },
    detail: { ...detailOf(row), size: now?.size ?? row.size },
  };
};

/** Adds `bytes`, at most `callBytes`, to a file the calling task writes. */
const append = async (
  env: Env,
  caller: FilesCaller,
  args: { readonly file: string; readonly bytes: Uint8Array }
): Promise<FilesAnswer> => {
  const { bytes } = args;
  const db = drizzle(env.DB);
  const earlier = await db
    .select()
    .from(workflowRunFileChunks)
    .where(eq(workflowRunFileChunks.appendKey, caller.effectKey))
    .get();
  // A deleted file is found only by the append that already went in.
  const row = await fileOf(env, caller, args.file, earlier !== undefined);
  if (row === undefined) {
    throw notFound();
  }
  const sha256 = await sha256HexOfBytes(bytes);
  // The same append again answers what the first did, even once its file
  // is finished or deleted: its effect key is its own task's, so no other
  // writes so.
  if (earlier !== undefined) {
    return await appendedAgain(env, caller, row, earlier, bytes, sha256);
  }
  requireWriter(row, caller);
  const key = `run-files/${caller.runId}/${row.id}/${crypto.randomUUID()}`;
  // Reserved against every limit in the statement that adds it, before
  // its bytes reach R2; the file's size follows in the same batch. The
  // lease again first: the reads above may have outlasted it.
  caller.requireHolds();
  const [reserved] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO workflow_run_file_chunks
        (file_id, "index", key, append_key, size, sha256, stored)
      SELECT ?1,
        (SELECT coalesce(max("index") + 1, 0) FROM workflow_run_file_chunks WHERE file_id = ?1),
        ?2, ?3, ?4, ?5, 0
      WHERE (SELECT state FROM workflow_run_files WHERE id = ?1) = 'writing'
        AND (SELECT size FROM workflow_run_files WHERE id = ?1) + ?4 <= ?6
        AND ${runLiveBytes("?7")} + ?4 <= ?8
        AND ${workflowLiveBytes("?9")} + ?4 <= ?10
      ON CONFLICT(append_key) DO NOTHING`
    ).bind(
      row.id,
      key,
      caller.effectKey,
      bytes.length,
      sha256,
      runFileLimits.fileBytes,
      caller.runId,
      runFileLimits.runBytes,
      caller.workflowId,
      runFileLimits.workflowBytes
    ),
    env.DB.prepare(
      "UPDATE workflow_run_files SET size = size + ?1 WHERE id = ?2 AND changes() > 0"
    ).bind(bytes.length, row.id),
  ]);
  if ((reserved?.meta.changes ?? 0) === 0) {
    const raced = await db
      .select()
      .from(workflowRunFileChunks)
      .where(eq(workflowRunFileChunks.appendKey, caller.effectKey))
      .get();
    if (raced === undefined) {
      throw await limitPassed(env, caller, row, bytes.length);
    }
    // The same append, made at once by another of the attempt's calls:
    // stored once, under the chunk it reserved.
    return await appendedAgain(env, caller, row, raced, bytes, sha256);
  }
  await store(env, caller, key, bytes, sha256);
  return {
    output: { size: row.size + bytes.length },
    detail: { ...detailOf(row), size: row.size + bytes.length },
  };
};

/** The bytes a text file's must be: UTF-8 with no NUL. */
const textOf = (decoder: TextDecoder, bytes: Uint8Array): boolean => {
  try {
    return !decoder.decode(bytes, { stream: true }).includes("\0");
  } catch {
    return false;
  }
};

/** Whether all of `bytes` are what a text file's must be (`textOf`). */
export const isRunFileText = (bytes: Uint8Array): boolean => {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  if (!textOf(decoder, bytes)) {
    return false;
  }
  try {
    decoder.decode();
    return true;
  } catch {
    return false;
  }
};

/**
 * What finishing `row` answers when it needs no finishing: one finished,
 * then perhaps deleted (as the same attempt's later call may have), is
 * answered as finished; one deleted unfinished is gone. Nothing for one
 * still being written.
 */
const finishedBefore = (row: FileRow): FilesAnswer | undefined => {
  if (
    row.state === "done" ||
    (row.state === "deleted" && row.sha256 !== null)
  ) {
    return { output: refJson(row), detail: detailOf(row) };
  }
  if (row.state === "deleted") {
    throw notFound();
  }
  return undefined;
};

/**
 * Finishes a file the calling task wrote: its bytes checked against its
 * type and hashed, all of them, as stored.
 */
const finish = async (
  env: Env,
  caller: FilesCaller,
  args: { readonly file: string }
): Promise<FilesAnswer> => {
  const db = drizzle(env.DB);
  const row = await fileOf(env, caller, args.file, true);
  if (row === undefined) {
    throw notFound();
  }
  const before = finishedBefore(row);
  if (before !== undefined) {
    return before;
  }
  requireWriter(row, caller);
  const chunks = await db
    .select()
    .from(workflowRunFileChunks)
    .where(eq(workflowRunFileChunks.fileId, row.id))
    .orderBy(asc(workflowRunFileChunks.index));
  if (chunks.some((chunk, at) => !chunk.stored || chunk.index !== at)) {
    throw fileErrors.create("file.incomplete");
  }
  const type: RunFileType = runFileTypeSchema.parse(row.type);
  const text = runFileTextTypes.has(type);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const digest = new crypto.DigestStream("SHA-256");
  const writer = digest.getWriter();
  const head = new Uint8Array(16);
  let headLength = 0;
  let readable = true;
  let size = 0;
  for (const chunk of chunks) {
    // oxlint-disable-next-line no-await-in-loop -- in order: the hash is of the bytes as they follow
    const object = await env.FILES.get(chunk.key);
    if (object === null) {
      throw fileErrors.create("file.incomplete");
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    const bytes = new Uint8Array(await object.arrayBuffer());
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    await writer.write(bytes);
    size += bytes.length;
    if (headLength < head.length) {
      const taken = bytes.subarray(0, head.length - headLength);
      head.set(taken, headLength);
      headLength += taken.length;
    }
    readable &&= !text || textOf(decoder, bytes);
  }
  await writer.close();
  const sha256 = toHex(new Uint8Array(await digest.digest));
  if (text && readable) {
    try {
      decoder.decode();
    } catch {
      readable = false;
    }
  }
  const shown =
    readable &&
    size === row.size &&
    (text || size > 0) &&
    runFileTypeOfBytes(head.subarray(0, headLength), type);
  const now = new Date();
  if (!shown) {
    // Not what it says it is: gone, so it holds no place in the limits.
    // The lease again first: hashing every chunk may have outlasted it.
    caller.requireHolds();
    await db
      .update(workflowRunFiles)
      .set({ state: "deleted", deletedAt: now })
      .where(
        and(
          eq(workflowRunFiles.id, row.id),
          eq(workflowRunFiles.state, "writing")
        )
      );
    throw fileErrors.create("file.content_mismatch");
  }
  // Only the file as hashed: no append can have grown it since. The lease
  // again first: hashing every chunk may have outlasted it.
  caller.requireHolds();
  const finished = await db
    .update(workflowRunFiles)
    .set({ state: "done", sha256, finishedAt: now })
    .where(
      and(
        eq(workflowRunFiles.id, row.id),
        eq(workflowRunFiles.state, "writing"),
        eq(workflowRunFiles.size, row.size)
      )
    )
    .run();
  if (finished.meta.changes === 0) {
    const current = await fileOf(env, caller, row.id);
    if (current?.state === "done") {
      return { output: refJson(current), detail: detailOf(current) };
    }
    throw fileErrors.create("file.incomplete");
  }
  const done = { ...row, state: "done" as const, sha256, finishedAt: now };
  return { output: refJson(done), detail: detailOf(done) };
};

/** All the bytes of a finished file, whole, as stored and as hashed. */
const wholeFile = async (
  env: Env,
  row: FileRow
): Promise<Uint8Array<ArrayBuffer>> => {
  const chunks = await drizzle(env.DB)
    .select()
    .from(workflowRunFileChunks)
    .where(eq(workflowRunFileChunks.fileId, row.id))
    .orderBy(asc(workflowRunFileChunks.index));
  const bytes = new Uint8Array(row.size);
  let at = 0;
  for (const chunk of chunks) {
    // oxlint-disable-next-line no-await-in-loop -- in order: each part follows the last
    const object = await env.FILES.get(chunk.key);
    if (object === null || at + chunk.size > bytes.length) {
      throw fileErrors.create("file.incomplete");
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    const part = new Uint8Array(await object.arrayBuffer());
    if (part.length !== chunk.size) {
      throw fileErrors.create("file.incomplete");
    }
    bytes.set(part, at);
    at += part.length;
  }
  // Exactly what was finished: its size and its digest, read again, so a
  // chunk that is not what it was when the file was sealed is never sent.
  if (at !== row.size || (await sha256HexOfBytes(bytes)) !== row.sha256) {
    throw fileErrors.create("file.incomplete");
  }
  return bytes;
};

/** Turns at holding a PDF in memory, each at most as long as an attempt. */
const pdfSlots = new LoadSlots(
  extractionsAtOnce,
  platformLimits.workflowAttemptWallMs
);

/** `caller`'s turn at holding a PDF, one at a time for its run. */
const pdfTurn = async (caller: FilesCaller): Promise<Slot> => {
  const wait = deadline(extractionTurnWaitMs);
  try {
    return await pdfSlots.take(caller.runId, wait.signal);
  } catch {
    throw runFileErrors.create("file.read_busy");
  } finally {
    wait.clear();
  }
};

/** Why the extractor gave no text of a PDF, as its step fails with it. */
const pdfFailure = (error: unknown): Error => {
  if (error instanceof ExtractorUnavailableError) {
    return runFileErrors.create("file.read_busy");
  }
  if (uploadErrors.codeOf(error) === "upload.text_too_large") {
    return runFileErrors.create("file.not_readable");
  }
  if (isExpectedError(error)) {
    return error;
  }
  // The error's name only: a parser's message may quote the file.
  log.warn("workflow.file_unreadable", {
    errorName: error instanceof Error ? error.name : typeof error,
  });
  return uploadErrors.create("upload.unreadable");
};

/**
 * The text of `row`, a PDF of the run, as Markdown with a heading for each
 * page. One with no text, as a scan has none, is `upload.no_text`.
 */
const pdfText = async (
  env: Env,
  caller: FilesCaller,
  row: FileRow
): Promise<string> => {
  const turn = await pdfTurn(caller);
  try {
    // The wait may have outlasted the attempt: nothing is read for it then.
    caller.requireHolds();
    const bytes = await wholeFile(env, row);
    let markdown: string;
    try {
      ({ markdown } = await localExtractor(env)({
        name: row.name,
        mediaType: uploadTypes.pdf,
        bytes,
      }));
    } catch (error) {
      throw pdfFailure(error);
    }
    if (!hasText(markdown)) {
      throw uploadErrors.create("upload.no_text");
    }
    // A PDF's text may hold half a surrogate pair, which UTF-8 can't.
    return markdown.toWellFormed();
  } finally {
    turn.giveBack();
  }
};

/**
 * A finished file of the run, read whole: its reference and its text, a
 * text file's exactly as it is and a PDF's as extracted (`pdfText`). One
 * still being written is `file.not_finished`; one of another type, too
 * large (`readableBytes`) or with more text than a step records is
 * `file.not_readable`; one that isn't the run's, `file.not_found`; one
 * whose stored bytes are no longer what it was finished with,
 * `file.incomplete`.
 */
const read = async (
  env: Env,
  caller: FilesCaller,
  args: z.infer<typeof argumentSchemas.read>
): Promise<FilesAnswer> => {
  const row = await fileOf(env, caller, args.file);
  if (row === undefined) {
    throw notFound();
  }
  if (row.state !== "done") {
    throw runFileErrors.create("file.not_finished");
  }
  const type = runFileTypeSchema.safeParse(row.type);
  if (!type.success || row.size > readableBytes(type.data)) {
    throw runFileErrors.create("file.not_readable");
  }
  const text = runFileTextTypes.has(type.data)
    ? decodedText(await wholeFile(env, row))
    : await pdfText(env, caller, row);
  const output = { file: refJson(row), text };
  // As the step records it: JSON, its text escaped, within a step's
  // payload, which escaping can take a text of `callBytes` past.
  if (
    utf8.encode(JSON.stringify(output)).length > platformLimits.stepPayloadBytes
  ) {
    throw runFileErrors.create("file.not_readable");
  }
  return { output, detail: detailOf(row) };
};

/** The run's finished files, oldest first. */
const list = async (env: Env, caller: FilesCaller): Promise<FilesAnswer> => {
  const rows = await drizzle(env.DB)
    .select()
    .from(workflowRunFiles)
    .where(
      and(
        eq(workflowRunFiles.runId, caller.runId),
        eq(workflowRunFiles.state, "done")
      )
    )
    .orderBy(asc(workflowRunFiles.createdAt), asc(workflowRunFiles.id));
  return { output: rows.map((row) => refJson(row)), detail: {} };
};

/**
 * Deletes a finished file of the run: its chunks go with the next sweep.
 * Never one a task is still writing (`file.not_finished`).
 */
const remove = async (
  env: Env,
  caller: FilesCaller,
  args: z.infer<typeof argumentSchemas.delete>
): Promise<FilesAnswer> => {
  const row = await fileOf(env, caller, args.file, true);
  if (row === undefined) {
    throw notFound();
  }
  // Deleted already, by this call's first attempt or another: done.
  if (row.state === "deleted") {
    return { output: null, detail: detailOf(row) };
  }
  if (row.state !== "done") {
    throw runFileErrors.create("file.not_finished");
  }
  caller.requireHolds();
  await drizzle(env.DB)
    .update(workflowRunFiles)
    .set({ state: "deleted", deletedAt: new Date() })
    .where(
      and(
        eq(workflowRunFiles.id, row.id),
        eq(workflowRunFiles.runId, caller.runId)
      )
    );
  return { output: null, detail: detailOf(row) };
};

/** `args` as `schema` has them, or the call refused as invalid. */
const parsed = <Schema extends z.ZodType>(
  schema: Schema,
  args: Json
): z.output<Schema> => {
  const result = schema.safeParse(args);
  if (!result.success) {
    throw workflowResourceErrors.create("workflow.call_invalid");
  }
  return result.data;
};

/**
 * The ID a test run's stand-in for the file its call `key` keeps has: a
 * UUID, as every run file's is, so a later step's files call names it as
 * it would a real one, made from the call's own key, so the same call
 * again (a replay, a retry) answers the same ID. No file has it: a test
 * run keeps none, and its files calls are answered from its fixtures.
 */
export const candidateFileId = async (key: string): Promise<string> => {
  const hex = await sha256Hex(`candidate-file:${key}`);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

const validTextFile = (bytes: Uint8Array, type: RunFileType): boolean =>
  isRunFileText(bytes) && runFileTypeOfBytes(bytes, type);

/** Whether a read's `text` is all of the text file `file` describes. */
const describesText = async (
  file: z.infer<typeof readRefSchema>,
  text: string
): Promise<boolean> => {
  const bytes = utf8.encode(text);
  return (
    bytes.length === file.size &&
    validTextFile(bytes, file.type) &&
    (await sha256HexOfBytes(bytes)) === file.sha256
  );
};

/**
 * Check supplied answers before starting. A text file's size and digest
 * are its text's; a PDF's are of bytes a test doesn't supply, so its text
 * must only be one a real read could answer.
 */
export const requireFilesFixture = async (result: unknown): Promise<void> => {
  const { read: answer } = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    filesFixtureSchema,
    result
  );
  if (answer) {
    const { file, text } = answer;
    if (
      !text.isWellFormed() ||
      !(runFileTextTypes.has(file.type)
        ? await describesText(file, text)
        : hasText(text))
    ) {
      throw workflowResourceErrors.create("workflow.resource_invalid");
    }
  }
};

const writeFileOf = (args: Json) => {
  const { name, type, text } = parsed(argumentSchemas.write, args);
  return { name, type, bytes: utf8.encode(text) };
};

const requiredAnswer = <T>(answer: T | undefined): T => {
  if (answer === undefined) {
    throw workflowResourceErrors.create("workflow.candidate_unfixtured");
  }
  return answer;
};

/**
 * Answer a test call without storage. A read uses the requested ID.
 * Explicit null enables a write or delete. Each write derives its
 * reference from the call and its stable key.
 */
export const candidateFilesAnswer = async (
  operation: FilesCallOperation,
  args: Json,
  fixture: Json,
  key: string
): Promise<Json> => {
  const answers = parsed(filesFixtureSchema, fixture);
  switch (operation) {
    case "read": {
      const { file } = parsed(argumentSchemas.read, args);
      const answer = requiredAnswer(answers.read);
      return {
        file: { ...answer.file, file },
        text: decodedText(utf8.encode(answer.text)),
      };
    }
    case "write": {
      const { name, type, bytes } = writeFileOf(args);
      requiredAnswer(answers.write);
      if (!validTextFile(bytes, type)) {
        throw fileErrors.create("file.content_mismatch");
      }
      return {
        file: await candidateFileId(key),
        name,
        type,
        size: bytes.length,
        sha256: await sha256HexOfBytes(bytes),
      };
    }
    case "list":
    case "delete": {
      parsed(argumentSchemas[operation], args);
      return requiredAnswer(answers[operation]);
    }
    default: {
      operation satisfies never;
      throw workflowResourceErrors.create("workflow.call_invalid");
    }
  }
};

/**
 * Keeps `bytes` as a finished file of `caller`'s run, named `name` and of
 * `type`, for a connector read an action or a step asked to have as a
 * file (GRA-886), and for a step's whole write (`write`): opened, written
 * in pieces of `callBytes` and finished, each under a key of the call's
 * own effect key, so the same call again (a replay, a retry) answers the
 * same file, and its bytes must be the same, all of them: never a prefix
 * of them. Every limit, the lease check, the type check against the bytes
 * and the SHA-256 apply to every file kept.
 */
export const keepFile = async (
  env: Env,
  caller: FilesCaller,
  file: { name: string; type: RunFileType; bytes: Uint8Array }
): Promise<FilesAnswer> => {
  // Keys of the call's own: its effect key and a suffix, so the step that
  // opens the file is the one that writes and finishes it.
  const as = (suffix: string): FilesCaller => ({
    ...caller,
    effectKey: `${caller.effectKey}#${suffix}`,
  });
  // The lease checked before each open, piece and finish, so an attempt
  // that went stale while Connect was answering opens, reserves and seals
  // nothing.
  caller.requireHolds();
  // Named with its type's extension: a document typed docx is never
  // kept as `.docm`.
  const opened = await open(
    env,
    as("open"),
    parsed(keptFileSchema, {
      name: runFileNamed(file.name, file.type),
      type: file.type,
    })
  );
  const id = runFileIdSchema.parse(
    z.object({ file: z.string() }).parse(opened.output).file
  );
  for (
    let at = 0, piece = 0;
    at < file.bytes.length;
    at += runFileLimits.callBytes, piece += 1
  ) {
    // An early exit: `append` checks again before it reserves and puts.
    caller.requireHolds();
    // oxlint-disable-next-line no-await-in-loop -- in order: each piece follows the last
    await append(env, as(`piece${String(piece)}`), {
      file: id,
      bytes: file.bytes.subarray(at, at + runFileLimits.callBytes),
    });
  }
  // Every piece above replays only with its own bytes, but a shorter
  // retried read would leave pieces of a longer first attempt after its
  // own: the file must hold exactly these bytes before it is sealed, and
  // a file a first attempt sealed must be of them.
  const written = await fileOf(env, caller, id);
  if (written?.state === "writing" && written.size !== file.bytes.length) {
    throw workflowResourceErrors.create("workflow.call_invalid");
  }
  // An early exit: `finish` checks again before it seals or deletes.
  caller.requireHolds();
  const finished = await finish(env, as("finish"), { file: id });
  const sealed = z.object({ sha256: z.string() }).parse(finished.output);
  if (sealed.sha256 !== (await sha256HexOfBytes(file.bytes))) {
    throw workflowResourceErrors.create("workflow.call_invalid");
  }
  return finished;
};

/**
 * Makes one files call of a workflow's step for `caller`'s run:
 * `operation`, its `args` checked here against that operation's schema,
 * the caller's lease checked first. The sealed table has already decided
 * the operation may be made. A step's whole write (`write`) is kept as a
 * connector's read is (`keepFile`), of text of a text type.
 */
export const callFiles = async (
  env: Env,
  caller: FilesCaller,
  operation: FilesCallOperation,
  args: Json
): Promise<FilesAnswer> => {
  // An early exit: a write or delete checks again before it changes
  // anything; a read or list changes nothing.
  caller.requireHolds();
  switch (operation) {
    case "read": {
      return await read(env, caller, parsed(argumentSchemas.read, args));
    }
    case "write": {
      return await keepFile(env, caller, writeFileOf(args));
    }
    case "list": {
      parsed(argumentSchemas.list, args);
      return await list(env, caller);
    }
    case "delete": {
      return await remove(env, caller, parsed(argumentSchemas.delete, args));
    }
    default: {
      // Never, by its type; an operation of no step is refused all the same.
      operation satisfies never;
      throw workflowResourceErrors.create("workflow.call_invalid");
    }
  }
};

/** A file attached to a write, as its entry, and its bytes. */
export interface AttachedFiles {
  /** The entries an input names the files by (`attachments`). */
  readonly entries: AttachmentEntry[];
  /** The bytes, by SHA-256. */
  readonly bytes: AttachmentBytes;
  /** What the call's receipt says of the files: never a name or content. */
  readonly detail: Readonly<Record<string, string | number>>;
}

/**
 * The files `ids` name of `caller`'s run, to attach to a connector write
 * (GRA-887): each finished (`done`) and not deleted, looked up by its ID
 * *and* the calling run's, so any other run's, or one that isn't there, is
 * `file.not_found`; named once each, within what a write attaches
 * (`attachmentLimits`), checked from the records before any bytes are
 * read. Their name, type, size and SHA-256 are core's own records, never
 * the action's; their bytes are read whole and checked against the digest
 * the file was sealed with.
 */
export const attachRunFiles = async (
  env: Env,
  caller: Pick<FilesCaller, "runId">,
  ids: readonly string[]
): Promise<AttachedFiles> => {
  if (ids.length === 0) {
    return { entries: [], bytes: {}, detail: {} };
  }
  if (ids.length > attachmentLimits.files || new Set(ids).size !== ids.length) {
    throw runFileErrors.create("file.attach_too_large");
  }
  const rows = await drizzle(env.DB)
    .select()
    .from(workflowRunFiles)
    .where(
      and(
        eq(workflowRunFiles.runId, caller.runId),
        ne(workflowRunFiles.state, "deleted"),
        inList(workflowRunFiles.id, [...ids])
      )
    );
  const found = ids.map((id) => rows.find((row) => row.id === id));
  const files = found.map((row) => {
    if (row === undefined) {
      throw notFound();
    }
    if (row.state !== "done" || row.sha256 === null) {
      throw runFileErrors.create("file.not_finished");
    }
    return row;
  });
  if (
    files.some(({ size }) => size > attachmentLimits.fileBytes) ||
    files.reduce((sum, { size }) => sum + size, 0) > attachmentLimits.totalBytes
  ) {
    throw runFileErrors.create("file.attach_too_large");
  }
  const bytes: AttachmentBytes = {};
  for (const row of files) {
    if (row.sha256 !== null && !Object.hasOwn(bytes, row.sha256)) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time: at most a write's worth in memory
      bytes[row.sha256] = await wholeFile(env, row);
    }
  }
  const entries = files.map((row) => ({
    name: row.name,
    type: runFileTypeSchema.parse(row.type),
    size: row.size,
    sha256: row.sha256 ?? "",
  }));
  return {
    entries,
    bytes,
    detail: {
      attachmentCount: files.length,
      ...Object.fromEntries(
        files.map((row, at) => [
          `attachment${String(at)}`,
          `${row.id} ${row.type} ${String(row.size)} ${row.sha256 ?? ""}`,
        ])
      ),
    },
  };
};

/** Most chunks one sweep deletes at a time: R2's bound for one delete. */
const chunksPerDelete = 1000;
/** Most deletes one sweep makes, so a clock run stays bounded. */
const deletesPerSweep = 10;
/**
 * How long a deleted file's chunks stay before the sweep takes them:
 * longer than any attempt, so an append that reserved a chunk before the
 * delete has put its bytes by then.
 */
export const sweepGraceMs = 60 * 60_000;

/**
 * A file a start hands its run (GRA-885): an App's file, as its store
 * recorded it, read by its recorded chunks only.
 */
export interface RunFileSource {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  /** Its recorded chunks, in order: each one's R2 key and SHA-256. */
  readonly chunks: readonly { readonly key: string; readonly sha256: string }[];
}

/** Who opened a start's copies into run `runId`: no task's step key. */
const startOpener = (runId: string): string => `start:${runId}`;

/** Why copying `size` bytes more into run `runId` was refused. */
const startLimitPassed = async (
  env: Env,
  runId: string,
  size: number
): Promise<Error> => {
  const run = await env.DB.prepare(
    "SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes FROM workflow_run_files WHERE run_id = ? AND state <> 'deleted'"
  )
    .bind(runId)
    .first<{ files: number; bytes: number }>();
  return (run?.files ?? 0) >= runFileLimits.runFiles ||
    (run?.bytes ?? 0) + size > runFileLimits.runBytes
    ? runFileErrors.create("file.run_full")
    : runFileErrors.create("file.workflow_quota");
};

/**
 * Copies `source` into run `runId`'s files, as file `slot` of its start,
 * before the start is admitted: its bytes read chunk by chunk, each
 * against its recorded SHA-256, written to the run's own objects, then
 * checked as a finish checks a file (its size, its type by its bytes, its
 * SHA-256 over what was copied). Its row stays `writing`, opened by the
 * start, so no action can write to it and nothing reads it, until the
 * admitting batch marks it done (`startFilesAdmitted`); a start never
 * admitted leaves it to be dropped (`startFilesDropped`) or swept. Every
 * limit is checked as its row goes in, its whole size reserved at once.
 * Its ID, once copied.
 */
export const copyIntoRun = async (
  env: Env,
  target: { readonly runId: string; readonly workflowId: string },
  slot: number,
  source: RunFileSource
): Promise<string> => {
  const type = runFileTypeSchema.safeParse(source.type);
  const name = runFileNameSchema.safeParse(source.name);
  if (!type.success) {
    throw runFileErrors.create("file.run_type_unsupported");
  }
  if (!name.success) {
    throw workflowResourceErrors.create("workflow.call_invalid");
  }
  if (source.size > runFileLimits.fileBytes) {
    throw runFileErrors.create("file.run_too_large");
  }
  const id = crypto.randomUUID();
  const reserved = await env.DB.prepare(
    `INSERT INTO workflow_run_files
      (id, run_id, workflow_resource_id, opened_by, open_key, name, type, size, state, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'writing', ?9
    WHERE (SELECT count(*) FROM workflow_run_files
        WHERE run_id = ?2 AND state <> 'deleted') < ?10
      AND (SELECT coalesce(sum(size), 0) FROM workflow_run_files
        WHERE run_id = ?2 AND state <> 'deleted') + ?8 <= ?11
      AND (SELECT coalesce(sum(size), 0) FROM workflow_run_files
        WHERE workflow_resource_id = ?3 AND state <> 'deleted') + ?8 <= ?12`
  )
    .bind(
      id,
      target.runId,
      target.workflowId,
      startOpener(target.runId),
      `${startOpener(target.runId)}:${slot}`,
      name.data,
      type.data,
      source.size,
      Date.now(),
      runFileLimits.runFiles,
      runFileLimits.runBytes,
      runFileLimits.workflowBytes
    )
    .run();
  if (reserved.meta.changes === 0) {
    throw await startLimitPassed(env, target.runId, source.size);
  }
  const db = drizzle(env.DB);
  const gone = async (error: Error): Promise<never> => {
    await db
      .update(workflowRunFiles)
      .set({ state: "deleted", deletedAt: new Date() })
      .where(eq(workflowRunFiles.id, id));
    throw error;
  };
  const text = runFileTextTypes.has(type.data);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const digest = new crypto.DigestStream("SHA-256");
  const writer = digest.getWriter();
  const head = new Uint8Array(16);
  let headLength = 0;
  let readable = true;
  let size = 0;
  for (const [index, chunk] of source.chunks.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- in order: the hash is of the bytes as they follow
    const object = await env.FILES.get(chunk.key);
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    const bytes = object === null ? null : await object.bytes();
    if (
      bytes === null ||
      // oxlint-disable-next-line no-await-in-loop -- in order, as above
      (await sha256HexOfBytes(bytes)) !== chunk.sha256
    ) {
      // oxlint-disable-next-line no-await-in-loop -- ends the copy
      return await gone(fileErrors.create("file.not_found"));
    }
    const key = `run-files/${target.runId}/${id}/${crypto.randomUUID()}`;
    // Recorded before its object is put, so the sweep finds every object
    // a dropped copy wrote.
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    await db.insert(workflowRunFileChunks).values({
      fileId: id,
      index,
      key,
      appendKey: `${startOpener(target.runId)}:${slot}:${index}`,
      size: bytes.length,
      sha256: chunk.sha256,
      stored: false,
    });
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    await env.FILES.put(key, bytes, { sha256: chunk.sha256 });
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    await db
      .update(workflowRunFileChunks)
      .set({ stored: true })
      .where(eq(workflowRunFileChunks.key, key));
    // oxlint-disable-next-line no-await-in-loop -- in order, as above
    await writer.write(bytes);
    size += bytes.length;
    if (headLength < head.length) {
      const taken = bytes.subarray(0, head.length - headLength);
      head.set(taken, headLength);
      headLength += taken.length;
    }
    readable &&= !text || textOf(decoder, bytes);
  }
  await writer.close();
  const sha256 = toHex(new Uint8Array(await digest.digest));
  if (text && readable) {
    try {
      decoder.decode();
    } catch {
      readable = false;
    }
  }
  const shown =
    readable &&
    size === source.size &&
    (text || size > 0) &&
    runFileTypeOfBytes(head.subarray(0, headLength), type.data);
  if (!shown) {
    return await gone(fileErrors.create("file.content_mismatch"));
  }
  await db
    .update(workflowRunFiles)
    .set({ sha256 })
    .where(eq(workflowRunFiles.id, id));
  return id;
};

/**
 * Marks the files run `runId`'s start copied done, in the batch that
 * admits it, only once `admitted` (its receipt written) holds: until
 * then they are no file of a run.
 */
export const startFilesAdmitted = (
  db: ReturnType<typeof drizzle>,
  runId: string,
  admitted: SQL
) =>
  db
    .update(workflowRunFiles)
    .set({ state: "done", finishedAt: new Date() })
    .where(
      and(
        eq(workflowRunFiles.runId, runId),
        eq(workflowRunFiles.openedBy, startOpener(runId)),
        eq(workflowRunFiles.state, "writing"),
        isNotNull(workflowRunFiles.sha256),
        admitted
      )
    );

/**
 * Drops the files a start copied for run `runId` that it never admitted:
 * deleted, so the sweep takes their chunks.
 */
export const startFilesDropped = async (
  env: Env,
  runId: string
): Promise<void> => {
  await drizzle(env.DB)
    .update(workflowRunFiles)
    .set({ state: "deleted", deletedAt: new Date() })
    .where(
      and(
        eq(workflowRunFiles.runId, runId),
        eq(workflowRunFiles.openedBy, startOpener(runId)),
        eq(workflowRunFiles.state, "writing")
      )
    );
};

/**
 * Marks files of the runs `runIds` deleted: their run's details went
 * (retention.ts), so they go too, in the same batch.
 */
export const runFilesRemoved = (db: ReturnType<typeof drizzle>, runIds: SQL) =>
  db
    .update(workflowRunFiles)
    // Stamped with the real time, never a late alarm's slot, so the
    // grace counts from when the file really went.
    .set({ state: "deleted", deletedAt: new Date() })
    .where(
      and(
        inArray(workflowRunFiles.runId, runIds),
        ne(workflowRunFiles.state, "deleted")
      )
    );

/**
 * Sweeps run files: those never finished a day after they opened are
 * deleted, and the chunks of files deleted longer ago than
 * `sweepGraceMs` go from R2, then their rows. What
 * R2 refuses stays, for the next clock run to try again. `now` is the
 * real time as the sweep runs, never the clock's slot, which a late
 * alarm would make shorten the grace.
 */
export const sweepRunFiles = async (
  env: Env,
  now: Date = new Date()
): Promise<void> => {
  const db = drizzle(env.DB);
  await db
    .update(workflowRunFiles)
    .set({ state: "deleted", deletedAt: now })
    .where(
      and(
        eq(workflowRunFiles.state, "writing"),
        or(
          lt(
            workflowRunFiles.createdAt,
            new Date(now.getTime() - runFileLimits.orphanMs)
          ),
          // A start's copy never admitted: no task will finish it.
          and(
            like(workflowRunFiles.openedBy, "start:%"),
            lt(
              workflowRunFiles.createdAt,
              new Date(now.getTime() - runFileLimits.startOrphanMs)
            )
          )
        )
      )
    );
  const graceEnded = new Date(now.getTime() - sweepGraceMs);
  const due = and(
    eq(workflowRunFiles.state, "deleted"),
    lt(workflowRunFiles.deletedAt, graceEnded)
  );
  for (let round = 0; round < deletesPerSweep; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one bounded delete after another
    const chunks = await db
      .select({ key: workflowRunFileChunks.key })
      .from(workflowRunFileChunks)
      .innerJoin(
        workflowRunFiles,
        eq(workflowRunFiles.id, workflowRunFileChunks.fileId)
      )
      .where(due)
      .limit(chunksPerDelete);
    if (chunks.length === 0) {
      break;
    }
    const keys = chunks.map(({ key }) => key);
    // oxlint-disable-next-line no-await-in-loop -- one bounded delete after another
    await env.FILES.delete(keys);
    // oxlint-disable-next-line no-await-in-loop -- one bounded delete after another
    await db
      .delete(workflowRunFileChunks)
      // As one bound list: D1 binds at most 100 values to a statement.
      .where(inList(workflowRunFileChunks.key, keys));
  }
  await db.delete(workflowRunFiles).where(
    and(
      due,
      sql`NOT EXISTS (SELECT 1 FROM workflow_run_file_chunks AS chunk
          WHERE chunk.file_id = ${workflowRunFiles.id})`
    )
  );
};
