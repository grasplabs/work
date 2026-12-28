import type { ValueSchema } from "@grasp-os/runtime/app";
import {
  declaredBindings,
  readValueSchema,
  schemaHash,
} from "@grasp-os/runtime/host";
import type { AppManifest, FunctionManifest } from "@grasp-os/runtime/host";
import {
  functionArgsMaxBytes,
  functionResultMaxBytes,
  streamProgressMaxBytes,
} from "@grasp-os/shared/function-limits";
import { jsonOf, jsonWithin, functionErrors } from "@grasp-os/shared/functions";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { hostError, fromApp } from "./failures.ts";
import type {
  CheckedTable,
  ValueDescriptorLike,
  Compiled,
} from "./invocation.ts";

// What crosses between a caller and App code (host.ts), held to the App's
// contract as its inspection recorded it, never by App code.

const compiledApps = new WeakMap<AppManifest, Compiled>();

export const schemaOfDescriptor = (
  descriptor: unknown
): ValueSchema<unknown, unknown> => readValueSchema(descriptor);

/** The strict object of `fields`, as a descriptor. */
export const objectOf = (fields: Readonly<Record<string, unknown>>) => ({
  descriptorVersion: 1,
  kind: "object",
  presence: "required",
  nullable: false,
  fields,
});

/** A field's descriptor as a patch checks a value of it: present, no default. */
const presentField = (
  descriptor: ValueDescriptorLike
): Record<string, unknown> => {
  const kept = Object.entries(descriptor).filter(
    ([key]) => key !== "defaultValue" && key !== "presence"
  );
  return Object.fromEntries([...kept, ["presence", "required"]]);
};

/** What the host checks `manifest`'s calls and writes with, derived once. */
export const compiledOf = (manifest: AppManifest): Compiled => {
  const known = compiledApps.get(manifest);
  if (known !== undefined) {
    return known;
  }
  const args = new Map<string, ValueSchema<unknown, unknown>>();
  const returns = new Map<string, ValueSchema<unknown, unknown>>();
  const streams = new Map<string, ValueSchema<unknown, unknown>>();
  for (const [path, fn] of Object.entries(manifest.functions)) {
    args.set(path, schemaOfDescriptor(fn.args));
    // A function that declares no `returns` answers what its handler
    // returns, checked as JSON within the output limit only.
    if (fn.returns !== null) {
      returns.set(path, schemaOfDescriptor(fn.returns));
    }
    if (fn.stream !== null) {
      streams.set(path, schemaOfDescriptor(fn.stream));
    }
  }
  const tables = new Map<string, CheckedTable>();
  for (const [name, table] of Object.entries(manifest.schema.tables)) {
    tables.set(name, {
      readable: table.access.read !== "none",
      writable: table.access.write !== "none",
      fields: table.fields,
      whole: schemaOfDescriptor(objectOf(table.fields)),
      present: new Map(
        Object.entries(table.fields).map(([field, descriptor]) => [
          field,
          schemaOfDescriptor(objectOf({ [field]: presentField(descriptor) })),
        ])
      ),
    });
  }
  const compiled: Compiled = {
    hash: schemaHash(manifest.schema),
    args,
    returns,
    streams,
    tables,
    workflowArgs: new Map(
      declaredBindings(manifest, "workflows").map((declaration) => [
        declaration.alias,
        schemaOfDescriptor(declaration.args),
      ])
    ),
  };
  compiledApps.set(manifest, compiled);
  return compiled;
};

/**
 * Argument issues as a refusal's details carry them to the caller: each
 * one's message and its path as keys and indexes, never a value, the shape
 * the SDK's own refusals have, so a form shows each beside its field.
 */
export const argumentIssues = (
  issues: readonly {
    readonly path?: readonly unknown[];
    readonly message: string;
  }[]
): { message: string; path: (string | number)[] }[] =>
  issues.map(({ path = [], message }) => ({
    message,
    path: path.map((segment) => {
      const key =
        typeof segment === "object" && segment !== null && "key" in segment
          ? segment.key
          : segment;
      return typeof key === "number" ? key : String(key);
    }),
  }));

/** Issues as an error's details say them: `path: message`, never a value. */
export const issuesOf = (
  issues: readonly {
    readonly path?: readonly unknown[];
    readonly message: string;
  }[]
): string[] =>
  issues.map(({ path = [], message }) =>
    path.length === 0 ? message : `${path.map(String).join(".")}: ${message}`
  );

