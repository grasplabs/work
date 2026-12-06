/**
 * The reset each test file starts with (start-each-file.ts): whatever an
 * earlier file left behind, and in whatever state, the next file finds
 * none of it.
 */
import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { restoreConfiguredEnv } from "./configured-env.ts";
import { clearAlarms, resetStorage, wakeTimeoutMs } from "./reset-storage.ts";

type Ledger = DurableObjectStub;

/** A plain object named `name`, as most of core's objects are reached. */
const namedLedger = (name: string): Ledger => env.CHAT_STATE.getByName(name);

/** A plain object reached by ID, as the workflow engine reaches its runs. */
const ledgerById = (id: DurableObjectId): Ledger => env.CHAT_STATE.get(id);

const leaveNote = async (ledger: Ledger): Promise<void> => {
  await runInDurableObject(ledger, (_object, state) => {
    state.storage.kv.put("note", "left behind");
  });
};

/** Whether the object `id` was ever made in this process: the test pool lists it. */
const made = async (id: DurableObjectId): Promise<boolean> => {
  const listed = await listDurableObjectIds(env.CHAT_STATE);
  return listed.some((each) => each.equals(id));
};

/** The note `ledger` keeps, if any. */
const noteOf = async (ledger: Ledger): Promise<unknown> =>
  await runInDurableObject(ledger, (_object, state) =>
    state.storage.kv.get("note")
  );

/**
 * Longer than workerd keeps an object's instance after its last request:
 * 10 seconds, after which only its storage stays, on disk.
 */
const quietMs = 11_000;

/** How long the busy object below goes on writing after it answered. */
const busyMs = 500;

describe("the reset between test files", () => {
  it("empties objects, databases and buckets that went quiet", async () => {
    const name = crypto.randomUUID();
    const id = env.CHAT_STATE.newUniqueId();
    await leaveNote(namedLedger(name));
    await leaveNote(ledgerById(id));
    await env.DB.exec("CREATE TABLE left_behind (note TEXT)");
    await env.AUDIT_ARCHIVE.put("left-behind", "note");

    await scheduler.wait(quietMs);
    await resetStorage();

    // New stubs: the reset breaks those of the objects it reached.
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
    await expect(noteOf(ledgerById(id))).resolves.toBeUndefined();
    await expect(
      env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE name = 'left_behind'"
      ).first()
    ).resolves.toBeNull();
    await expect(env.AUDIT_ARCHIVE.head("left-behind")).resolves.toBeNull();
  });

  it("empties an object that is still writing", async () => {
    const name = crypto.randomUUID();
    await runInDurableObject(namedLedger(name), (_object, state) => {
      state.storage.kv.put("note", "first");
      // Work the object goes on with after answering, as an audit drain does.
      state.waitUntil(
        (async () => {
          await scheduler.wait(busyMs);
          state.storage.kv.put("note", "second");
        })()
      );
    });

    await resetStorage();
    await scheduler.wait(busyMs * 2);

    // A new stub: the reset breaks those of the objects it reached.
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });

  it("empties an object that never answers, without waiting for it", async () => {
    const name = crypto.randomUUID();
    await runInDurableObject(namedLedger(name), (_object, state) => {
      state.storage.kv.put("note", "left behind");
      // Then holds every later request, as a hung request can.
      state.waitUntil(
        (async () => {
          await scheduler.wait(busyMs);
          await state.blockConcurrencyWhile(
            async () => await Promise.withResolvers<never>().promise
          );
        })()
      );
    });
    await scheduler.wait(busyMs * 2);

    const started = Date.now();
    await resetStorage();

    expect(Date.now() - started).toBeLessThan(wakeTimeoutMs * 2);
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });

  it("leaves a module importable that an object it aborted was importing", async () => {
    // A request that imports a module already loaded, one import after
    // another, as each new Auth does (auth/auth.ts), through the reset that
    // aborts its object mid-import and until the test has imported it.
    const importedHere = new AbortController();
    const importing = runInDurableObject(
      namedLedger(crypto.randomUUID()),
      async () => {
        while (!importedHere.signal.aborted) {
          // oxlint-disable-next-line no-await-in-loop
          await import("@better-auth/sso");
          // A loaded module's import settles at once: without a turn of
          // the event loop between them, the imports would hold the
          // isolate, and the reset would run only after the last.
          // oxlint-disable-next-line no-await-in-loop
          await scheduler.wait(0);
        }
      }
    ).catch(() => "aborted");

    await resetStorage();

    // A module left mid-import would never settle: the test's timeout.
    await expect(import("@better-auth/sso")).resolves.toBeDefined();
    importedHere.abort();
    await importing;
  });

  it("makes no object a test only made a stub of, as a file ends or the next one starts", async () => {
    const id = env.CHAT_STATE.idFromName(crypto.randomUUID());
    // A stub, never called.
    env.CHAT_STATE.get(id);

    await clearAlarms();
    await resetStorage();

    await expect(made(id)).resolves.toBeFalsy();
  });

  it("clears the alarm of an object that keeps nothing else, as a file ends", async () => {
    const ledger = namedLedger(crypto.randomUUID());
    await runInDurableObject(ledger, async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    await clearAlarms();

    await expect(
      runInDurableObject(
        ledger,
        async (_object, state) => await state.storage.getAlarm()
      )
    ).resolves.toBeNull();
  });

  it("resets and ends a file whose test left a namespace replaced in the env", async () => {
    const name = crypto.randomUUID();
    await leaveNote(namedLedger(name));
    await runInDurableObject(namedLedger(name), async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    // As a test cut off at its timeout leaves it.
    Reflect.set(env, "CHAT_STATE", new Proxy(env.CHAT_STATE, {}));

    restoreConfiguredEnv();
    await clearAlarms();
    await resetStorage();

    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });
});
