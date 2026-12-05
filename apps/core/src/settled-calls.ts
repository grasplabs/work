import type { Storage, StorageWrite, TaskId } from "@earendil-works/pi-durable";

import { piTablePrefix } from "./chat-entries.ts";

// What pi keeps of the calls a script made (`tools.<name>(input)`): each
// is a task of its own in pi's tables, its input the call's arguments as
// the script passed them, kept for as long as the script may be taken up
// again after a restart: pi then checks each call it makes again against
// the one it made before. Once the script's call has settled, nothing
// takes it up again, and the arguments, which may quote anything the
// script read or built (a secret, a source erased since), would stay at
// rest for good. So they go then, as soon as the commit that settled it
// is stored. pi's storage runs nothing of ours inside its commit's
// transaction, so a restart between the commit and that blanking would
// leave them: every open of the storage to run pi blanks what a commit
// left so, before pi reads anything, from the first task not settled at
// the last open on (`blankedFromKey`): every task before it was settled,
// and blanked, then. An open to read the chat alone (chat-harness.ts
// `openViewer`) blanks nothing: pi runs nothing there.

/** Every task `batches` settle: a call that may have made calls of its own. */
const settledIn = (batches: readonly (readonly StorageWrite[])[]): TaskId[] =>
  batches.flatMap((writes) =>
    writes.flatMap((write) =>
      write.type === "task" && write.value.state.status === "terminal"
        ? [write.value.id]
        : []
    )
  );

/** The arguments of a call within another call, kept as `{}` (`forgettingSettledCalls`). */
const blanked = `UPDATE ${piTablePrefix}tasks SET record = json_set(record, '$.input.call.arguments', json('{}'))`;

/** A settled call within another call (`$.input.parent`), as pi keeps it. */
const settledNested = `status = 'terminal' AND json_extract(record, '$.input.kind') = 'nested'`;

/**
 * Where the object keeps the first of pi's tasks an open of its storage
 * looks at (`forgettingSettledCalls`): all before it were settled, and
 * blanked, as an open last looked.
 */
const blankedFromKey = "settled-calls-from";

/**
 * Every status of a task pi keeps that isn't settled (pi's `TaskState`),
 * each read on its own through pi's index on a task's status and ID, so
 * finding the first unsettled reads one entry of each, never the settled.
 */
const unsettledStatuses = [
  "pending",
  "running",
  "waiting",
  "sleeping",
  "completing",
] as const;

/**
 * The first task a later open must look at: the first not yet settled, or
 * past the last when every one is. A call within another is newer than
 * that other, so none before it waits on one not yet settled.
 */
const firstUnsettled = `SELECT coalesce((SELECT min(id) FROM (${unsettledStatuses
  .map(
    (status) =>
      `SELECT min(id) AS id FROM ${piTablePrefix}tasks WHERE status = '${status}'`
  )
  .join(
    " UNION ALL "
  )})), (SELECT max(id) + 1 FROM ${piTablePrefix}tasks), 0) AS id`;

/**
 * pi's `storage` of a chat's object (`durable`, its SQL and its keys),
 * keeping none of the arguments of a call made within another call (a
 * script's) once that other call has settled: each is kept as `{}`. A
 * call settles only once every call it made has, so none of those runs or
 * is checked again. Opened, it first blanks those a restart kept from
 * being blanked after their commit, among the tasks since the first an
 * open before found unsettled (`blankedFromKey`).
 */
export const forgettingSettledCalls = <S extends Pick<Storage, "commit">>(
  storage: S,
  { sql, kv }: Pick<DurableObjectStorage, "sql" | "kv">
): S => {
  const from = kv.get<number>(blankedFromKey) ?? 0;
  sql.exec(
    `${blanked} WHERE id >= ? AND ${settledNested}
       AND json_extract(record, '$.input.call.arguments') <> '{}'
       AND json_extract(record, '$.input.parent') IN (SELECT id FROM ${piTablePrefix}tasks WHERE status = 'terminal')`,
    from
  );
  const next = sql.exec<{ id: number }>(firstUnsettled).one().id;
  if (next > from) {
    kv.put(blankedFromKey, next);
  }
  return new Proxy(storage, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property !== "commit") {
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      }
      const commit: Storage["commit"] = async (batches, receive, context) => {
        const result = await target.commit(batches, receive, context);
        const settled = settledIn(batches.slice(0, result.stored));
        // Those whose parent this commit settled, and those it settled whose
        // parent had settled before (a call that settled after its
        // parent, as an aborted script's may).
        if (settled.length > 0) {
          const ids = JSON.stringify(settled);
          sql.exec(
            `${blanked} WHERE id > ? AND ${settledNested}
               AND json_extract(record, '$.input.parent') IN (SELECT value FROM json_each(?))`,
            Math.min(...settled),
            ids
          );
          sql.exec(
            `${blanked} WHERE id IN (SELECT value FROM json_each(?)) AND ${settledNested}
               AND json_extract(record, '$.input.parent') IN (SELECT id FROM ${piTablePrefix}tasks WHERE status = 'terminal')`,
            ids
          );
        }
        return result;
      };
      return commit;
    },
  });
};
