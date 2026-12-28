import { declaredBinding } from "@grasp-os/runtime/host";
import type { FunctionManifest } from "@grasp-os/runtime/host";
import { functionErrors } from "@grasp-os/shared/functions";
import { errorFields, log } from "@grasp-os/shared/log";
import { dataErrors } from "@grasp-os/shared/stores";

import type { UseRefusal, Compiled, Run, Capabilities } from "./invocation.ts";

// A use an App wasn't allowed (host.ts), kept as evidence for the audit log.

/**
 * What tells one refused use from another (`Invocation.refusalsKept`):
 * the version of the App it was refused in, as a subscription outlives a
 * publish and the next version's refusal is evidence of its own, and
 * every field of the refusal, all core's own, a name only one of the
 * sealed release's: so a subscription keeps no more of them than its
 * versions have uses.
 */
const refusalKey = (version: number, refusal: UseRefusal): string =>
  JSON.stringify([
    version,
    refusal.function,
    refusal.use.kind,
    refusal.use.name,
    refusal.reason,
    refusal.errorCode,
  ]);

/** What a refusal of a use carries for its evidence (`refusedUses`). */
type RefusedUse = Pick<UseRefusal, "use" | "reason">;

/**
 * The uses refused at the host's admission, by the error each was refused
 * with: what `runHandler` keeps as evidence when that error reaches the
 * channel, whatever wrapped the call.
 */
const refusedUses = new WeakMap<object, RefusedUse>();

/** `error`, noted as the refusal of `refused` (`refusedUses`). */
export const refusingUse = <E extends Error>(
  error: E,
  refused: RefusedUse
): E => {
  refusedUses.set(error, refused);
  return error;
};

/**
 * `error`, noted as the refusal of a table's use when the App's store
 * refused it by the table's access mode or row rules: a read the read
 * mode doesn't admit (`data.access_denied`), a write the write mode
 * doesn't, or one leaving a row its rules don't (`data.write_denied`).
 * Kept as the host's own table denials are (`readFor`, `stage`), through
 * `keepEvidence`, at most once a call (GRA-1652).
 *
 * - Only an error core's own store call threw is noted (`readFor`'s read,
 *   `runMutation`'s commit), by its identity: an error App code makes,
 *   wraps or rethrows with the same code is noted as nothing.
 * - The table is named only when it is one of the sealed release's
 *   (`tables`), as the store's own `details` name it.
 * - A row the rules hide isn't noted: a patch, replacement or deletion of
 *   one is answered as a missing row (`data.conflict`, data-stores/rules.ts).
 *   It is a blind write by an ID that is stale or unguessable, App code
 *   learns nothing by it, and it is an everyday race when a page holds
 *   the ID of a row someone has since moved out of its person's sight.
 * - Rows a read's rules leave out, and related records of a table the
 *   caller can't read (data-stores/queries.ts `relationsOf`), are no refusal:
 *   the read answers without them, and nothing is thrown to note.
 */
export const refusedByStore = (
  tables: Compiled["tables"],
  error: unknown
): unknown => {
  const code = dataErrors.codeOf(error);
  if (
    (code !== "data.access_denied" && code !== "data.write_denied") ||
    !(error instanceof Error)
  ) {
    return error;
  }
  const details = "details" in error ? error.details : undefined;
  const table =
    typeof details === "object" && details !== null && "table" in details
      ? details.table
      : undefined;
  return refusingUse(error, {
    use: {
      kind: "table",
      name: typeof table === "string" && tables.has(table) ? table : null,
    },
    reason: "request_not_allowed",
  });
};

/** `name` when the App's manifest has it in `table`, else null. */
export const sealedName = (
  table: Readonly<Record<string, unknown>> | undefined,
  name: unknown
): string | null =>
  typeof name === "string" && table !== undefined && Object.hasOwn(table, name)
    ? name
    : null;

/** Whether the App declares a workflow under `alias`. */
export const declaresWorkflow = (run: Run, alias: unknown): boolean =>
  declaredBinding(run.app.manifest, alias, "workflows") !== undefined;

