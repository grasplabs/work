import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { fileErrors } from "@grasp-os/shared/app-files";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import {
  runFileErrors,
  runFileLimits,
  runFileNameSchema,
  runFileTypeSchema,
} from "@grasp-os/shared/run-files";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, eq, isNotNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { workflowRunFileChunks, workflowRunFiles } from "../db/core/schema.ts";
import { allInOrder } from "../platform/in-order.ts";
import { fileChecker, runLiveBytes, workflowLiveBytes } from "./run-files.ts";

// The files a start hands its run (GRA-885): each `file` value (`v.file()`,
// `{ id }`) of a start's input names a file of the App whose page starts
// it, read as the person it acts for may read it now, and copied into the
// run's own files before the start is admitted. The run's input keeps the
// value's shape, `{ id }`, now naming its run file, read through the
// workflow's own `files` binding. Threat note on GRA-885:
//
// - Only an App's page or code hands a run an App's file (`StartFiles`,
//   which apps/functions/start-files.ts builds), and only an email trigger's
//   start its message's attachments (inbound-email.ts, GRA-1363). Any other
//   start holding a `file` value is refused (`file.start_files`): nothing
//   to take it from.
// - Which files, and whether the person may read each, is the App's store
//   to say (`StartFiles.read`), with their roles now: core copies only
//   what that answers, by its recorded chunks.
// - A copy is no run's file until the start is admitted: the admitting
//   batch marks it done, with its audit event, only once the start's
//   receipt is written (`admitted`). A start never admitted drops its
//   copies, or the sweep does.
// - A start's files are copied a few at once (`copiesAtOnce`): each
//   copy's row takes its room in the run and the workflow in the statement
//   that checks it, so copies at once never take more than there is; and a
//   start that fails drops its copies only once none is still being made,
//   so none is left behind.

/**
 * A file a start hands its run (GRA-885): an App's file, as its store
 * recorded it, read by its recorded chunks only.
 */
interface RunFileSource {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  /** Its recorded chunks, in order: each one's R2 key and SHA-256. */
  readonly chunks: readonly { readonly key: string; readonly sha256: string }[];
}

/** Who opened a start's copies into run `runId`: no task's step key. */
const startOpener = (runId: string): string => `start:${runId}`;

/** Why copying `size` bytes more into a run was refused. */
const startLimitPassed = (
  run: { readonly files: number; readonly bytes: number } | undefined,
  size: number
): Error =>
  (run?.files ?? 0) >= runFileLimits.runFiles ||
  (run?.bytes ?? 0) + size > runFileLimits.runBytes
    ? runFileErrors.create("file.run_full")
    : runFileErrors.create("file.workflow_quota");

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
 * Its ID, once copied. `openedAt` is when its row says it was opened,
 * which a run's files are listed by.
 */
