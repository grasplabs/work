import type { ValueSchema } from "@grasp-os/runtime/app";
import { valueLimits } from "@grasp-os/runtime/host";
import type { FunctionManifest } from "@grasp-os/runtime/host";
import { jsonOf, functionErrors } from "@grasp-os/shared/functions";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { mintRecordId } from "@grasp-os/shared/record-ids";
import {
  readRequestSchema,
  writeRequestSchema,
} from "@grasp-os/shared/store-queries";
import {
  commitMaxWrites,
  dataErrors,
  stagedMaxBytes,
} from "@grasp-os/shared/stores";
import type { StagedWrites, StoreFields } from "@grasp-os/shared/stores";
import type { SubmissionIntent } from "@grasp-os/shared/submissions";

import type { StoreReader } from "../../data-stores/reader.ts";
import { schemaOfDescriptor, objectOf, issuesOf } from "./contract-values.ts";
import type { SensitiveTally, CheckedTable, Run } from "./invocation.ts";
import { bytesOf, entriesOf } from "./json-values.ts";
import { refusingUse, refusedByStore } from "./refused-uses.ts";

// What a function reads and stages in the App's store (host.ts): each
// table by the kind of function and its declared access, each write by its
// schema.

/** Counts what `fn`'s read answered of sensitive tables into `tally`. */
const tallied =
  (tally: SensitiveTally, fn: FunctionManifest) =>
  (sensitive: Readonly<Record<string, number>>): void => {
    for (const [table, rows] of Object.entries(sensitive)) {
      const key = JSON.stringify([fn.path, table]);
      const sofar = tally.get(key);
      tally.set(key, {
        function: fn.path,
        table,
        reads: (sofar?.reads ?? 0) + 1,
        rows: (sofar?.rows ?? 0) + rows,
      });
    }
  };

/**
 * Whether `fn` may `use` table `table` at all: a query and a
 * mutation read a table whose read access isn't `none`, a mutation writes
 * one whose write access isn't, and an action does neither. Who may, and
 * which records, is the store's to decide by the table's access and row
 * rules. A table the schema hasn't is unknown.
 */
const mayUse = (
  run: Run,
  fn: FunctionManifest,
  table: string,
  use: "read" | "write"
): boolean => {
  const checked = run.compiled.tables.get(table);
  if (checked === undefined) {
    throw dataErrors.create("data.unknown_table", { table });
  }
  // A test's own transaction (`t.run`) reads and writes every table.
  if (run.invocation.unrestricted === true) {
    return use === "read" ? fn.kind !== "action" : fn.kind === "mutation";
  }
  return use === "read"
    ? fn.kind !== "action" && checked.readable
    : fn.kind === "mutation" && checked.writable;
};

/**
 * One read for `fn`, if it may read the table, through `reader`,
 * what it answered of sensitive tables counted in `run`'s call.
 */
export const readFor = async (
  run: Run,
  fn: FunctionManifest,
  reader: StoreReader,
  request: unknown
): Promise<unknown> => {
  const read = dataErrors.parse(
    "data.invalid_query",
    readRequestSchema,
    request
  );
  const table = read.kind === "get" ? read.table : read.query.table;
  if (!mayUse(run, fn, table, "read")) {
    // Kept as evidence: with no list per function, a denied table is the
    // only trace of code reaching past what the App's tables allow.
    throw refusingUse(dataErrors.create("data.access_denied", { table }), {
      use: { kind: "table", name: table },
      reason: "request_not_allowed",
    });
  }
  try {
    return await reader.read(read, tallied(run.sensitive, fn));
  } catch (error) {
    // What the store refuses by the table's access and row rules is kept
    // as evidence too (`refusedByStore`).
    throw refusedByStore(run.compiled.tables, error);
  }
};

