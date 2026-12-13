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
import { DurableObject, env } from "cloudflare:workers";

import * as coreWorker from "./core-worker.ts";
import { forgetUnanswered } from "./open-sockets.ts";

/** An object reached since the last reset, with the namespace that owns it. */
interface ReachedObject {
  namespace: DurableObjectNamespace;
  id: DurableObjectId;
}

/**
 * Per-isolate alarm tracker state, kept on `globalThis` so a module reload
 * still shares the same maps the patched prototypes write to.
 */
interface AlarmWatch {
  /** Whether `watchAlarms` has already run for this isolate. */
  installed: boolean;
  /** Whether the runtime let us wrap `state.storage` and `setAlarm`/`deleteAlarm`. */
  canTrack: boolean;
  /**
   * True if `setAlarm` ran on a storage whose owning object ID wasn't observed
   * since the last reset, so `clearAlarms` falls back to scanning `stored()`.
   */
  missed: boolean;
  /** Objects that currently have an alarm set, by ID string -> scheduled ms. */
  armed: Map<string, number>;
  /** Each `DurableObjectStorage` seen through `state.storage` -> its object's ID string. */
  owners: WeakMap<object, string>;
}

const alarmWatchKey = Symbol.for("grasp.alarm-watch");
const alarmWatched = Symbol.for("grasp.alarm-watched");

const isAlarmWatch = (value: unknown): value is AlarmWatch =>
  typeof value === "object" &&
  value !== null &&
  Reflect.get(value, "armed") instanceof Map &&
  Reflect.get(value, "owners") instanceof WeakMap &&
  typeof Reflect.get(value, "installed") === "boolean" &&
  typeof Reflect.get(value, "canTrack") === "boolean" &&
  typeof Reflect.get(value, "missed") === "boolean";

const existingWatch: unknown = Reflect.get(globalThis, alarmWatchKey);
const alarmWatch: AlarmWatch = isAlarmWatch(existingWatch)
  ? existingWatch
  : {
      installed: false,
      canTrack: false,
      missed: false,
      armed: new Map(),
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
 * Wraps `alarm()` on every Durable Object class exported by `core-worker.ts`
 * so `armed` clears an object when workerd runs its alarm and it finishes
 * without re-arming (e.g. `ChatState`'s lock-cleanup alarm). If `alarm()`
 * throws, the previous arm is kept since workerd retries failed alarms.
 */
const watchAlarmHandlers = (): void => {
  for (const exported of Object.values(coreWorker)) {
    if (typeof exported !== "function") {
      continue;
    }
    const prototype: unknown = Reflect.get(exported, "prototype");
    if (
      typeof prototype !== "object" ||
      prototype === null ||
      !(prototype instanceof DurableObject)
    ) {
      continue;
    }
    const found = findMethod(prototype, "alarm");
    if (found === null || Reflect.get(found.method, alarmWatched) === true) {
      continue;
    }
    const originalAlarm = found.method;
    const wrappedAlarm = async function wrappedAlarm(
      this: object,
      ...args: unknown[]
    ): Promise<unknown> {
      const ctx: unknown = Reflect.get(this, "ctx");
      const id =
        typeof ctx === "object" && ctx !== null
          ? idKeyOf(Reflect.get(ctx, "id"))
          : undefined;
      const previous = id === undefined ? undefined : alarmWatch.armed.get(id);
      if (id !== undefined) {
        alarmWatch.armed.delete(id);
      }
      try {
        const result: unknown = await Reflect.apply(originalAlarm, this, args);
        return result;
      } catch (error) {
        if (
          id !== undefined &&
          previous !== undefined &&
          !alarmWatch.armed.has(id)
        ) {
          alarmWatch.armed.set(id, previous);
        }
        throw error;
      }
    };
    Reflect.set(wrappedAlarm, alarmWatched, true);
    Reflect.set(found.owner, "alarm", wrappedAlarm);
  }
};

/**
 * Watches `state`'s prototypes and core's Durable Object `alarm()` handlers
 * once per runtime so `clearAlarms()` knows which objects actually hold an
 * alarm and when each is due, without waking objects that never set one or
 * whose alarm already ran or was deleted.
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
  const deleteAlarm = findMethod(storageProto, "deleteAlarm");
  if (block === null || setAlarm === null || deleteAlarm === null) {
    throw new TypeError(
      "Expected blockConcurrencyWhile, setAlarm and deleteAlarm methods on Durable Object prototypes"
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
      if (id === undefined) {
        alarmWatch.missed = true;
      } else {
        alarmWatch.armed.set(id, Number.isFinite(at) ? at : 0);
      }
      return Reflect.apply(setAlarm.method, this, args);
    };
    Reflect.set(wrappedSetAlarm, alarmWatched, true);
    Reflect.set(setAlarm.owner, "setAlarm", wrappedSetAlarm);
  }

  if (Reflect.get(deleteAlarm.method, alarmWatched) !== true) {
    const wrappedDeleteAlarm = async function wrappedDeleteAlarm(
      this: object,
      ...args: unknown[]
    ): Promise<unknown> {
      const result: unknown = await Reflect.apply(
        deleteAlarm.method,
        this,
        args
      );
      const id = alarmWatch.owners.get(this);
      if (id !== undefined) {
        alarmWatch.armed.delete(id);
      }
      return result;
    };
    Reflect.set(wrappedDeleteAlarm, alarmWatched, true);
    Reflect.set(deleteAlarm.owner, "deleteAlarm", wrappedDeleteAlarm);
  }

  watchAlarmHandlers();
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
 * How many objects `clearAlarms` or `wakeStorage` wakes at once. Firing
 * hundreds of `runInDurableObject` calls together floods the isolate and
 * the test pool's single runner object (`importModule` runs inside it),
 * starving the 5 s deadline past Vitest's 10 s hook limit and leaving the
 * whole batch in flight for `backgroundCallsQuiet`.
 */
const wakeConcurrency = 8;

/**
 * Runs `work` over `items`, at most {@link wakeConcurrency} at a time,
 * stopping before starting new items once `stop()` holds. A failure on one
 * object (constructor throws, aborted) never stops the rest.
 */
const forEachBounded = async <T>(
  items: readonly T[],
  stop: () => boolean,
  work: (item: T) => Promise<void>
): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!stop() && next < items.length) {
      const item = items[next];
      next += 1;
      if (item === undefined) {
        return;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- bounded worker queue
        await work(item);
      } catch {
        // An object that fails to wake or aborts doesn't stop the rest.
      }
    }
  };
  const count = Math.min(wakeConcurrency, items.length);
  await Promise.all(Array.from({ length: count }, worker));
};