export const copyIntoRun = async (
  env: Env,
  target: { readonly runId: string; readonly workflowId: string },
  slot: number,
  source: RunFileSource,
  openedAt = Date.now()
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
  const [reserved, totals] = await env.DB.batch<{
    files: number;
    bytes: number;
  }>([
    env.DB.prepare(
      `INSERT INTO workflow_run_files
        (id, run_id, workflow_resource_id, opened_by, open_key, name, type, size, state, created_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'writing', ?9
      WHERE (SELECT count(*) FROM workflow_run_files
          WHERE run_id = ?2 AND state <> 'deleted') < ?10
        AND ${runLiveBytes("?2")} + ?8 <= ?11
        AND ${workflowLiveBytes("?3")} + ?8 <= ?12`
    ).bind(
      id,
      target.runId,
      target.workflowId,
      startOpener(target.runId),
      `${startOpener(target.runId)}:${slot}`,
      name.data,
      type.data,
      source.size,
      openedAt,
      runFileLimits.runFiles,
      runFileLimits.runBytes,
      runFileLimits.workflowBytes
    ),
    // Read in the same snapshot when the insert took no room, before another
    // concurrent copy of the run can drop its row and change the reason.
    env.DB.prepare(
      `SELECT
        (SELECT count(*) FROM workflow_run_files
          WHERE run_id = ?1 AND state <> 'deleted') AS files,
        ${runLiveBytes("?1")} AS bytes
      WHERE changes() = 0`
    ).bind(target.runId),
  ]);
  if ((reserved?.meta.changes ?? 0) === 0) {
    throw startLimitPassed(totals?.results[0], source.size);
  }
  const db = drizzle(env.DB);
  const gone = async (error: Error): Promise<never> => {
    await db
      .update(workflowRunFiles)
      .set({ state: "deleted", deletedAt: new Date() })
      .where(eq(workflowRunFiles.id, id));
    throw error;
  };
  const checker = fileChecker(type.data);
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
    await checker.add(bytes);
  }
  const { sha256, size, fits } = await checker.end();
  if (!fits || size !== source.size) {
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
const startFilesAdmitted = (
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

/** A file a start may hand its run, as it may be read now: what is copied. */
export interface StartFile extends RunFileSource {
  readonly id: string;
}

/**
 * The files a start may hand its run: an App's, given only for a start an
 * App's page or code makes, acting for the person using it; or a
 * message's attachments, for its email trigger's start (inbound-email.ts).
 */
export interface StartFiles {
  /** File `fileId`, if the person may read it now: `file.not_found` otherwise. */
  readonly read: (fileId: string) => Promise<StartFile>;
  /**
   * The audit event of `file` handed to run `runId` of workflow
   * `workflowId`, written only while `admitted` holds.
   */
  readonly sent: (
    file: StartFile,
    runId: string,
    workflowId: string,
    admitted: SQL
  ) => BatchItem<"sqlite">;
}

type Path = readonly (string | number)[];

type JsonObject = Readonly<Record<string, Json | undefined>>;

// `Array.isArray` doesn't narrow a readonly array type.
const isJsonArray = (value: Json): value is readonly Json[] =>
  Array.isArray(value);

/** `value` as an object, if it is one (not an array, not null). */
const objectOf = (value: Json | undefined): JsonObject | undefined =>
  value === null ||
  value === undefined ||
  typeof value !== "object" ||
  isJsonArray(value)
    ? undefined
    : value;

/** Whether a value under `descriptor` can hold a `file` value anywhere. */
const mayHoldFile = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.kind === "file") {
    return true;
  }
  if (descriptor.kind === "object") {
    return Object.values(descriptor.fields).some(mayHoldFile);
  }
  if (descriptor.kind === "array") {
    return mayHoldFile(descriptor.item);
  }
  if (descriptor.kind === "record") {
    return mayHoldFile(descriptor.value);
  }
  return descriptor.kind === "union" && descriptor.members.some(mayHoldFile);
};

/**
 * Whether a start under `descriptor` can hand its run a file: a `file`
 * value anywhere but under a union, which a start refuses (`fileSlots`).
 */
export const takesStartFiles = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.kind === "file") {
    return true;
  }
  if (descriptor.kind === "object") {
    return Object.values(descriptor.fields).some(takesStartFiles);
  }
  if (descriptor.kind === "array") {
    return takesStartFiles(descriptor.item);
  }
  return descriptor.kind === "record" && takesStartFiles(descriptor.value);
};

/** The `file` values of `value` under `descriptor`: where each is, and its ID. */
export const fileSlots = (
  descriptor: ValueDescriptor,
  value: Json
): { path: Path; id: string }[] => {
  const found: { path: Path; id: string }[] = [];
  const walk = (at: ValueDescriptor, here: Json, path: Path): void => {
    if (at.kind === "file") {
      const id = objectOf(here)?.id;
      if (typeof id === "string") {
        found.push({ path, id });
      }
    } else if (at.kind === "object") {
      const fields = objectOf(here);
      for (const [name, field] of Object.entries(at.fields)) {
        const inner = fields?.[name];
        if (inner !== undefined) {
          walk(field, inner, [...path, name]);
        }
      }
    } else if (at.kind === "array") {
      if (isJsonArray(here)) {
        for (const [index, item] of here.entries()) {
          walk(at.item, item, [...path, index]);
        }
      }
    } else if (at.kind === "record") {
      for (const [key, inner] of Object.entries(objectOf(here) ?? {})) {
        if (inner !== undefined) {
          walk(at.value, inner, [...path, key]);
        }
      }
    } else if (
      at.kind === "union" &&
      at.members.some(mayHoldFile) &&
      here !== null &&
      typeof here === "object"
    ) {
      // Which member a value is, is the checker's to say, not this
      // walk's: a file under a union is never guessed at. A string,
      // number, boolean or null is no file and holds none, whichever
      // member took it.
      throw runFileErrors.create("file.start_files");
    }
  };
  walk(descriptor, value, []);
  return found;
};

