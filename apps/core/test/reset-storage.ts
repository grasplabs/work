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

import { forgetUnanswered } from "./open-sockets.ts";

/** An object reached since the last reset, with the namespace that owns it. */
interface ReachedObject {
  namespace: DurableObjectNamespace;
  id: DurableObjectId;
}

/** One recorded `setAlarm` on an object, with the generation that recorded it. */
interface ArmedEntry {
  /** Scheduled time in ms, used only to order earliest-due alarms first. */
  at: number;
  /** Monotonic counter incremented on every `setAlarm`, so older clears never drop a newer arm. */
  generation: number;
}

/**
 * Per-isolate conservative alarm tracker state, kept on `globalThis` so a
 * module reload still shares the same maps the patched prototypes write to.
 *
 * Entries are only added when `setAlarm` runs and removed only after
 * `clearAlarms` deletes that exact generation (or `resetStorage` wipes all
 * storage). `deleteAlarm` and direct `alarm()` calls never remove entries,
 * so overlapping writes (`alarms.ts` `wakeFor`) or direct `instance.alarm()`
 * calls in tests can never make the tracker forget a live stored alarm.
 */
interface AlarmWatch {
  /** Whether `watchAlarms` has already run for this isolate. */
  installed: boolean;
  /** Whether the runtime let us wrap `blockConcurrencyWhile` and `setAlarm`. */
  canTrack: boolean;
  /** Monotonic generation of `setAlarm` calls since isolate startup. */
  generation: number;
  /** Incremented whenever `setAlarm` runs before its storage owner was observed. */
  missedGeneration: number;
  /** Highest `missedGeneration` covered by a completed fallback `stored()` sweep. */
  clearedMissedGeneration: number;
  /** Conservative set of objects that may hold an alarm, keyed by ID string. */
  mayHaveAlarm: Map<string, ArmedEntry>;
  /** Each `DurableObjectStorage` seen through `blockConcurrencyWhile` -> its ID string. */
  owners: WeakMap<object, string>;
}

const alarmWatchKey = Symbol.for("grasp.alarm-watch.v2");
const alarmWatched = Symbol.for("grasp.alarm-watched.v2");

const isAlarmWatch = (value: unknown): value is AlarmWatch =>
  typeof value === "object" &&
  value !== null &&
  Reflect.get(value, "mayHaveAlarm") instanceof Map &&
  Reflect.get(value, "owners") instanceof WeakMap &&
  typeof Reflect.get(value, "installed") === "boolean" &&
  typeof Reflect.get(value, "canTrack") === "boolean" &&
  typeof Reflect.get(value, "generation") === "number" &&
  typeof Reflect.get(value, "missedGeneration") === "number" &&
  typeof Reflect.get(value, "clearedMissedGeneration") === "number";

const existingWatch: unknown = Reflect.get(globalThis, alarmWatchKey);
const alarmWatch: AlarmWatch = isAlarmWatch(existingWatch)
  ? existingWatch
  : {
      installed: false,
      canTrack: false,
      generation: 0,
      missedGeneration: 0,
      clearedMissedGeneration: 0,
      mayHaveAlarm: new Map(),
      owners: new WeakMap(),
    };
Reflect.set(globalThis, alarmWatchKey, alarmWatch);

/** The object on `target`'s prototype chain that owns `key`, or null. */
const findOwner = (target: object, key: PropertyKey): object | null => {
  for (
    let at: object | null = target;
    at !== null && at !== Object.prototype;
    at = Reflect.getPrototypeOf(at)
  ) {
    if (Object.hasOwn(at, key)) {
      return at;
    }
  }
  return null;
};

/** The string key of a `DurableObjectId`, or undefined when `value` isn't one. */
const idKeyOf = (value: unknown): string | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const toString: unknown = Reflect.get(value, "toString");
  if (typeof toString !== "function") {
    return undefined;
  }
  const text: unknown = Reflect.apply(toString, value, []);
  return typeof text === "string" ? text : undefined;
};

type PrototypeMethod = (this: object, ...args: unknown[]) => unknown;

const isPrototypeMethod = (value: unknown): value is PrototypeMethod =>
  typeof value === "function";