/** The writes a mutation stages, checked one at a time as App code stages them. */
interface Staging {
  /** When they were staged: the time the records they change are stamped with. */
  readonly stagedAt: number;
  /** The bytes of the writes staged so far, as UTF-8 JSON. */
  readonly bytes: () => number;
  /**
   * Counts an intent the commit carries against the bytes it stages, or
   * refuses it (`mutation.too_large`) without counting it.
   */
  readonly reserve: (intent: Json) => void;
  readonly stage: (request: unknown) => Promise<unknown>;
  /**
   * The first write the host refused to stage, if any: App code may not
   * have waited for it, or may have caught it, but its change set lost a
   * write, so the mutation can't commit as though it hadn't.
   */
  readonly refused: () => Error | undefined;
  /**
   * Remembers a refused write: told by the channel, wherever the write
   * was refused (at its boundary, before staging, included).
   */
  readonly remember: (error: Error) => void;
  readonly preview: () => StagedWrites | undefined;
  readonly writes: () => StagedWrites["writes"];
}

/** Fields a schema normalized, as the store takes them. */
const storeFieldsOf = (value: unknown): StoreFields => {
  const json = jsonOf(value);
  if (!isRecord(json)) {
    throw new Error("Validated fields aren't an object");
  }
  return entriesOf(json);
};

/** `fields` as `schema` normalizes them, or `data.invalid` saying why not. */
const validFields = (
  schema: ValueSchema<unknown, unknown>,
  table: string,
  fields: unknown
): StoreFields => {
  const result = schema["~standard"].validate(fields);
  if (result.issues !== undefined) {
    throw dataErrors.create("data.invalid", {
      table,
      issues: issuesOf(result.issues),
    });
  }
  return storeFieldsOf(result.value);
};

/** The strict object of no fields: each key it is given is one it doesn't have. */
const noFields = schemaOfDescriptor(objectOf({}));

/**
 * The fields a patch sets, each as its table's field's prebuilt schema
 * normalizes it (`CheckedTable.present`), or `data.invalid` saying why
 * not, as the strict object of the fields it names would: an unknown
 * field (a managed one included) first, as a key that object doesn't
 * have, then each named field's issues, in the order the patch names them.
 */
const validPatch = (
  table: CheckedTable,
  name: string,
  fields: Readonly<Record<string, unknown>>
): StoreFields => {
  const keys = Object.keys(fields);
  const unknown = keys.filter((key) => !table.present.has(key));
  const issues: { readonly path?: readonly unknown[]; message: string }[] =
    unknown.length === 0
      ? []
      : [
          ...(noFields["~standard"].validate(
            Object.fromEntries(unknown.map((key) => [key, null]))
          ).issues ?? []),
        ];
  const checked: Record<string, unknown> = {};
  for (const key of keys) {
    if (issues.length >= valueLimits.issues) {
      break;
    }
    const schema = table.present.get(key);
    if (schema === undefined) {
      continue;
    }
    const result = schema["~standard"].validate({ [key]: fields[key] });
    if (result.issues !== undefined) {
      // Exhaustion replaces every earlier issue, matching one whole-object
      // check.
      if (result.issues[0]?.code === "value.too_complex") {
        throw dataErrors.create("data.invalid", {
          table: name,
          issues: issuesOf(result.issues),
        });
      }
      issues.push(...result.issues);
    } else if (issues.length === 0) {
      Object.assign(checked, result.value);
    }
  }
  if (issues.length > 0) {
    throw dataErrors.create("data.invalid", {
      table: name,
      // As many as one check of the whole object would collect.
      issues: issuesOf(issues.slice(0, valueLimits.issues)),
    });
  }
  return storeFieldsOf(checked);
};

/**
 * The intent of `carried` a commit takes: its full one, counted in what
 * `staging` holds, or, past that, its lean one, which a commit's margin
 * past what is staged always holds (a few hundred bytes of its 64 KiB).
 */