/** `value` with the value at `path` replaced by `replacement`. */
const replacedAt = (value: Json, path: Path, replacement: Json): Json => {
  const [first, ...rest] = path;
  if (first === undefined) {
    return replacement;
  }
  if (isJsonArray(value) && typeof first === "number") {
    return value.map((item, index) =>
      index === first ? replacedAt(item, rest, replacement) : item
    );
  }
  const fields = objectOf(value);
  const inner = fields?.[String(first)];
  return fields === undefined || inner === undefined
    ? value
    : { ...fields, [first]: replacedAt(inner, rest, replacement) };
};

/** What a start hands its run: its input as the run reads it, and what admits the copies. */
export interface HandedFiles {
  /** The run's input, canonical JSON: each file value naming its run file. */
  readonly input: string;
  /** The ID its run must be admitted under, when it copied any file. */
  readonly runId: string | undefined;
  /** Run in the admitting batch, while `admitted` holds: the copies done, and audited. */
  readonly admitted: ((admitted: SQL) => BatchItem<"sqlite">[]) | undefined;
}

/**
 * How many of a start's files are copied, or read again, at once. A copy
 * holds one chunk of its file at a time: 1 MiB of an App's file, but all
 * of an email's attachment, which may be nearly the whole message (10 MiB)
 * and be named in several places of the input. So at most 30 MiB, beside
 * the message itself, of the 128 MB a Worker has.
 */
const copiesAtOnce = 3;

/**
 * `each` of `items`, `copiesAtOnce` at once: its answers in their order. A
 * failure begins no more, and is thrown only once all those begun have
 * settled: the first in the order of `items`, as one after another.
 */
const fewAtOnce = async <T, R>(
  items: readonly T[],
  each: (item: T, at: number) => Promise<R>
): Promise<R[]> => {
  const begun: Promise<R>[] = [];
  try {
    return await mapConcurrently(
      [...items.entries()],
      copiesAtOnce,
      async ([at, item]) => {
        const one = each(item, at);
        begun.push(one);
        return await one;
      }
    );
  } catch {
    return await allInOrder(begun);
  }
};

/**
 * Copies the files of `input` (canonical JSON, checked against
 * `descriptor`) into run `runId` of workflow `workflowId`, through
 * `files`: none when it holds none. `file.start_files` when it holds a
 * file but its start has no files to hand (`files` undefined), no run is
 * admitted with it, or it holds more than a start hands its run. The
 * input as it is when it holds none.
 */
export const handFiles = async (
  env: Env,
  descriptor: ValueDescriptor,
  input: string,
  target: {
    readonly runId: string;
    readonly workflowId: string;
  },
  files: StartFiles | undefined
): Promise<HandedFiles> => {
  const value = z.json().parse(JSON.parse(input));
  const slots = fileSlots(descriptor, value);
  if (slots.length === 0) {
    return { input, runId: undefined, admitted: undefined };
  }
  if (files === undefined || slots.length > runFileLimits.startFiles) {
    throw runFileErrors.create("file.start_files");
  }
  let handed: Json = value;
  let copied: readonly StartFile[];
  try {
    const begun = Date.now();
    // Each is read as the person may read it now.
    const copies = await fewAtOnce(slots, async ({ path, id }, slot) => {
      const file = await files.read(id);
      // Opened in the order of the input, whichever is copied first.
      const openedAt = begun + slot;
      const runFile = await copyIntoRun(env, target, slot, file, openedAt);
      return { file, path, runFile };
    });
    for (const { path, runFile } of copies) {
      handed = replacedAt(handed, path, { id: runFile });
    }
    copied = copies.map(({ file }) => file);
    // Read again once all are copied, just before the start is admitted:
    // a file hidden from the person, or a role they lost, during a long
    // copy refuses the start, its copies with it.
    await fewAtOnce(slots, async ({ id }) => await files.read(id));
  } catch (error) {
    // What it copied beside the one it couldn't is no run's either.
    await startFilesDropped(env, target.runId);
    throw error;
  }
  return {
    input: canonicalJson(handed),
    runId: target.runId,
    // Statements of the admitting batch, never run on their own.
    admitted: (admitted) => [
      startFilesAdmitted(drizzle(env.DB), target.runId, admitted),
      ...copied.map((file) =>
        files.sent(file, target.runId, target.workflowId, admitted)
      ),
    ],
  };
};