/** The prototype owning `name` on `proto`'s chain and its method, or null. */
const findMethod = (
  proto: object,
  name: string
): { owner: object; method: PrototypeMethod } | null => {
  const owner = findOwner(proto, name);
  if (owner === null) {
    return null;
  }
  const value: unknown = Reflect.get(owner, name);
  return isPrototypeMethod(value) ? { owner, method: value } : null;
};

/**
 * Watches `state`'s prototypes once per runtime so `clearAlarms()` knows
 * which objects may hold an alarm and when each is due, without waking
 * objects that never set one.
 *
 * Called once during the isolate's first setup (`builtins-first.ts`), before
 * the initial reset empties storage and before any test runs. Throws if the
 * runtime's state/storage prototypes don't have the expected shape, matching
 * `noteOn` below.
 */
export const watchAlarms = (state: DurableObjectState): void => {
  if (alarmWatch.installed) {
    return;
  }
  const stateProto = Reflect.getPrototypeOf(state);
  const storageProto = Reflect.getPrototypeOf(state.storage);
  if (stateProto === null || storageProto === null) {
    throw new Error(
      "Expected DurableObjectState and DurableObjectStorage prototypes"
    );
  }
  const block = findMethod(stateProto, "blockConcurrencyWhile");
  const setAlarm = findMethod(storageProto, "setAlarm");
  if (block === null || setAlarm === null) {
    throw new TypeError(
      "Expected blockConcurrencyWhile and setAlarm methods on Durable Object prototypes"
    );
  }
  alarmWatch.installed = true;

  // `@cloudflare/vitest-plugin`'s DO wrapper calls `ctx.blockConcurrencyWhile`
  // immediately after constructing every DO instance, before any fetch, RPC,
  // alarm, or `runInDurableObject` callback runs. Observing it maps each
  // instance's `storage` (an own property on `DurableObjectState`) to its ID.
  if (Reflect.get(block.method, alarmWatched) !== true) {
    const wrappedBlock = function wrappedBlock(
      this: object,
      ...args: unknown[]
    ): unknown {
      const storage: unknown = Reflect.get(this, "storage");
      const id = idKeyOf(Reflect.get(this, "id"));
      if (typeof storage === "object" && storage !== null && id !== undefined) {
        alarmWatch.owners.set(storage, id);
      }
      return Reflect.apply(block.method, this, args);
    };
    Reflect.set(wrappedBlock, alarmWatched, true);
    Reflect.set(block.owner, "blockConcurrencyWhile", wrappedBlock);
  }

  if (Reflect.get(setAlarm.method, alarmWatched) !== true) {
    const wrappedSetAlarm = function wrappedSetAlarm(
      this: object,
      ...args: unknown[]
    ): unknown {
      const id = alarmWatch.owners.get(this);
      const [scheduledTime] = args;
      const at =
        scheduledTime instanceof Date
          ? scheduledTime.getTime()
          : Number(scheduledTime);
      alarmWatch.generation += 1;
      if (id === undefined) {
        alarmWatch.missedGeneration += 1;
      } else {
        alarmWatch.mayHaveAlarm.set(id, {
          at: Number.isFinite(at) ? at : 0,
          generation: alarmWatch.generation,
        });
      }
      return Reflect.apply(setAlarm.method, this, args);
    };
    Reflect.set(wrappedSetAlarm, alarmWatched, true);
    Reflect.set(setAlarm.owner, "setAlarm", wrappedSetAlarm);
  }

  alarmWatch.canTrack = true;
};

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
const reached = new Map<string, ReachedObject>();

/**
 * Notes an object of one of core's namespaces. The test runner's own
 * namespace shares their methods, and resetting runs in its object.
 */