export const carriedWithin = (
  staging: Staging,
  carried: { readonly full: SubmissionIntent; readonly lean: SubmissionIntent }
): SubmissionIntent => {
  try {
    staging.reserve({ kind: carried.full.kind, data: carried.full.data });
    return carried.full;
  } catch (error) {
    if (functionErrors.codeOf(error) !== "mutation.too_large") {
      throw error;
    }
    return carried.lean;
  }
};

/** A new staging of `run`'s mutation's writes, at `stagedAt`. */
export const stagingFor = (
  run: Run,
  fn: FunctionManifest,
  stagedAt: number
): Staging => {
  const { compiled } = run;
  const writes: StagedWrites["writes"] = [];
  let staged = 2;
  /**
   * Counts `value`'s bytes as staged, refused (`mutation.too_large`) when
   * they would take what the mutation stages (its writes and the intents
   * its commit carries) past `stagedMaxBytes`, so it always fits its
   * commit, with its result.
   */
  const take = (value: Json): void => {
    const bytes = bytesOf(value) + 1;
    if (staged + bytes > stagedMaxBytes) {
      throw functionErrors.create("mutation.too_large", {
        maxStagedBytes: stagedMaxBytes,
      });
    }
    staged += bytes;
  };
  const push = (write: StagedWrites["writes"][number]): void => {
    take(write);
    writes.push(write);
  };
  let refused: Error | undefined;
  const stage = async (request: unknown): Promise<unknown> => {
    // One refused already fails the mutation: no more is validated or staged.
    if (refused !== undefined) {
      throw refused;
    }
    const write = functionErrors.parse(
      "contract.invalid_write",
      writeRequestSchema,
      request
    );
    const table = compiled.tables.get(write.table);
    if (table === undefined) {
      throw dataErrors.create("data.unknown_table", { table: write.table });
    }
    // Only a mutation writes, and only a table someone may write (any, in
    // a test's own transaction): who may, and which records, the store
    // decides as it commits.
    if (!mayUse(run, fn, write.table, "write")) {
      // Kept as evidence, as a denied read is (`readFor`).
      throw refusingUse(
        dataErrors.create("data.write_denied", { table: write.table }),
        {
          use: { kind: "table", name: write.table },
          reason: "request_not_allowed",
        }
      );
    }
    if (writes.length >= commitMaxWrites) {
      throw dataErrors.create("data.invalid", {
        table: write.table,
        issues: [`A mutation stages at most ${commitMaxWrites} writes`],
      });
    }
    if (write.kind === "insert") {
      const id = mintRecordId(stagedAt);
      push({
        op: "insert",
        table: write.table,
        id,
        fields: validFields(table.whole, write.table, write.fields),
      });
      return await Promise.resolve(id);
    }
    if (write.kind === "replace") {
      push({
        op: "replace",
        table: write.table,
        id: write.id,
        fields: validFields(table.whole, write.table, write.fields),
      });
      return null;
    }
    if (write.kind === "delete") {
      push({ op: "delete", table: write.table, id: write.id });
      return null;
    }
    const fields = validPatch(table, write.table, write.fields);
    const unset = [...new Set(write.unset)];
    for (const name of write.unset) {
      const descriptor = Object.hasOwn(table.fields, name)
        ? table.fields[name]
        : undefined;
      if (
        descriptor?.presence !== "optional" ||
        Object.hasOwn(fields, name) ||
        unset.length !== write.unset.length
      ) {
        throw dataErrors.create("data.invalid", {
          table: write.table,
          issues: [
            `unset: Optional fields only, each once, none the patch also sets`,
          ],
        });
      }
    }
    push({
      op: "patch",
      table: write.table,
      id: write.id,
      fields,
      unset,
    });
    return null;
  };
  return {
    stagedAt,
    bytes: () => staged,
    reserve: take,
    stage,
    refused: () => refused,
    remember: (error: Error) => {
      refused ??= error;
    },
    preview: () =>
      writes.length === 0 ? undefined : { stagedAt, writes: [...writes] },
    writes: () => [...writes],
  };
};
