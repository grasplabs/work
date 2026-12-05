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
// is stored.

/** Every task `batches` settle: a call that may have made calls of its own. */
const settledIn = (batches: readonly (readonly StorageWrite[])[]): TaskId[] =>
  batches.flatMap((writes) =>
    writes.flatMap((write) =>
      write.type === "task" && write.value.state.status === "terminal"
        ? [write.value.id]
        : []
    )
  );

/**
 * pi's `storage` of a chat's object, keeping none of the arguments of a
 * call made within another call (a script's) once that other call has
 * settled: each is kept as `{}`. A call settles only once every call it
 * made has, so none of those runs or is checked again.
 */
export const forgettingSettledCalls = (
  storage: Storage,
  sql: SqlStorage
): Storage =>
  new Proxy(storage, {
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
        if (settled.length > 0) {
          sql.exec(
            `UPDATE ${piTablePrefix}tasks SET record = json_set(record, '$.input.call.arguments', json('{}'))
             WHERE id > ? AND status = 'terminal' AND json_extract(record, '$.input.kind') = 'nested'
               AND json_extract(record, '$.input.parent') IN (SELECT value FROM json_each(?))`,
            Math.min(...settled),
            JSON.stringify(settled)
          );
        }
        return result;
      };
      return commit;
    },
  });