/**
 * The use App code asked for under `alias`, refused as one the function's
 * kind can't make or the App doesn't declare: a workflow when the App
 * declares one under it, otherwise a permission, named only when the App's
 * manifest has it.
 */
export const undeclaredUse = (run: Run, alias: unknown): RefusedUse["use"] => ({
  kind: declaresWorkflow(run, alias) ? "workflow" : "permission",
  name: sealedName(run.app.manifest.bindings, alias),
});

/**
 * The longest App code waits to hear of a refused use while its evidence
 * is kept (`keepEvidence`): long enough for an outboxed write, short of
 * holding the call.
 */
const useEvidenceWaitMs = 2000;

/**
 * Keeps the evidence of a use refused at the host's admission
 * (`refusedUses`) as `fn`'s code asked it: the call's first, through
 * `Invocation.refusedUse`, before the refusal reaches App code. For a
 * live query, a refusal its subscription kept already in this version is
 * passed over without taking the call's entry, and one whose keeping
 * rejects is given back to it (`Invocation.refusalsKept`). A failure to
 * keep it is logged; the refusal stands either way.
 */
export const keepEvidence = async (
  run: Run,
  fn: FunctionManifest,
  error: unknown
): Promise<void> => {
  const refused =
    typeof error === "object" && error !== null
      ? refusedUses.get(error)
      : undefined;
  const keep = run.invocation.refusedUse;
  if (refused === undefined || keep === undefined || run.evidence.kept) {
    return;
  }
  const errorCode =
    functionErrors.codeOf(error) ??
    dataErrors.codeOf(error) ??
    "permission.not_allowed";
  const refusal: UseRefusal = { function: fn.path, ...refused, errorCode };
  const { refusalsKept, consumer } = run.invocation;
  const key = refusalKey(consumer.resourceVersion, refusal);
  if (refusalsKept?.has(key) === true) {
    return;
  }
  // Taken before the write, so a read again meanwhile doesn't write it
  // twice; given back if the write rejects, so a later read keeps it. A
  // write that hangs keeps it: it goes on past the wait (`waitUntil`,
  // functions.ts), and a read again would only write it twice.
  refusalsKept?.add(key);
  run.evidence.kept = true;
  const keeping = (async () => {
    try {
      await keep(refusal);
    } catch (keepError) {
      refusalsKept?.delete(key);
      log.error("app.use.audit_failed", {
        requestId: run.invocation.requestId,
        errorCode,
        ...errorFields(keepError),
      });
    }
  })();
  // Waited for no longer than `useEvidenceWaitMs`, nor past the call's
  // deadline: a write still under way then goes on, and App code hears of
  // the refusal, so a hung write never holds the App's call. The deadline
  // alone wouldn't do: the run is stopped there anyway (`runHandler`).
  const waited = Promise.withResolvers<null>();
  const giveUp = setTimeout(
    () => {
      waited.resolve(null);
    },
    Math.max(
      0,
      Math.min(useEvidenceWaitMs, run.invocation.deadline - Date.now())
    )
  );
  try {
    await Promise.race([keeping, waited.promise]);
  } finally {
    clearTimeout(giveUp);
  }
};

/**
 * `capabilities`, its reads, writes, calls and resource requests keeping
 * the evidence of a use refused at the host's admission (`keepEvidence`).
 */
export const keepingEvidence = (
  run: Run,
  fn: FunctionManifest,
  capabilities: Capabilities
): Capabilities => {
  const keeping =
    <Args extends unknown[]>(capability: (...args: Args) => Promise<unknown>) =>
    async (...args: Args): Promise<unknown> => {
      try {
        return await capability(...args);
      } catch (error) {
        await keepEvidence(run, fn, error);
        throw error;
      }
    };
  return {
    ...capabilities,
    ...(capabilities.read === undefined
      ? {}
      : { read: keeping(capabilities.read) }),
    ...(capabilities.write === undefined
      ? {}
      : { write: keeping(capabilities.write) }),
    ...(capabilities.call === undefined
      ? {}
      : { call: keeping(capabilities.call) }),
    ...(capabilities.permission === undefined
      ? {}
      : { permission: keeping(capabilities.permission) }),
  };
};
