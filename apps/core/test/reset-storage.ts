/**
 * Empties all storage between test files: `reset()`, after waking every
 * object it has to reach.
 *
 * `reset()` (workerd's `deleteAllDurableObjects()`) resets the SQLite
 * database of each object whose instance is in memory, and only those.
 * workerd drops an instance 10 seconds after its last request but keeps
 * its database on disk, so an object idle that long before the next
 * file's reset kept its rows, and its next instance read them again
 * (GRA-630: `packages.test.ts` ends with an agent chat that writes the
 * deployment's model ledger, and the next file still found that spend
 * whenever its reset came 10 seconds or more after the chat). Locally D1
 * databases and R2 buckets are Durable Objects too, and keep their data
 * the same way.
 *
 * So every object a test reached since the last reset gets one request
 * first, which brings its instance back. Core's objects all run in this
 * isolate, so its namespaces' `get` and `getByName` note each one as it
 * is reached. An object no file has reached since a reset is still empty
 * from it, and so is one reached that was never made (`stored`).
 */
import {
  listDurableObjectIds,
  reset,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";

import { withoutBrainStart } from "./brain-held.ts";
import { forgetUnanswered } from "./open-sockets.ts";

/**
 * Whether `value` is an instance of the class named `kind`. A service
 * binding answers to any method name, so a binding's methods don't tell.
 */
const ofClass = (value: unknown, kind: string): boolean =>
  value instanceof Object && value.constructor.name === kind;

const isNamespace = (value: unknown): value is DurableObjectNamespace =>
  ofClass(value, "DurableObjectNamespace");
const isDatabase = (value: unknown): value is D1Database =>
  ofClass(value, "D1Database");
const isBucket = (value: unknown): value is R2Bucket =>
  ofClass(value, "R2Bucket");

/** Core's namespaces, its databases and its buckets, connect's database included. */
const bindings = Object.values(env);
const namespaces = bindings.filter(isNamespace);
const databases = bindings.filter(isDatabase);
const buckets = bindings.filter(isBucket);

/** The objects reached since the last reset, by ID. */
const reached = new Map<
  string,
  { namespace: DurableObjectNamespace; id: DurableObjectId }
>();

/**
 * Notes an object of one of core's namespaces. The test runner's own
 * namespace shares their methods, and resetting runs in its object.
 */
const note = (namespace: DurableObjectNamespace, id: DurableObjectId) => {
  // Core's tests set DURABLE_OBJECT_JURISDICTION: "none" (vite.config.ts), so
  // jurisdiction sub-namespaces aren't used here.
  if (namespaces.includes(namespace)) {
    reached.set(id.toString(), { namespace, id });
  }
};

/**
 * Has `method` of every namespace note the object it reaches, by the ID
 * `idOf` gives for its arguments. Done once per runtime, as this module
 * is evaluated: each file's setup imports it again from the module cache.
 */
const noteOn = (
  method: "get" | "getByName",
  idOf: (namespace: DurableObjectNamespace, first: unknown) => DurableObjectId
): void => {
  const prototype = Reflect.getPrototypeOf(namespaces[0] ?? {});
  const original: unknown =
    prototype === null ? undefined : Reflect.get(prototype, method);
  if (prototype === null || typeof original !== "function") {
    throw new Error(`Expected core's namespaces in the env, with ${method}`);
  }
  Reflect.set(
    prototype,
    method,
    function noted(this: DurableObjectNamespace, ...args: unknown[]): unknown {
      note(this, idOf(this, args[0]));
      const stub: unknown = Reflect.apply(original, this, args);
      return stub;
    }
  );
};
noteOn("get", (namespace, id) => namespace.idFromString(String(id)));
noteOn("getByName", (namespace, name) => namespace.idFromName(String(name)));

/**
 * The objects reached since the last reset that were ever made: those the
 * test pool lists, each object activated in this process, which a reset
 * leaves on disk, emptied. A stub is noted as it is made, called or not,
 * and an object never made has nothing to reset and no alarm to clear:
 * waking it only makes it. A file can reach many so: one with a thousand
 * Apps (page-client-revocation-every-app.test.ts) made 1,764 stubs, 14
 * of them objects ever made, and waking them all kept the isolate busy
 * past the clean-up hook's 10 s on a loaded runner. Only the namespaces
 * reached are asked, each looked up in the env, so the env must be as
 * configured (configured-env.ts).
 */
const stored = async (): Promise<
  { namespace: DurableObjectNamespace; id: DurableObjectId }[]
> => {
  const objects = [...reached.entries()];
  const asked = [...new Set(objects.map(([, { namespace }]) => namespace))];
  const listed = await Promise.all(
    asked.map(async (namespace) => await listDurableObjectIds(namespace))
  );
  const made = new Set(listed.flat().map((id) => id.toString()));
  return objects.flatMap(([key, object]) => (made.has(key) ? [object] : []));
};

/**
 * How long a reset waits for its wakes. An object that doesn't answer in
 * time is still serving a request, so it is in memory and the reset
 * reaches it without one: waiting longer could only hang the suite.
 */
export const wakeTimeoutMs = 5000;

/** Maps each Durable Object's `storage` instance to its hex ID (`watchAlarms`). */
const storageIds = new WeakMap<object, string>();

/**
 * Objects that called `setAlarm` since the last reset (or since `clearAlarms`
 * cleared them), mapped to a monotonic generation so an overlapping re-arm
 * during clean-up is never dropped.
 */
const armed = new Map<string, number>();
let alarmGeneration = 0;

/**
 * Set if `setAlarm` ran on a storage whose object ID was not recorded by
 * `blockConcurrencyWhile` (for instance, if a future test-pool version stops
 * calling `blockConcurrencyWhile` on construction): forces `clearAlarms` to
 * fall back to waking every stored object.
 */
let missed = false;

/**
 * Optional `setAlarm` deadline override by namespace, used by tests that
 * defer a namespace's alarms at the storage boundary (store-alarms.ts).
 */
let setAlarmOverride:
  | ((namespace: DurableObjectNamespace, at: number) => number)
  | undefined;

/** Installs or clears the per-namespace `setAlarm` deadline override. */
export const setAlarmTimeOverride = (
  override:
    | ((namespace: DurableObjectNamespace, at: number) => number)
    | undefined
): void => {
  setAlarmOverride = override;
};

let alarmsWatched = false;

/**
 * Wraps `DurableObjectState.prototype.blockConcurrencyWhile` (to map each
 * object's `storage` to its ID) and `DurableObjectStorage.prototype.setAlarm`
 * (to note objects that actually armed an alarm). Done once per runtime
 * before the first reset (`start-each-file.ts`), so `clearAlarms` wakes only
 * objects that armed an alarm rather than every object the file touched.
 *
 * Core's SQLite-backed Durable Objects use `transactionSync` (never
 * `storage.transaction`), so every alarm write goes through `storage.setAlarm`.
 */
export const watchAlarms = async (): Promise<void> => {
  if (alarmsWatched) {
    return;
  }
  const probe = env.CHAT_STATE.newUniqueId();
  await runInDurableObject(env.CHAT_STATE.get(probe), (_object, state) => {
    const stateProto = Reflect.getPrototypeOf(state);
    const storageProto = Reflect.getPrototypeOf(state.storage);
    const originalBlock: unknown =
      stateProto === null
        ? undefined
        : Reflect.get(stateProto, "blockConcurrencyWhile");
    const originalSetAlarm: unknown =
      storageProto === null ? undefined : Reflect.get(storageProto, "setAlarm");
    if (
      stateProto === null ||
      storageProto === null ||
      typeof originalBlock !== "function" ||
      typeof originalSetAlarm !== "function"
    ) {
      throw new Error(
        "Expected DurableObjectState.blockConcurrencyWhile and DurableObjectStorage.setAlarm"
      );
    }
    Reflect.set(
      stateProto,
      "blockConcurrencyWhile",
      function watchedBlock(
        this: DurableObjectState,
        ...args: unknown[]
      ): unknown {
        storageIds.set(this.storage, this.id.toString());
        const result: unknown = Reflect.apply(originalBlock, this, args);
        return result;
      }
    );
    Reflect.set(
      storageProto,
      "setAlarm",
      function watchedSetAlarm(
        this: DurableObjectStorage,
        ...args: unknown[]
      ): unknown {
        const id = storageIds.get(this);
        if (id === undefined) {
          missed = true;
        } else {
          alarmGeneration += 1;
          armed.set(id, alarmGeneration);
        }
        const [scheduledTime, ...rest] = args;
        let forwarded = args;
        if (
          setAlarmOverride !== undefined &&
          id !== undefined &&
          (typeof scheduledTime === "number" || scheduledTime instanceof Date)
        ) {
          const namespace = reached.get(id)?.namespace;
          if (namespace !== undefined) {
            const at =
              scheduledTime instanceof Date
                ? scheduledTime.getTime()
                : scheduledTime;
            const next = setAlarmOverride(namespace, at);
            if (next !== at) {
              forwarded = [next, ...rest];
            }
          }
        }
        const result: unknown = Reflect.apply(
          originalSetAlarm,
          this,
          forwarded
        );
        return result;
      }
    );
  });
  alarmsWatched = true;
};

/** Brings back the instance of every object reached since the last reset that was ever made, and of every database and bucket. */
const wakeStorage = async (): Promise<void> => {
  const objects = await stored();
  const wakes = Promise.allSettled([
    ...objects.map(async ({ namespace, id }) => {
      await runInDurableObject(namespace.get(id), (_object, state) => state.id);
    }),
    ...databases.map(async (db) => {
      await db.prepare("SELECT 1").first();
    }),
    ...buckets.map(async (bucket) => {
      await bucket.head("wake");
    }),
  ]);
  const timeUp = Promise.withResolvers<"time up">();
  const timer = setTimeout(() => {
    timeUp.resolve("time up");
  }, wakeTimeoutMs);
  // A wake that fails, as one into an object whose constructor throws,
  // doesn't stop the reset.
  await Promise.race([wakes, timeUp.promise]);
  clearTimeout(timer);
  // Those woken, any still being woken, and any reached meanwhile, are in
  // memory: the reset reaches them.
  reached.clear();
};

/**
 * How many objects `clearAlarms` wakes at once. Firing hundreds of
 * `runInDurableObject` calls together floods the isolate and the test pool's
 * single runner object (`importModule` runs inside it), starving the 5 s
 * deadline past Vitest's 10 s hook limit.
 */
export const alarmClearConcurrency = 8;

/**
 * One bounded pass deleting alarms from `targets`, failing loudly on the
 * first deletion error (after letting in-flight siblings in the batch settle
 * so none stay pending on Vitest's RPC channel) or when `deadline` wins.
 */
const clearBatch = async (
  targets: readonly {
    namespace: DurableObjectNamespace;
    id: DurableObjectId;
  }[],
  deadline: Promise<"time up" | "aborted">
): Promise<void> => {
  const outstanding = new Set(targets.map(({ id }) => id.toString()));
  for (let start = 0; start < targets.length; start += alarmClearConcurrency) {
    const batch = targets.slice(start, start + alarmClearConcurrency);
    // oxlint-disable-next-line no-await-in-loop -- bounded batches of 8
    const outcome = await Promise.race([
      Promise.allSettled(
        batch.map(async ({ namespace, id }) => {
          const key = id.toString();
          try {
            await runInDurableObject(
              namespace.get(id),
              async (_object, state) => {
                // Capture generation after construction/`blockConcurrencyWhile`
                // so an alarm re-armed on wake is cleared below, while one
                // armed concurrently with or after `deleteAlarm` stays armed.
                const beforeDelete = armed.get(key);
                await state.storage.deleteAlarm();
                if (
                  beforeDelete !== undefined &&
                  armed.get(key) === beforeDelete
                ) {
                  armed.delete(key);
                }
              }
            );
          } catch (error) {
            throw new Error(`clearAlarms failed for object ${key}`, {
              cause: error,
            });
          }
          outstanding.delete(key);
        })
      ),
      deadline,
    ]);
    if (outcome === "time up") {
      throw new Error(
        `clearAlarms timed out after ${wakeTimeoutMs}ms with ${outstanding.size} object(s) left: ${[...outstanding].join(", ")}`
      );
    }
    if (outcome === "aborted") {
      return;
    }
    const failed = outcome.find((result) => result.status === "rejected");
    if (failed !== undefined) {
      throw failed.reason;
    }
  }
};

/**
 * Resolves each armed object key to its `{ namespace, id }`, preferring
 * `reached` and falling back to listing `namespaces` only if a stub was
 * created before the last `resetStorage()` cleared `reached`.
 */
const locateArmed = async (
  keys: readonly string[]
): Promise<{ namespace: DurableObjectNamespace; id: DurableObjectId }[]> => {
  const found: { namespace: DurableObjectNamespace; id: DurableObjectId }[] =
    [];
  const missing = new Set<string>();
  for (const key of keys) {
    const object = reached.get(key);
    if (object === undefined) {
      missing.add(key);
    } else {
      found.push(object);
    }
  }
  if (missing.size === 0) {
    return found;
  }
  const listed = await Promise.all(
    namespaces.map(async (namespace) => ({
      namespace,
      ids: await listDurableObjectIds(namespace),
    }))
  );
  for (const { namespace, ids } of listed) {
    for (const id of ids) {
      if (missing.delete(id.toString())) {
        found.push({ namespace, id });
      }
    }
  }
  if (missing.size > 0) {
    throw new Error(
      `clearAlarms could not locate armed object(s): ${[...missing].join(", ")}`
    );
  }
  return found;
};

/**
 * Deletes the alarm of every object that armed one since the last reset
 * (`watchAlarms`), after a file's tests and background work settle
 * (`start-each-file.ts`). A change to many of core's objects sets their
 * alarm for later, a person's own Brain store's a minute on
 * (packages/brain store.ts `#armAlarm`), and nothing in a file's tests
 * runs or clears it. Left set, it fired after the file's last test, and its
 * call into the object imported core's main module over the file's channel
 * to Vitest, which Vitest was closing: the run failed on "Closing rpc while
 * "resolve" was pending" though every test passed (background-calls.ts;
 * merge queue, December 2026).
 *
 * Wakes only objects that actually armed an alarm (falling back to `stored()`
 * only if a `setAlarm` missed ID tracking), at most
 * {@link alarmClearConcurrency} at a time, and skips `BrainStore`'s heavy
 * start-up constructor when waking evicted stores (`withoutBrainStart`).
 * Loops while anything re-arms during clean-up and fails loudly on errors
 * or when clean-up cannot finish within {@link wakeTimeoutMs}.
 */
export const clearAlarms = async (): Promise<void> => {
  if (!missed && armed.size === 0) {
    return;
  }
  const timer = new AbortController();
  // `scheduler.wait`, which a test's fake timers leave alone.
  const deadline = (async (): Promise<"time up" | "aborted"> => {
    try {
      await scheduler.wait(wakeTimeoutMs, { signal: timer.signal });
      return "time up";
    } catch (error) {
      if (timer.signal.aborted) {
        return "aborted";
      }
      throw error;
    }
  })();
  try {
    await withoutBrainStart(async () => {
      while (missed || armed.size > 0) {
        if (missed) {
          missed = false;
          // oxlint-disable-next-line no-await-in-loop -- retries only if re-armed during clean-up
          const objects = await Promise.race([stored(), deadline]);
          if (objects === "time up") {
            throw new Error(
              `clearAlarms timed out after ${wakeTimeoutMs}ms while listing stored objects`
            );
          }
          if (objects === "aborted") {
            return;
          }
          // oxlint-disable-next-line no-await-in-loop -- retries only if re-armed during clean-up
          await clearBatch(objects, deadline);
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- retries only if re-armed during clean-up
        const targets = await Promise.race([
          locateArmed([...armed.keys()]),
          deadline,
        ]);
        if (targets === "time up") {
          throw new Error(
            `clearAlarms timed out after ${wakeTimeoutMs}ms while locating armed objects`
          );
        }
        if (targets === "aborted") {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- retries only if re-armed during clean-up
        await clearBatch(targets, deadline);
      }
    });
  } finally {
    timer.abort();
  }
};

/**
 * Empties every Durable Object's storage, and with it every D1 database
 * and R2 bucket, connect's included.
 */
export const resetStorage = async (): Promise<void> => {
  await withoutBrainStart(async () => {
    await wakeStorage();
  });
  await reset();
  armed.clear();
  setAlarmOverride = undefined;
  missed = false;
  // The requests and D1 statements of the objects it aborted, which never
  // get an answer.
  forgetUnanswered();
};
