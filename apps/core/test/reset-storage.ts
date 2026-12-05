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
 * Deletes the alarm of every object reached since the last reset that
 * was ever made (one never made has none, `stored`), as a
 * file's tests end. A change to many of core's objects sets their alarm
 * for later, a person's own Brain store's a minute on (packages/brain-next
 * store.ts `#armAlarm`), and nothing in a file's tests runs or clears it.
 * Left set, it fired after the file's last test, and its call into the
 * object imported core's main module over the file's channel to Vitest,
 * which Vitest was closing: the run failed on "Closing rpc while
 * "resolve" was pending" though every test passed (background-calls.ts;
 * merge queue, December 2026). An alarm a test means to see it sets and
 * runs inside that test. An alarm already running is left to finish: the
 * quiet wait that follows waits for it (`backgroundCallsQuiet`). Bounded
 * as the reset's wakes are: an object still busy with a request a test
 * left going is reset with the rest by the next file.
 */
export const clearAlarms = async (): Promise<void> => {
  const objects = await stored();
  const cleared = Promise.allSettled(
    objects.map(async ({ namespace, id }) => {
      await runInDurableObject(namespace.get(id), async (_object, state) => {
        await state.storage.deleteAlarm();
      });
    })
  );
  // `scheduler.wait`, which a test's fake timers leave alone.
  await Promise.race([cleared, scheduler.wait(wakeTimeoutMs)]);
};

/**
 * Empties every Durable Object's storage, and with it every D1 database
 * and R2 bucket, connect's included.
 */
export const resetStorage = async (): Promise<void> => {
  await wakeStorage();
  await reset();
  // The requests and D1 statements of the objects it aborted, which never
  // get an answer.
  forgetUnanswered();
};