/**
 * `args` as the function's `args` normalize them, read as JSON and bounded:
 * measured as they are read, so input past the limit costs no more than
 * the limit to refuse. The bytes a call carries over the wire, before any
 * of this, are bounded where calls enter core, as text, before they are
 * parsed (`callAppFunction`, functions.ts).
 */
export const admittedArgs = (
  compiled: Compiled,
  fn: FunctionManifest,
  args: unknown
): Json => {
  const read = jsonWithin(args, functionArgsMaxBytes);
  if (read === "too_large") {
    throw functionErrors.create("contract.input_too_large", {
      maxBytes: functionArgsMaxBytes,
    });
  }
  if (read === undefined) {
    throw functionErrors.create("contract.invalid_args", {
      issues: argumentIssues([{ message: "The arguments aren't JSON" }]),
    });
  }
  const schema = compiled.args.get(fn.path);
  const result = schema?.["~standard"].validate(read.json);
  if (result === undefined || result.issues !== undefined) {
    throw functionErrors.create("contract.invalid_args", {
      issues: argumentIssues(result?.issues ?? []),
    });
  }
  const normalized = jsonOf(result.value);
  if (normalized === undefined) {
    throw new Error("A validated value isn't JSON");
  }
  return normalized;
};

/** Whether `value`, what a schema made of `json`, is `json` itself: already in its normalized form. */
export const isNormalForm = (value: unknown, json: Json): boolean => {
  const normalized = jsonOf(value);
  return (
    normalized !== undefined &&
    canonicalJson(normalized) === canonicalJson(json)
  );
};

/**
 * What a handler returned, if its contract allows it exactly: JSON within
 * the public function output limit (`functionResultMaxBytes`) and, where
 * it declares a return, valid and already as the contract normalizes it
 * (no default left out, nothing to trim). The value is App code's: reading it
 * can run its getters, so anything reading it throws becomes
 * `internal.unexpected` (`fromApp`), never an error the caller would take for
 * the host's.
 */
export const checkedReturn = (
  compiled: Compiled,
  fn: FunctionManifest,
  value: unknown
): Json => {
  const read = fromApp(() => jsonWithin(value, functionResultMaxBytes));
  if (read === "too_large") {
    throw hostError(
      functionErrors.create("contract.result_too_large", {
        maxBytes: functionResultMaxBytes,
      })
    );
  }
  if (read === undefined) {
    throw hostError(
      functionErrors.create("contract.invalid_return", {
        issues: ["The value isn't JSON"],
      })
    );
  }
  const { json } = read;
  const schema = compiled.returns.get(fn.path);
  if (schema === undefined) {
    return json;
  }
  const result = schema["~standard"].validate(json);
  if (result.issues !== undefined) {
    throw hostError(
      functionErrors.create("contract.invalid_return", {
        issues: issuesOf(result.issues),
      })
    );
  }
  if (!isNormalForm(result.value, json)) {
    throw hostError(
      functionErrors.create("contract.invalid_return", {
        issues: ["The value isn't in the form its contract normalizes it to"],
      })
    );
  }
  return json;
};

/**
 * A progress snapshot a streaming action emitted, if its `stream`
 * descriptor allows it exactly, as `checkedReturn` reads a return: JSON
 * within `streamProgressMaxBytes`, valid, and already normalized. It
 * arrives over the channel as the channel's own JSON copy, so reading it
 * runs no App code. Refused as the expected error the channel raises to
 * App code, which `ctx.emit` rejects with.
 */
export const checkedProgress = (
  compiled: Compiled,
  fn: FunctionManifest,
  value: unknown
): Json => {
  const read = jsonWithin(value, streamProgressMaxBytes);
  if (read === "too_large") {
    throw functionErrors.create("contract.progress_too_large", {
      maxBytes: streamProgressMaxBytes,
    });
  }
  const json = read?.json;
  const result =
    json === undefined
      ? undefined
      : compiled.streams.get(fn.path)?.["~standard"].validate(json);
  if (
    json === undefined ||
    result === undefined ||
    result.issues !== undefined
  ) {
    throw functionErrors.create("contract.invalid_progress", {
      issues: issuesOf(result?.issues ?? [{ message: "The value isn't JSON" }]),
    });
  }
  if (!isNormalForm(result.value, json)) {
    throw functionErrors.create("contract.invalid_progress", {
      issues: ["The value isn't in the form its schema normalizes it to"],
    });
  }
  return json;
};