const note = (namespace: DurableObjectNamespace, id: DurableObjectId) => {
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
const stored = async (): Promise<ReachedObject[]> => {
  const objects = [...reached.entries()];
  const asked = [...new Set(objects.map(([, { namespace }]) => namespace))];
  const listed = await Promise.all(
    asked.map(async (namespace) => await listDurableObjectIds(namespace))
  );
  const made = new Set(listed.flat().map((id) => id.toString()));
  return objects.flatMap(([key, object]) => (made.has(key) ? [object] : []));
};

/**
 * How long a reset or alarm clean-up waits for its wakes. An object that
 * doesn't answer in time is still serving a request, so it is in memory
 * and the reset reaches it without one: waiting longer could only hang the
 * suite.
 */
export const wakeTimeoutMs = 5000;

/**
 * How many objects `clearAlarms` wakes at once. Firing hundreds of
 * `runInDurableObject` calls together floods the isolate and the test pool's
 * single runner object (`importModule` runs inside it), starving the 5 s
 * deadline past Vitest's 10 s hook limit.
 */
export const alarmClearConcurrency = 8;

/** One target for `clearAlarms`, paired with the tracker generation it clears. */
interface AlarmClearTarget {
  key: string;
  object: ReachedObject;
  generation: number | undefined;
}

/** Brings back the instance of every object reached since the last reset that was ever made, and of every database and bucket. */
const wakeStorage = async (): Promise<void> => {
  const objects = await stored();
  // Every stored object must have a wake dispatched before `reset()` runs:
  // `reset()` empties only resident objects, so an unstarted wake in a queue
  // behind hung objects would leave an evicted object's rows for the next file.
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

const hasPendingAlarms = (): boolean =>
  !alarmWatch.canTrack ||
  alarmWatch.missedGeneration > alarmWatch.clearedMissedGeneration ||
  alarmWatch.mayHaveAlarm.size > 0;

const clearAlarmsTimeout = (
  phase: string,
  outstanding: ReadonlySet<string>
): Error => {
  const ids = [...outstanding];
  const detail =
    ids.length === 0
      ? ""
      : ` with ${ids.length} object(s) outstanding: ${ids.join(", ")}`;
  return new Error(
    `clearAlarms timed out after ${wakeTimeoutMs}ms while ${phase}${detail}`
  );
};

/** Lists stored objects, propagating errors unless the deadline already won. */
const listStored = async (stop: () => boolean): Promise<ReachedObject[]> => {
  try {
    return await stored();
  } catch (error) {
    if (stop()) {
      return [];
    }
    throw error;
  }
};

/**
 * Resolves the current pass's targets for `clearAlarms`, earliest due first.
 * Propagates listing errors and throws loudly if listing outlasts `deadline`
 * or an armed object can't be located in core's namespaces.
 */
const resolveAlarmTargets = async (
  entries: readonly [string, ArmedEntry][],
  needsFallback: boolean,
  deadline: Promise<"time up">,
  stop: () => boolean
): Promise<AlarmClearTarget[]> => {
  if (!needsFallback) {
    return entries.flatMap(([key, { generation }]) => {
      const object = reached.get(key);
      return object === undefined ? [] : [{ key, object, generation }];
    });
  }
  const listed = await Promise.race([listStored(stop), deadline]);
  if (listed === "time up") {
    throw clearAlarmsTimeout(
      "listing stored objects",
      new Set(entries.map(([key]) => key))
    );
  }
  const armedByKey = new Map(entries);
  const listedKeys = new Set(listed.map(({ id }) => id.toString()));
  const missing = entries
    .map(([key]) => key)
    .filter((key) => !listedKeys.has(key));
  if (missing.length > 0) {
    throw new Error(
      `clearAlarms could not locate ${missing.length} armed object(s) in core's namespaces: ${missing.join(", ")}`
    );
  }
  return listed
    .map((object) => {
      const key = object.id.toString();
      const armed = armedByKey.get(key);
      return {
        key,
        object,
        generation: armed?.generation,
        at: armed?.at ?? Number.POSITIVE_INFINITY,
      };
    })
    .toSorted((a, b) => a.at - b.at)
    .map(({ key, object, generation }) => ({ key, object, generation }));
};

/**
 * Clears alarms for `targets` at bounded concurrency ({@link alarmClearConcurrency}),
 * propagating deletion failures and removing an entry from `mayHaveAlarm` only
 * if no newer `setAlarm` superseded its generation while the delete ran.
 */
const clearBatch = async (
  targets: readonly AlarmClearTarget[],
  outstanding: Set<string>,
  stop: () => boolean
): Promise<"done"> => {
  let next = 0;
  const failures: { key: string; error: unknown }[] = [];
  const worker = async (): Promise<void> => {
    while (!stop() && next < targets.length) {
      const target = targets[next];
      next += 1;
      if (target === undefined) {
        return;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- bounded worker queue
        await runInDurableObject(
          target.object.namespace.get(target.object.id),
          async (_object, state) => {
            await state.storage.deleteAlarm();
          }
        );
        outstanding.delete(target.key);
        if (
          target.generation !== undefined &&
          alarmWatch.mayHaveAlarm.get(target.key)?.generation ===
            target.generation
        ) {
          alarmWatch.mayHaveAlarm.delete(target.key);
        }
      } catch (error) {
        failures.push({ key: target.key, error });
      }
    }
  };
  const count = Math.min(alarmClearConcurrency, targets.length);
  await Promise.all(Array.from({ length: count }, worker));
  // If the deadline already won and threw, don't reject a detached promise
  // when in-flight calls are later aborted by reset.
  if (stop()) {
    return "done";
  }
  if (failures.length === 1) {
    const [only] = failures;
    throw new Error(`clearAlarms failed for object ${only?.key ?? "unknown"}`, {
      cause: only?.error,
    });
  }
  if (failures.length > 1) {
    throw new AggregateError(
      failures.map(({ error }) => error),
      `clearAlarms failed for ${failures.length} object(s): ${failures.map(({ key }) => key).join(", ")}`
    );
  }
  return "done";
};

/**
 * Deletes the alarm of every object that may still hold one after a file's
 * tests and background work settle (`start-each-file.ts`). A change to many
 * of core's objects sets their alarm for later, a person's own Brain store's
 * a minute on (packages/brain-next store.ts `#armAlarm`), and nothing in a
 * file's tests runs or clears it. Left set, it fired after the file's last
 * test, and its call into the object imported core's main module over the
 * file's channel to Vitest, which Vitest was closing: the run failed on
 * "Closing rpc while "resolve" was pending" though every test passed
 * (background-calls.ts; merge queue, December 2026).
 *
 * Wakes only objects that called `setAlarm` since the last reset
 * (`watchAlarms`), earliest due first, at bounded concurrency
 * ({@link alarmClearConcurrency}), looping if an alarm is re-armed during
 * clean-up. Fails loudly with any deletion error or the outstanding IDs if
 * the clean-up cannot finish within {@link wakeTimeoutMs}.
 */
export const clearAlarms = async (): Promise<void> => {
  if (!hasPendingAlarms()) {
    return;
  }
  let timeUp = false;
  const isTimeUp = (): boolean => timeUp;
  // `scheduler.wait`, which a test's fake timers leave alone.
  const deadline = (async (): Promise<"time up"> => {
    await scheduler.wait(wakeTimeoutMs);
    timeUp = true;
    return "time up";
  })();

  while (hasPendingAlarms()) {
    const seenMissed = alarmWatch.missedGeneration;
    const entries = [...alarmWatch.mayHaveAlarm.entries()].toSorted(
      ([, a], [, b]) => a.at - b.at
    );
    const needsFallback =
      !alarmWatch.canTrack ||
      seenMissed > alarmWatch.clearedMissedGeneration ||
      entries.some(([key]) => !reached.has(key));
    if (timeUp) {
      throw clearAlarmsTimeout(
        "clearing alarms",
        new Set(entries.map(([key]) => key))
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- repeats only if an alarm re-armed during the pass
    const targets = await resolveAlarmTargets(
      entries,
      needsFallback,
      deadline,
      isTimeUp
    );
    const outstanding = new Set(targets.map(({ key }) => key));
    // oxlint-disable-next-line no-await-in-loop -- repeats only if an alarm re-armed during the pass
    const outcome = await Promise.race([
      clearBatch(targets, outstanding, isTimeUp),
      deadline,
    ]);
    if (outcome === "time up") {
      throw clearAlarmsTimeout("clearing alarms", outstanding);
    }
    if (needsFallback) {
      alarmWatch.clearedMissedGeneration = seenMissed;
    }
    if (!alarmWatch.canTrack) {
      return;
    }
  }
};

/**
 * Empties every Durable Object's storage, and with it every D1 database
 * and R2 bucket, connect's included.
 */
export const resetStorage = async (): Promise<void> => {
  await wakeStorage();
  await reset();
  // Every woken object's storage and alarms were wiped by `reset()`.
  alarmWatch.mayHaveAlarm.clear();
  alarmWatch.missedGeneration = 0;
  alarmWatch.clearedMissedGeneration = 0;
  // The requests and D1 statements of the objects it aborted, which never
  // get an answer.
  forgetUnanswered();
};