/** Resolves to an empty list once `wait` settles, for racing `stored()` against a deadline. */
const emptyAfter = async (wait: Promise<unknown>): Promise<ReachedObject[]> => {
  await wait;
  return [];
};

/** Brings back the instance of every object reached since the last reset that was ever made, and of every database and bucket. */
const wakeStorage = async (): Promise<void> => {
  let timeUp = false;
  const deadline = Promise.withResolvers<"time up">();
  const timer = setTimeout(() => {
    timeUp = true;
    deadline.resolve("time up");
  }, wakeTimeoutMs);
  const wakeObjects = async (): Promise<void> => {
    const objects = await Promise.race([
      stored(),
      emptyAfter(deadline.promise),
    ]);
    if (timeUp) {
      return;
    }
    await forEachBounded(
      objects,
      () => timeUp,
      async ({ namespace, id }) => {
        await runInDurableObject(
          namespace.get(id),
          (_object, state) => state.id
        );
      }
    );
  };
  try {
    const wakes = Promise.allSettled([
      wakeObjects(),
      ...databases.map(async (db) => {
        await db.prepare("SELECT 1").first();
      }),
      ...buckets.map(async (bucket) => {
        await bucket.head("wake");
      }),
    ]);
    // A wake that fails, as one into an object whose constructor throws,
    // doesn't stop the reset.
    await Promise.race([wakes, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
  // Those woken, any still being woken, and any reached meanwhile, are in
  // memory: the reset reaches them.
  reached.clear();
};

/**
 * The objects whose alarms `clearAlarms()` needs to delete, earliest due
 * first. When alarm tracking saw every `setAlarm` since the last reset and
 * every armed ID is in `reached`, no `listDurableObjectIds` call is needed
 * and objects without an armed alarm are never woken; otherwise falls back
 * to `stored()` within `deadline`.
 */
const alarmTargets = async (
  deadline: Promise<void>,
  isTimeUp: () => boolean
): Promise<ReachedObject[]> => {
  if (alarmWatch.canTrack && !alarmWatch.missed) {
    const entries = [...alarmWatch.armed.entries()].toSorted(
      ([, a], [, b]) => a - b
    );
    const resolved = entries.flatMap(([key]) => {
      const object = reached.get(key);
      return object === undefined ? [] : [object];
    });
    if (resolved.length === entries.length) {
      return resolved;
    }
  }
  const objects = await Promise.race([stored(), emptyAfter(deadline)]);
  return isTimeUp() ? [] : objects;
};

/**
 * Deletes the alarm of every object that still holds one as a file's tests
 * end. A change to many of core's objects sets their alarm for later, a
 * person's own Brain store's a minute on (packages/brain-next store.ts
 * `#armAlarm`), and nothing in a file's tests runs or clears it. Left set,
 * it fired after the file's last test, and its call into the object
 * imported core's main module over the file's channel to Vitest, which
 * Vitest was closing: the run failed on "Closing rpc while "resolve" was
 * pending" though every test passed (background-calls.ts; merge queue,
 * December 2026). An alarm a test means to see it sets and runs inside
 * that test. An alarm already running is left to finish: the quiet wait
 * that follows waits for it (`backgroundCallsQuiet`).
 *
 * Only objects that currently have an alarm armed are woken (`watchAlarms`),
 * earliest due first, at bounded concurrency ({@link wakeConcurrency}) and
 * under a deadline that starts before any fallback lookup, so a file with
 * hundreds of objects (`channels-slack.test.ts`) never floods the isolate
 * past Vitest's 10 s hook timeout or leaves a stampede in flight.
 */
export const clearAlarms = async (): Promise<void> => {
  if (
    alarmWatch.canTrack &&
    !alarmWatch.missed &&
    alarmWatch.armed.size === 0
  ) {
    return;
  }
  let timeUp = false;
  // `scheduler.wait`, which a test's fake timers leave alone.
  const deadline = (async (): Promise<void> => {
    await scheduler.wait(wakeTimeoutMs);
    timeUp = true;
  })();
  const targets = await alarmTargets(deadline, () => timeUp);
  if (timeUp || targets.length === 0) {
    return;
  }
  const cleared = forEachBounded(
    targets,
    () => timeUp,
    async ({ namespace, id }) => {
      await runInDurableObject(namespace.get(id), async (_object, state) => {
        await state.storage.deleteAlarm();
      });
    }
  );
  await Promise.race([cleared, deadline]);
};

/**
 * Empties every Durable Object's storage, and with it every D1 database
 * and R2 bucket, connect's included.
 */
export const resetStorage = async (): Promise<void> => {
  await wakeStorage();
  await reset();
  // Every woken object's storage and alarms were wiped by `reset()`.
  alarmWatch.armed.clear();
  alarmWatch.missed = false;
  // The requests and D1 statements of the objects it aborted, which never
  // get an answer.
  forgetUnanswered();
};
